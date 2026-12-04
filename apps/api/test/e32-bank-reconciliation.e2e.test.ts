import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * E32 bank reconciliation (engines reconcile + makerChecker). Money invariants:
 *  - a sale payment is matched to at most one bank line in the organisation (also under parallel matching);
 *  - a matched line always equals its payment, so the matched totals agree at prepare and at approve;
 *  - the maker cannot approve; nothing is approved while a line is unmatched;
 *  - an approved statement is frozen, also against a change racing the approval;
 *  - another organisation's or branch's payment is never matched.
 */
describe("E32 bank reconciliation with maker-checker close", () => {
  let t: TestApp, f: Fixture, other: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); other = await seedTenant(t); });
  after(async () => { await t.close(); });
  const mgr = () => auth(f.users.manager.token);
  const owner = () => auth(f.users.owner.token);
  const day = (offset: number) => new Date(Date.UTC(2026, 10, 10 + offset)).toISOString().slice(0, 10);

  /** A completed sale with one payment (seeded directly: the matching reads payments, not the till). */
  const pay = async (fx: Fixture, amount: string, o: { method?: "CARD" | "INSTAPAY" | "CASH" | "WALLET"; reference?: string; date?: string; branchId?: string } = {}) => {
    const sale = await t.prisma.sale.create({ data: { orgId: fx.orgId, branchId: o.branchId ?? fx.branchId, idempotencyKey: `k-${randomUUID()}`, soldBy: fx.users.cashier.id, status: "COMPLETED", total: amount, receiptNo: `R-${randomUUID().slice(0, 6)}` } as never });
    const p = await t.prisma.salePayment.create({ data: { saleId: sale.id, method: o.method ?? "CARD", amount, reference: o.reference ?? null, paidAt: new Date(`${o.date ?? day(0)}T10:00:00Z`) } });
    return p.id;
  };
  const csvOf = (rows: Array<[string, string, string?]>) => `date,amount,reference,description\n${rows.map(([d, a, r = ""]) => `${d},${a},${r},line`).join("\n")}\n`;
  const importCsv = async (csv: string, token = f.users.manager.token) => {
    const r = await t.http.post("/api/v1/reconciliation/statements").set(auth(token)).send({ csv, filename: "bank.csv" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body as { id: string; replayed: boolean; lines: number };
  };
  const statement = async (id: string) => (await t.http.get(`/api/v1/reconciliation/statements/${id}`).set(mgr())).body as { state: string; summary: { matched: number; unmatched: number; ignored: number }; lines: Array<{ id: string; lineNo: number; state: string; salePaymentId: string | null; amount: string }>; close: { matchedTotal: string } | null };

  it("imports a statement once (same file = replay), refuses bad rows, and keeps it inside the organisation and permission", async () => {
    const csv = csvOf([[day(0), "100.00", "IMP-1"]]);
    const a = await importCsv(csv);
    const b = await importCsv(csv);
    assert.deepEqual([b.id, b.replayed], [a.id, true]);
    const bad = await t.http.post("/api/v1/reconciliation/statements").set(mgr()).send({ csv: "2026-13-01,10,x\n2026-12-01,abc,y" });
    assert.deepEqual([bad.status, bad.body.code], [400, "STATEMENT_INVALID"]);
    assert.equal((await t.http.get(`/api/v1/reconciliation/statements/${a.id}`).set(auth(other.users.owner.token))).status, 404);
    assert.equal((await t.http.post("/api/v1/reconciliation/statements").set(auth(f.users.cashier.token)).send({ csv })).status, 403);
    assert.equal((await t.http.post("/api/v1/reconciliation/statements").set(auth(f.users.pharmacist.token)).send({ csv })).status, 403);
  });

  it("auto-matches banked payments of the branch through the shared engine; cash, other branches and other organisations stay out; ambiguity is left to a person", async () => {
    const byRef = await pay(f, "250.00", { reference: "IP-777", method: "INSTAPAY", date: day(1) });
    const byDate = await pay(f, "88.40", { date: day(1) });
    const twinA = await pay(f, "50.00", { date: day(1) }), twinB = await pay(f, "50.00", { date: day(1) });
    const cash = await pay(f, "61.00", { method: "CASH", date: day(1) });
    const branch2 = await pay(f, "62.00", { date: day(1), branchId: f.branch2Id });
    const foreign = await pay(other, "63.00", { date: day(1) });
    const s = await importCsv(csvOf([[day(3), "250.00", "ip-777"], [day(2), "88.40"], [day(2), "50.00"], [day(1), "61.00"], [day(1), "62.00"], [day(1), "63.00"], [day(2), "-15.00", "FEE"]]));
    const r = await t.http.post(`/api/v1/reconciliation/statements/${s.id}/auto-match`).set(mgr());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.matched, 2);
    const st = await statement(s.id);
    const by = (n: number) => st.lines.find((l) => l.lineNo === n)!;
    assert.deepEqual([by(1).salePaymentId, by(2).salePaymentId], [byRef, byDate]);
    for (const n of [3, 4, 5, 6, 7]) assert.equal(by(n).state, "UNMATCHED", `line ${n}`);
    const open = (await t.http.get(`/api/v1/reconciliation/statements/${s.id}/open-payments`).set(mgr())).body as Array<{ id: string }>;
    const ids = new Set(open.map((p) => p.id));
    assert.ok(ids.has(twinA) && ids.has(twinB));
    for (const x of [cash, branch2, foreign, byRef]) assert.ok(!ids.has(x), "cash, other branch, other organisation and matched payments are not offered");
  });

  it("manual match: equal amount, own branch and organisation only, and never the same payment twice", async () => {
    const p1 = await pay(f, "40.00", { date: day(5) });
    const cash = await pay(f, "40.00", { method: "CASH", date: day(5) });
    const foreign = await pay(other, "40.00", { date: day(5) });
    const s = await importCsv(csvOf([[day(5), "40.00", "M1"], [day(5), "40.00", "M2"], [day(5), "41.00", "M3"]]));
    const L = (await statement(s.id)).lines;
    const m = (lineId: string, salePaymentId: string) => t.http.post(`/api/v1/reconciliation/lines/${lineId}/match`).set(mgr()).send({ salePaymentId });
    assert.deepEqual([(await m(L[2]!.id, p1)).body.code], ["AMOUNT_DIFFERS"]);
    assert.deepEqual([(await m(L[0]!.id, cash)).body.code], ["PAYMENT_NOT_USABLE"]);
    assert.deepEqual([(await m(L[0]!.id, foreign)).body.code], ["PAYMENT_NOT_USABLE"]);
    assert.equal((await m(L[0]!.id, p1)).status, 200);
    const again = await m(L[1]!.id, p1);
    assert.deepEqual([again.status, again.body.code], [409, "PAYMENT_ALREADY_MATCHED"]);
  });

  it("parallel matching of the same payment from two statements matches it once", async () => {
    const p = await pay(f, "333.33", { reference: "PAR-1", date: day(7) });
    const s1 = await importCsv(csvOf([[day(7), "333.33", "PAR-1"], [day(7), "1.01", "x1"]]));
    const s2 = await importCsv(csvOf([[day(7), "333.33", "PAR-1"], [day(7), "1.02", "x2"]]));
    const rs = await Promise.all([s1, s2, s1, s2].map((s) => t.http.post(`/api/v1/reconciliation/statements/${s.id}/auto-match`).set(mgr())));
    for (const r of rs) assert.ok([200, 409].includes(r.status), `${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(await t.prisma.bankStatementLine.count({ where: { orgId: f.orgId, salePaymentId: p } }), 1);
  });

  it("close: every line decided, matched totals equal the payments, maker cannot approve, approval freezes the statement", async () => {
    const p = await pay(f, "120.00", { reference: "CL-1", date: day(9) });
    const s = await importCsv(csvOf([[day(9), "120.00", "CL-1"], [day(9), "-7.50", "FEE"]]));
    await t.http.post(`/api/v1/reconciliation/statements/${s.id}/auto-match`).set(mgr());
    const early = await t.http.post(`/api/v1/reconciliation/statements/${s.id}/prepare-close`).set(mgr());
    assert.deepEqual([early.status, early.body.code], [409, "UNRESOLVED_LINES"]);
    const fee = (await statement(s.id)).lines.find((l) => l.lineNo === 2)!;
    assert.equal((await t.http.post(`/api/v1/reconciliation/lines/${fee.id}/ignore`).set(mgr()).send({ reason: "x" })).status, 400);
    assert.equal((await t.http.post(`/api/v1/reconciliation/lines/${fee.id}/ignore`).set(mgr()).send({ reason: "bank fee" })).status, 200);
    // a matched line that no longer equals its payment blocks the close
    await t.prisma.salePayment.update({ where: { id: p }, data: { amount: "121.00" } });
    const differ = await t.http.post(`/api/v1/reconciliation/statements/${s.id}/prepare-close`).set(mgr());
    assert.deepEqual([differ.status, differ.body.code], [409, "MATCH_AMOUNTS_DIFFER"]);
    await t.prisma.salePayment.update({ where: { id: p }, data: { amount: "120.00" } });
    const prep = await t.http.post(`/api/v1/reconciliation/statements/${s.id}/prepare-close`).set(mgr());
    assert.equal(prep.status, 200, JSON.stringify(prep.body));
    assert.deepEqual([prep.body.matched, prep.body.ignored, prep.body.matchedTotal], [1, 1, "120.00"]);
    const self = await t.http.post(`/api/v1/reconciliation/statements/${s.id}/approve-close`).set(mgr());
    assert.deepEqual([self.status, self.body.code], [409, "MAKER_CANNOT_APPROVE"]);
    assert.equal((await t.http.post(`/api/v1/reconciliation/statements/${s.id}/approve-close`).set(auth(f.users.chainOps.token))).status, 403);
    const ok = await t.http.post(`/api/v1/reconciliation/statements/${s.id}/approve-close`).set(owner());
    assert.deepEqual([ok.status, ok.body.replayed], [200, false]);
    assert.equal((await t.http.post(`/api/v1/reconciliation/statements/${s.id}/approve-close`).set(owner())).body.replayed, true);
    const st = await statement(s.id);
    assert.deepEqual([st.state, st.close?.matchedTotal], ["CLOSED", "120.00"]);
    const frozen = await t.http.post(`/api/v1/reconciliation/lines/${fee.id}/unmatch`).set(mgr());
    assert.deepEqual([frozen.status, frozen.body.code], [409, "STATEMENT_CLOSED"]);
  });

  it("a change racing the approval never leaves an approved statement with an open line (statement row lock)", async () => {
    for (let i = 0; i < 8; i++) {
      await pay(f, `${200 + i}.00`, { reference: `RACE-${i}`, date: day(12) });
      const s = await importCsv(csvOf([[day(12), `${200 + i}.00`, `RACE-${i}`], [day(12), `-1.${i}0`, `F${i}`]]));
      await t.http.post(`/api/v1/reconciliation/statements/${s.id}/auto-match`).set(mgr());
      const st = await statement(s.id);
      await t.http.post(`/api/v1/reconciliation/lines/${st.lines[1]!.id}/ignore`).set(mgr()).send({ reason: "bank fee" });
      assert.equal((await t.http.post(`/api/v1/reconciliation/statements/${s.id}/prepare-close`).set(mgr())).status, 200);
      const [ap, un] = await Promise.all([
        t.http.post(`/api/v1/reconciliation/statements/${s.id}/approve-close`).set(owner()),
        t.http.post(`/api/v1/reconciliation/lines/${st.lines[0]!.id}/unmatch`).set(mgr()),
      ]);
      assert.ok(ap.status < 500 && un.status < 500, `no server error: ${ap.status} ${un.status}`);
      const close = await t.prisma.reconciliationClose.findUnique({ where: { statementId: s.id } });
      const open = await t.prisma.bankStatementLine.count({ where: { statementId: s.id, state: "UNMATCHED" } });
      if (close?.approvedAt) assert.equal(open, 0, `approved with ${open} open line(s) (round ${i})`);
      if (ap.status === 200) assert.ok(close?.approvedAt, `an approval answered 200 must stay recorded (round ${i})`);
    }
  });
});
