import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, isoDate, key, ledgerOnHand, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * G01 S06 W442, re-qualification of the direct-commit rows (R002, R004, R018, R020, R027, R029, R035, R042): negative paths the cited tests did not pin.
 * Each test was added after a mutation run of the production code survived the cited tests. Real private Postgres, synthetic data.
 */
describe("G01 S06 W442: re-qualification negatives for stock, reservations, receipts and reports", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); await openShift(t, f, "100.00"); });
  after(async () => { await t.close(); });
  const owner = () => auth(f.users.owner.token);
  const cashier = () => auth(f.users.cashier.token);
  const pharm = () => auth(f.users.pharmacist.token);
  const sell = (drugId: string, quantity: number, price = 10) => t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: key(), lines: [{ drugId, quantity }], payments: [{ method: "CASH", amount: `${quantity * price}.00` }] });
  const lotRow = (id: string) => t.prisma.stockLot.findUniqueOrThrow({ where: { id } });

  describe("R002 simultaneous baskets", () => {
    it("two held carts are independent; each resumes exactly once even when resumed in parallel; a discarded cart cannot be resumed; another organisation cannot see or resume either", async () => {
      const a = await seedDrug(t, f, { price: "10.00" });
      const hold = (label: string) => t.http.post("/api/v1/pos/held").set(cashier()).send({ label, payload: { lines: [{ drugId: a.id, quantity: 1 }] } });
      const [h1, h2] = [await hold("basket one"), await hold("basket two")];
      assert.equal(h1.status, 201); assert.equal(h2.status, 201);
      const listed = (await t.http.get("/api/v1/pos/held").set(cashier())).body.map((h: { id: string }) => h.id);
      assert.ok(listed.includes(h1.body.id) && listed.includes(h2.body.id));
      assert.ok(!(await t.http.get("/api/v1/pos/held").set(auth(g.users.cashier.token))).body.some((h: { id: string }) => h.id === h1.body.id));
      assert.equal((await t.http.post(`/api/v1/pos/held/${h1.body.id}/resume`).set(auth(g.users.cashier.token))).status, 404);
      const res = await Promise.all(Array.from({ length: 5 }, () => t.http.post(`/api/v1/pos/held/${h1.body.id}/resume`).set(cashier())));
      assert.equal(res.filter((r) => r.status === 201).length, 1, res.map((r) => `${r.status}:${r.body?.code ?? ""}`).join(" "));
      assert.ok(res.filter((r) => r.status !== 201).every((r) => r.body.code === "NOT_HELD"));
      assert.equal((await t.http.delete(`/api/v1/pos/held/${h2.body.id}`).set(cashier())).status, 200);
      assert.equal((await t.http.post(`/api/v1/pos/held/${h2.body.id}/resume`).set(cashier())).body.code, "NOT_HELD");
      assert.equal((await t.http.post("/api/v1/pos/held").set(cashier()).send({ payload: { lines: [] } })).body.code, "EMPTY_CART");
    });
  });

  describe("R004 / R027 reserved stock", () => {
    it("units reserved by a draft are not sold: a sale takes only the free units of the earliest lot and the rest from the next lot, and is refused once nothing free is left", async () => {
      const drug = await seedDrug(t, f, { price: "10.00" });
      const early = await receive(t, f, { drugId: drug.id, quantity: 4, expiryDays: 60 });
      const late = await receive(t, f, { drugId: drug.id, quantity: 10, expiryDays: 300 });
      const d = await t.http.post("/api/v1/dispensings").set(pharm()).send({ branchId: f.branchId, items: [{ drugId: drug.id, quantity: 3 }] });
      assert.equal(d.status, 201, JSON.stringify(d.body));
      assert.equal((await lotRow(early.id)).qtyReserved, 3, "the draft reserved 3 of the earliest lot");
      const s = await sell(drug.id, 3);
      assert.equal(s.status, 201, JSON.stringify(s.body));
      const taken = new Map<string, number>(); for (const l of s.body.sale.lines) taken.set(l.lotId, (taken.get(l.lotId) ?? 0) + l.quantity);
      assert.deepEqual([...taken].sort(), [[early.id, 1], [late.id, 2]].sort(), "only the one free unit of the earliest lot was sold");
      assert.deepEqual([(await lotRow(early.id)).qtyOnHand, (await lotRow(early.id)).qtyReserved, (await lotRow(late.id)).qtyOnHand], [3, 3, 8]);
      const rest = await sell(drug.id, 9);
      assert.equal(rest.status, 409); assert.equal(rest.body.code, "INSUFFICIENT_STOCK"); assert.equal(rest.body.details.shortage, 1);
      assert.equal(await ledgerOnHand(t.prisma, late.id), 8);
    });
  });

  describe("R018 batch tracking at receipt", () => {
    const receipt = (lines: object[], extra: object = {}) => t.http.post("/api/v1/inventory/receipts").set(owner()).send({ branchId: f.branchId, invoiceNo: `INV-${key().slice(-8)}`, lines, ...extra });
    it("a line without a lot number or expiry, an already expired lot, a bad quantity and a cold-chain item without a temperature are all refused with nothing written", async () => {
      const drug = await seedDrug(t, f); const cold = await seedDrug(t, f, { coldChain: true });
      const lots0 = await t.prisma.stockLot.count({ where: { orgId: f.orgId } }); const mv0 = await t.prisma.stockMovement.count({ where: { orgId: f.orgId } });
      const ok = { drugId: drug.id, lotNumber: `B-${key().slice(-5)}`, expiryDate: isoDate(200), quantity: 5, unitCost: "3.00" };
      const cases: Array<[object, string]> = [
        [{ ...ok, lotNumber: "" }, "LOT_REQUIRED"], [{ ...ok, expiryDate: undefined }, "LOT_REQUIRED"], [{ ...ok, expiryDate: isoDate(-1) }, "EXPIRED_AT_RECEIPT"],
        [{ ...ok, expiryDate: "not-a-date" }, "INVALID_EXPIRY"], [{ ...ok, quantity: 0 }, "INVALID_QUANTITY"], [{ ...ok, quantity: -3 }, "INVALID_QUANTITY"],
        [{ ...ok, drugId: cold.id }, "TEMPERATURE_REQUIRED"],
      ];
      for (const [line, code] of cases) { const r = await receipt([line]); assert.ok(r.status >= 400 && r.status < 500, `${code}: ${r.status}`); assert.ok([code, "VALIDATION_FAILED"].includes(r.body.code), `${code} got ${r.body.code}`); }
      assert.equal((await receipt([])).status >= 400, true);
      assert.equal(await t.prisma.stockLot.count({ where: { orgId: f.orgId } }), lots0); assert.equal(await t.prisma.stockMovement.count({ where: { orgId: f.orgId } }), mv0);
    });
    it("the same lot number with a different expiry is refused (one batch, one expiry); the same lot and expiry adds to the same row; the same supplier invoice twice is refused", async () => {
      const drug = await seedDrug(t, f); const lotNumber = `SAME-${key().slice(-5)}`; const exp = isoDate(250);
      const first = await receipt([{ drugId: drug.id, lotNumber, expiryDate: exp, quantity: 5, unitCost: "3.00" }]);
      assert.equal(first.status, 201, JSON.stringify(first.body));
      const clash = await receipt([{ drugId: drug.id, lotNumber, expiryDate: isoDate(251), quantity: 1, unitCost: "3.00" }]);
      assert.equal(clash.status, 409); assert.equal(clash.body.code, "LOT_EXPIRY_MISMATCH");
      const more = await receipt([{ drugId: drug.id, lotNumber, expiryDate: exp, quantity: 2, unitCost: "3.00" }]);
      assert.equal(more.status, 201); assert.equal(more.body.lines[0].lotId, first.body.lines[0].lotId);
      assert.equal((await lotRow(first.body.lines[0].lotId)).qtyOnHand, 7); assert.equal(await ledgerOnHand(t.prisma, first.body.lines[0].lotId), 7);
      const sup = await t.http.post("/api/v1/suppliers").set(owner()).send({ name: `W442 dup ${key().slice(-5)}` });
      const inv = `DUP-${key().slice(-6)}`;
      assert.equal((await receipt([{ drugId: drug.id, lotNumber: `D1-${key().slice(-4)}`, expiryDate: exp, quantity: 1, unitCost: "3.00" }], { supplierId: sup.body.id, invoiceNo: inv })).status, 201);
      const dup = await receipt([{ drugId: drug.id, lotNumber: `D2-${key().slice(-4)}`, expiryDate: exp, quantity: 1, unitCost: "3.00" }], { supplierId: sup.body.id, invoiceNo: inv });
      assert.equal(dup.status, 409); assert.equal(dup.body.code, "DUPLICATE_SUPPLIER_INVOICE");
      assert.equal((await t.prisma.supplierLedgerEntry.count({ where: { orgId: f.orgId, supplierId: sup.body.id } })), 1, "the payable was booked once");
    });
  });

  describe("R020 FEFO allocation", () => {
    it("an expired lot is skipped even when it is the only one with the earliest date; a sale across two lots takes the earlier lot first and the rest from the later", async () => {
      const drug = await seedDrug(t, f, { price: "10.00" });
      const a = await receive(t, f, { drugId: drug.id, quantity: 2, expiryDays: 40 }); const b = await receive(t, f, { drugId: drug.id, quantity: 5, expiryDays: 90 });
      const c = await receive(t, f, { drugId: drug.id, quantity: 9, expiryDays: 400 });
      await t.prisma.stockLot.update({ where: { id: c.id }, data: { expiryDate: new Date(isoDate(-3)) } });
      const s = await sell(drug.id, 5);
      assert.equal(s.status, 201, JSON.stringify(s.body));
      const taken = new Map<string, number>(); for (const l of s.body.sale.lines) taken.set(l.lotId, (taken.get(l.lotId) ?? 0) + l.quantity);
      assert.deepEqual([...taken].sort(), [[a.id, 2], [b.id, 3]].sort());
      assert.equal((await lotRow(c.id)).qtyOnHand, 9, "the expired lot was never touched");
      const over = await sell(drug.id, 3); assert.equal(over.status, 409); assert.equal(over.body.code, "INSUFFICIENT_STOCK", "the 9 expired units are not stock");
    });
  });

  describe("R029 returns to the supplier", () => {
    it("a negative or oversized return, another organisation's lot, and a return of more than is on hand are refused with the payable and the stock unchanged", async () => {
      const drug = await seedDrug(t, f); const sup = await t.http.post("/api/v1/suppliers").set(owner()).send({ name: `W442 ret ${key().slice(-5)}` });
      const r = await t.http.post("/api/v1/inventory/receipts").set(owner()).send({ branchId: f.branchId, supplierId: sup.body.id, invoiceNo: `INV-${key().slice(-8)}`, lines: [{ drugId: drug.id, lotNumber: `R-${key().slice(-5)}`, expiryDate: isoDate(20), quantity: 10, unitCost: "20.00" }] });
      assert.equal(r.status, 201, JSON.stringify(r.body)); const lotId = r.body.lines[0].lotId as string;
      const bal = async () => (await t.prisma.supplier.findUniqueOrThrow({ where: { id: sup.body.id } })).balance.toString();
      assert.equal(await bal(), "200");
      const back = (body: object, who = owner()) => t.http.post("/api/v1/inventory/returns-to-supplier").set(who).send({ lotId, reason: "expiring soon, supplier returns policy", ...body });
      const neg = await back({ quantity: 1, creditAmount: "-500.00" });
      assert.ok(neg.status >= 400 && neg.status < 500, `negative credit accepted: ${neg.status} ${JSON.stringify(neg.body)}`);
      assert.equal(await bal(), "200"); assert.equal(await ledgerOnHand(t.prisma, lotId), 10);
      assert.ok((await back({ quantity: 11 })).status >= 400); assert.equal(await bal(), "200"); assert.equal(await ledgerOnHand(t.prisma, lotId), 10);
      assert.equal((await back({ quantity: 1 }, auth(g.users.owner.token))).status, 404);
      assert.equal((await back({ quantity: 1 }, cashier())).status, 403);
      const ok = await back({ quantity: 4 });
      assert.equal(ok.status, 201, JSON.stringify(ok.body)); assert.equal(await bal(), "120", "credited at batch cost 4 x 20.00"); assert.equal(await ledgerOnHand(t.prisma, lotId), 6);
    });
  });

  describe("R035 dead stock and R042 shrinkage", () => {
    const day = 86_400_000;
    it("dead stock follows the window: a sale 40 days ago leaves the item DEAD in a 30-day window and alive in a 60-day window; a sold item is never dead", async () => {
      const f2 = await seedTenant(t); await openShift(t, f2);
      const o2 = () => auth(f2.users.owner.token);
      const old = await seedDrug(t, f2, { price: "10.00", brandName: "OldSeller" }); const lot = await receive(t, f2, { drugId: old.id, quantity: 10, unitCost: "5.00" });
      const live = await seedDrug(t, f2, { price: "10.00", brandName: "LiveSeller" }); await receive(t, f2, { drugId: live.id, quantity: 10, unitCost: "7.00" });
      assert.equal((await t.http.post("/api/v1/pos/sales").set(auth(f2.users.cashier.token)).send({ idempotencyKey: key(), lines: [{ drugId: live.id, quantity: 1 }], payments: [{ method: "CASH", amount: "10.00" }] })).status, 201);
      await t.prisma.stockMovement.create({ data: { orgId: f2.orgId, branchId: f2.branchId, lotId: lot.id, type: "SALE", qtyDelta: -1, performedBy: f2.users.cashier.id, occurredAt: new Date(Date.now() - 40 * day) } }).catch(() => undefined);
      const m30 = await t.http.get(`/api/v1/inventory/analytics/movers?days=30&branchId=${f2.branchId}`).set(o2());
      const by = (b: { items: Array<{ brandName: string; class: string }> }, n: string) => b.items.find((x) => x.brandName === n)!;
      assert.equal(by(m30.body, "OldSeller").class, "DEAD"); assert.notEqual(by(m30.body, "LiveSeller").class, "DEAD");
      assert.equal(m30.body.deadStockValue, "45.00", "9 units on hand at 5.00; the sold item is not in the figure");
      const m60 = await t.http.get(`/api/v1/inventory/analytics/movers?days=60&branchId=${f2.branchId}`).set(o2());
      assert.notEqual(by(m60.body, "OldSeller").class, "DEAD"); assert.equal(m60.body.counts.DEAD, 0);
      const foreign = await t.http.get(`/api/v1/inventory/analytics/movers?days=30&branchId=${f2.branchId}`).set(auth(g.users.owner.token));
      assert.ok(foreign.status >= 400 || !(foreign.body.items ?? []).some((x: { brandName: string }) => x.brandName === "OldSeller"), "another organisation sees this branch's movers");
    });

    it("shrinkage counts only stock written off, damaged, lost, stolen or counted short, inside the period and the organisation; an ordinary sale is not a loss; found stock is not netted off", async () => {
      const f3 = await seedTenant(t); const l = await receive(t, f3, { drugId: (await seedDrug(t, f3)).id, quantity: 100, unitCost: "6.00" });
      const mv = (type: "ADJUSTMENT" | "COUNT_VARIANCE" | "EXPIRY_WRITE_OFF" | "RECALL_WRITE_OFF" | "SALE", qtyDelta: number, reasonCode?: string, at = new Date()) => t.prisma.stockMovement.create({ data: { orgId: f3.orgId, branchId: f3.branchId, lotId: l.id, type, qtyDelta, reasonCode, performedBy: f3.users.owner.id, occurredAt: at } });
      await mv("SALE", -10); await mv("EXPIRY_WRITE_OFF", -2); await mv("RECALL_WRITE_OFF", -1); await mv("COUNT_VARIANCE", -3); await mv("COUNT_VARIANCE", 4);
      await mv("ADJUSTMENT", -5, "DAMAGE"); await mv("ADJUSTMENT", -1, "THEFT"); await mv("ADJUSTMENT", -7, "COUNT_CORRECTION"); await mv("EXPIRY_WRITE_OFF", -9, undefined, new Date(Date.now() - 90 * day));
      const r = await t.http.get("/api/v1/intelligence/losses").set(auth(f3.users.owner.token));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const by = new Map<string, number>(r.body.rows.map((x: { reason: string; units: number }) => [x.reason, x.units]));
      assert.deepEqual([...by].sort(), [["COUNT_LOSS", 3], ["DAMAGED", 5], ["EXPIRED", 2], ["RECALLED", 1], ["SHRINK", 1]].sort());
      assert.equal(r.body.total, "72.00", "12 units at batch cost 6.00");
      const other = await t.http.get("/api/v1/intelligence/losses").set(auth(g.users.owner.token));
      assert.equal(other.body.total, "0.00"); assert.deepEqual(other.body.rows, []);
      assert.equal((await t.http.get("/api/v1/intelligence/losses?from=bad&to=2026-01-01").set(auth(f3.users.owner.token))).status, 400);
    });
  });
});
