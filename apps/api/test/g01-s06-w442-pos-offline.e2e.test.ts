import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { PspAdapter } from "../src/platform/adapters/psp.adapter";
import { auth, bootApp, key, ledgerOnHand, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * G01 S06 W442, rows R007 (duplicate scan recovery), R013 (offline only under explicit safe policies), R015 (unsynced items are shown, server side).
 * Real private Postgres, real Nest app, synthetic data, mock PSP. Every refusal asserts that nothing was written: no sale, no stock movement, no charge.
 */
describe("G01 S06 W442: duplicate submissions and offline policy at the till", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); await openShift(t, f, "100.00"); });
  after(async () => { await t.close(); });
  const cashier = () => auth(f.users.cashier.token);
  const manager = () => auth(f.users.manager.token);
  const mgrCreds = () => ({ email: f.users.manager.email, password: "Passw0rd!x" });
  const sync = (sales: unknown[], token = f.users.cashier.token) => t.http.post("/api/v1/pos/sync").set(auth(token)).send({ sales });
  const offlineSale = (drugId: string, over: Record<string, unknown> = {}) => ({ idempotencyKey: key(), clientCreatedAt: new Date().toISOString(), lines: [{ drugId, quantity: 1 }], payments: [{ method: "CASH", amount: "10.00" }], ...over });
  const phone = () => `010${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
  const salesFor = (idem: string) => t.prisma.sale.count({ where: { orgId: f.orgId, idempotencyKey: idem } });
  const sellable = async (qty = 5, price = "10.00") => { const drug = await seedDrug(t, f, { price }); const lot = await receive(t, f, { drugId: drug.id, quantity: qty }); return { drug, lot }; };

  // ------------------------------------------------------------------ R007 duplicate scan recovery
  describe("R007 a duplicate submission never double charges, double sells or refunds the winner", () => {
    it("the same key sent 4 times in parallel with a CARD tender: one sale, one card payment, one unit taken, and the winner's payment is never refunded", async () => {
      const { drug, lot } = await sellable(10);
      const psp = t.app.get(PspAdapter); const refunds: unknown[] = []; const charges: unknown[] = [];
      const origRefund = psp.refund.bind(psp), origCharge = psp.charge.bind(psp);
      psp.refund = (async (...a: Parameters<typeof psp.refund>) => { refunds.push(a[0]); return origRefund(...a); }) as typeof psp.refund;
      psp.charge = (async (...a: Parameters<typeof psp.charge>) => { charges.push(a[0]); return origCharge(...a); }) as typeof psp.charge;
      try {
        const idem = key();
        const send = () => t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: idem, lines: [{ drugId: drug.id, quantity: 1 }], payments: [{ method: "CARD", amount: "10.00" }] });
        const res = await Promise.all(Array.from({ length: 4 }, send));
        assert.ok(res.every((r) => r.status === 201 || r.status === 200), res.map((r) => `${r.status}:${r.body?.code ?? ""}`).join(" "));
        assert.equal(new Set(res.map((r) => r.body.sale?.id)).size, 1, "more than one sale for one key");
        assert.equal(await salesFor(idem), 1);
        const sale = await t.prisma.sale.findFirstOrThrow({ where: { orgId: f.orgId, idempotencyKey: idem }, include: { payments: true } });
        assert.equal(sale.payments.length, 1); assert.equal(sale.payments[0]!.method, "CARD");
        assert.equal(await ledgerOnHand(t.prisma, lot.id), 9);
        assert.ok(charges.length >= 1, "the card was charged through the adapter");
        assert.deepEqual(refunds, [], `the card payment of the recorded sale was refunded ${refunds.length} time(s)`);
      } finally { psp.refund = origRefund as typeof psp.refund; psp.charge = origCharge as typeof psp.charge; }
    });

    it("a card payment whose sale could not be recorded IS refunded (the compensation still works) and no sale or stock movement exists", async () => {
      const { drug, lot } = await sellable(3);
      const psp = t.app.get(PspAdapter); const refunds: Array<{ reference: string }> = [];
      const origRefund = psp.refund.bind(psp);
      psp.refund = (async (...a: Parameters<typeof psp.refund>) => { refunds.push(a[0] as { reference: string }); return origRefund(...a); }) as typeof psp.refund;
      try {
        const idem = key();
        // a customer-credit tender above the limit fails inside the transaction, after the card part was captured
        const acct = await t.http.post("/api/v1/pos/customers").set(cashier()).send({ displayName: "W442 credit", phone: phone(), creditLimit: "5.00" });
        assert.equal(acct.status, 201, JSON.stringify(acct.body));
        const r = await t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: idem, customerAccountId: acct.body.id, lines: [{ drugId: drug.id, quantity: 2 }], payments: [{ method: "CARD", amount: "10.00" }, { method: "CUSTOMER_CREDIT", amount: "10.00" }] });
        assert.equal(r.status, 402); assert.equal(r.body.code, "CREDIT_LIMIT_EXCEEDED");
        assert.equal(await salesFor(idem), 0);
        assert.equal(await ledgerOnHand(t.prisma, lot.id), 3);
        assert.equal(refunds.length, 1, "the captured card part is given back");
      } finally { psp.refund = origRefund as typeof psp.refund; }
    });

    it("the same key with a different basket replays the original sale: nothing new is sold, no second unit is taken", async () => {
      const { drug, lot } = await sellable(10);
      const idem = key();
      const a = await t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: idem, lines: [{ drugId: drug.id, quantity: 1 }], payments: [{ method: "CASH", amount: "10.00" }] });
      assert.equal(a.status, 201);
      const b = await t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: idem, lines: [{ drugId: drug.id, quantity: 7 }], payments: [{ method: "CASH", amount: "70.00" }] });
      assert.ok(b.status === 200 || b.status === 201, `${b.status}`);
      assert.equal(b.body.sale.id, a.body.sale.id); assert.equal(b.body.replayed, true);
      assert.equal(await ledgerOnHand(t.prisma, lot.id), 9);
    });

    it("an offline queue replayed twice, and in parallel, applies each sale once", async () => {
      const { drug, lot } = await sellable(10);
      const s = offlineSale(drug.id);
      const [x, y, z] = await Promise.all([sync([s]), sync([s]), sync([s])]);
      for (const r of [x, y, z]) assert.equal(r.status, 201, JSON.stringify(r.body));
      const statuses = [x, y, z].map((r) => r.body.results[0].status).sort();
      assert.equal(statuses.filter((v) => v === "APPLIED").length, 1, statuses.join(","));
      assert.ok(statuses.every((v) => v === "APPLIED" || v === "DUPLICATE"), statuses.join(","));
      assert.equal(await salesFor(s.idempotencyKey as string), 1);
      assert.equal(await ledgerOnHand(t.prisma, lot.id), 9);
    });

    it("a repeated key that the server parked as a conflict stays one conflict and creates no sale", async () => {
      const { drug } = await sellable(5);
      const s = offlineSale(drug.id, { payments: [{ method: "CARD", amount: "10.00" }] });
      for (let i = 0; i < 3; i++) assert.equal((await sync([s])).body.results[0].status, "CONFLICT");
      assert.equal(await t.prisma.syncConflict.count({ where: { orgId: f.orgId, idempotencyKey: s.idempotencyKey as string } }), 1);
      assert.equal(await salesFor(s.idempotencyKey as string), 0);
    });
  });

  // ------------------------------------------------------------------ R013 offline only under explicit safe policies
  describe("R013 an offline sale is accepted only inside the safe policy; everything else is parked and writes nothing", () => {
    for (const method of ["CARD", "INSTAPAY", "FAWRY", "WALLET", "LOYALTY_POINTS"] as const) {
      it(`${method} cannot be taken offline: parked as OFFLINE_METHOD_NOT_SUPPORTED, no sale, no stock, no charge`, async () => {
        const { drug, lot } = await sellable(5);
        const psp = t.app.get(PspAdapter); let charged = 0; const orig = psp.charge.bind(psp);
        psp.charge = (async (...a: Parameters<typeof psp.charge>) => { charged++; return orig(...a); }) as typeof psp.charge;
        try {
          const made = method === "LOYALTY_POINTS" ? await t.http.post("/api/v1/pos/customers").set(cashier()).send({ displayName: "W442 loyal", phone: phone(), creditLimit: "0.00" }) : null;
          if (made) assert.equal(made.status, 201, JSON.stringify(made.body));
          const cust = made ? { customerAccountId: made.body.id as string } : {};
          const s = offlineSale(drug.id, { ...cust, payments: [{ method, amount: "10.00", ...(method === "WALLET" ? { walletRef: "w-1" } : {}) }] });
          const r = await sync([s]);
          assert.equal(r.body.results[0].status, "CONFLICT"); assert.match(r.body.results[0].reason, /OFFLINE_METHOD_NOT_SUPPORTED/);
          assert.equal(await salesFor(s.idempotencyKey as string), 0); assert.equal(await ledgerOnHand(t.prisma, lot.id), 5); assert.equal(charged, 0);
        } finally { psp.charge = orig as typeof psp.charge; }
      });
    }

    it("insurance cannot be offered through the offline path at all (the field is not accepted); a cash sale on the same path is applied", async () => {
      const { drug, lot } = await sellable(5);
      const s = offlineSale(drug.id, { patientId: "p-1", payments: [{ method: "INSURANCE", amount: "10.00", insurance: { insurerId: "i-1", planId: "pl-1", memberNo: "m-1" } }] });
      const r = await sync([s]);
      assert.ok(r.status >= 400 || r.body.results?.[0]?.status === "CONFLICT", JSON.stringify(r.body));
      assert.equal(await salesFor(s.idempotencyKey as string), 0); assert.equal(await ledgerOnHand(t.prisma, lot.id), 5);
      const ok = offlineSale(drug.id);
      assert.equal((await sync([ok])).body.results[0].status, "APPLIED"); assert.equal(await ledgerOnHand(t.prisma, lot.id), 4);
    });

    it("prescription-only and controlled medicines are never sold from the offline path: parked RX_REQUIRED, nothing written", async () => {
      for (const over of [{ rxOnly: true }, { controlledSchedule: "SCHEDULE_2" as const }]) {
        const drug = await seedDrug(t, f, { price: "10.00", ...over }); const lot = await receive(t, f, { drugId: drug.id, quantity: 5 });
        const s = offlineSale(drug.id);
        const r = await sync([s]);
        assert.equal(r.body.results[0].status, "CONFLICT"); assert.match(r.body.results[0].reason, /RX_REQUIRED/);
        assert.equal(await salesFor(s.idempotencyKey as string), 0); assert.equal(await ledgerOnHand(t.prisma, lot.id), 5);
      }
    });

    it("a lot that expired or was recalled while the till was offline never sells: parked, and the manager's FORCE still cannot sell a blocked lot", async () => {
      const { drug, lot } = await sellable(5);
      await t.prisma.stockLot.update({ where: { id: lot.id }, data: { status: "RECALLED" } });
      const s = offlineSale(drug.id);
      const r = await sync([s]);
      assert.equal(r.body.results[0].status, "CONFLICT");
      assert.equal(await salesFor(s.idempotencyKey as string), 0); assert.equal(await ledgerOnHand(t.prisma, lot.id), 5);
      const force = await t.http.post(`/api/v1/pos/sync/conflicts/${r.body.results[0].conflictId}/resolve`).set(manager()).send({ action: "FORCE", approval: mgrCreds() });
      assert.ok(force.status >= 400, `FORCE sold a recalled lot: ${force.status} ${JSON.stringify(force.body)}`);
      assert.equal(await salesFor(s.idempotencyKey as string), 0); assert.equal(await ledgerOnHand(t.prisma, lot.id), 5);
    });

    it("an offline sale is priced as of the time it was rung up, not as of when it syncs", async () => {
      const drug = await seedDrug(t, f, { price: "10.00" }); await receive(t, f, { drugId: drug.id, quantity: 5 });
      const day = 86_400_000;
      await t.prisma.priceBookEntry.create({ data: { orgId: f.orgId, drugId: drug.id, price: "7.00", effectiveFrom: new Date(Date.now() - 10 * day), effectiveTo: new Date(Date.now() - 1 * day) } });
      const old = offlineSale(drug.id, { clientCreatedAt: new Date(Date.now() - 3 * day).toISOString(), payments: [{ method: "CASH", amount: "7.00" }] });
      const now = offlineSale(drug.id, { payments: [{ method: "CASH", amount: "10.00" }] });
      const r = await sync([old, now]);
      assert.deepEqual(r.body.results.map((x: { status: string }) => x.status), ["APPLIED", "APPLIED"], JSON.stringify(r.body));
      const lines = await t.prisma.saleLine.findMany({ where: { sale: { orgId: f.orgId, idempotencyKey: { in: [old.idempotencyKey as string, now.idempotencyKey as string] } } }, include: { sale: true } });
      const byKey = new Map(lines.map((l) => [l.sale.idempotencyKey, l.unitPrice.toString()]));
      assert.equal(byKey.get(old.idempotencyKey as string), "7"); assert.equal(byKey.get(now.idempotencyKey as string), "10");
    });

    it("a manual discount above the tenant limit needs the same manager approval offline as online: parked, nothing sold; within the limit it is applied", async () => {
      const { drug, lot } = await sellable(5, "100.00");
      const free = offlineSale(drug.id, { lines: [{ drugId: drug.id, quantity: 1, discount: "100.00" }], payments: [{ method: "CASH", amount: "0.01" }] });
      const r = await sync([free]);
      assert.equal(r.body.results[0].status, "CONFLICT", JSON.stringify(r.body));
      assert.match(r.body.results[0].reason, /APPROVAL_REQUIRED/);
      assert.equal(await salesFor(free.idempotencyKey as string), 0); assert.equal(await ledgerOnHand(t.prisma, lot.id), 5);
      const small = offlineSale(drug.id, { lines: [{ drugId: drug.id, quantity: 1, discount: "5.00" }], payments: [{ method: "CASH", amount: "95.00" }] });
      assert.equal((await sync([small])).body.results[0].status, "APPLIED");
      assert.equal(await ledgerOnHand(t.prisma, lot.id), 4);
      // a manager syncing the same big discount is allowed (own permission), so the control is the approval and not the offline path
      const big = offlineSale(drug.id, { lines: [{ drugId: drug.id, quantity: 1, discount: "50.00" }], payments: [{ method: "CASH", amount: "50.00" }] });
      assert.equal((await sync([big], f.users.manager.token)).body.results[0].status, "APPLIED");
    });

    it("a sale dated in the future is refused (it would be priced from a price list that is not in force yet): parked, nothing sold", async () => {
      const { drug, lot } = await sellable(5);
      const s = offlineSale(drug.id, { clientCreatedAt: new Date(Date.now() + 3 * 86_400_000).toISOString() });
      const r = await sync([s]);
      assert.equal(r.body.results[0].status, "CONFLICT", JSON.stringify(r.body)); assert.match(r.body.results[0].reason, /OFFLINE_TIME_IN_FUTURE/);
      assert.equal(await salesFor(s.idempotencyKey as string), 0); assert.equal(await ledgerOnHand(t.prisma, lot.id), 5);
      const skew = offlineSale(drug.id, { clientCreatedAt: new Date(Date.now() + 60_000).toISOString() });
      assert.equal((await sync([skew])).body.results[0].status, "APPLIED", "a minute of clock skew is tolerated");
    });

    it("offline customer credit still honours the limit at sync time: parked CREDIT_LIMIT_EXCEEDED, balance unchanged", async () => {
      const { drug, lot } = await sellable(5);
      const acct = await t.http.post("/api/v1/pos/customers").set(cashier()).send({ displayName: "W442 limit", phone: phone(), creditLimit: "5.00" });
      const s = offlineSale(drug.id, { customerAccountId: acct.body.id, payments: [{ method: "CUSTOMER_CREDIT", amount: "10.00" }] });
      const r = await sync([s]);
      assert.equal(r.body.results[0].status, "CONFLICT"); assert.match(r.body.results[0].reason, /CREDIT_LIMIT_EXCEEDED/);
      assert.equal(await salesFor(s.idempotencyKey as string), 0); assert.equal(await ledgerOnHand(t.prisma, lot.id), 5);
      assert.equal((await t.prisma.customerAccount.findUniqueOrThrow({ where: { id: acct.body.id } })).balance.toString(), "0");
    });

    it("an offline sale applies even when no shift is open on the server (it was rung up under a shift that has since closed)", async () => {
      const { drug } = await sellable(5);
      const idem = key();
      const r = await sync([offlineSale(drug.id, { idempotencyKey: idem })]);
      assert.equal(r.body.results[0].status, "APPLIED");
      assert.equal(await salesFor(idem), 1);
    });
  });

  // ------------------------------------------------------------------ R015 unsynced items are shown (server side of the list)
  describe("R015 parked offline sales are listed for the manager with their reason, and only for that tenant", () => {
    it("the conflict list shows the unresolved sale with its reason and payload key; a resolved one leaves the open list; a cashier cannot read or resolve", async () => {
      const { drug } = await sellable(5);
      const s = offlineSale(drug.id, { payments: [{ method: "CARD", amount: "10.00" }] });
      const r = await sync([s]); const id = r.body.results[0].conflictId as string;
      const list = await t.http.get("/api/v1/pos/sync/conflicts").set(manager());
      assert.equal(list.status, 200);
      const mine = list.body.find((c: { id: string }) => c.id === id);
      assert.ok(mine, "the parked sale is shown"); assert.equal(mine.idempotencyKey, s.idempotencyKey); assert.match(mine.reason, /OFFLINE_METHOD_NOT_SUPPORTED/); assert.equal(mine.resolved, false);
      assert.equal((await t.http.get("/api/v1/pos/sync/conflicts").set(cashier())).status, 403);
      assert.equal((await t.http.post(`/api/v1/pos/sync/conflicts/${id}/resolve`).set(cashier()).send({ action: "DISCARD" })).status, 403);
      const other = await t.http.get("/api/v1/pos/sync/conflicts").set(auth(g.users.manager.token));
      assert.ok(!other.body.some((c: { id: string }) => c.id === id), "another organisation sees this tenant's parked sale");
      assert.equal((await t.http.post(`/api/v1/pos/sync/conflicts/${id}/resolve`).set(auth(g.users.manager.token)).send({ action: "DISCARD" })).status, 404);
      const done = await t.http.post(`/api/v1/pos/sync/conflicts/${id}/resolve`).set(manager()).send({ action: "DISCARD" });
      assert.equal(done.status, 201, JSON.stringify(done.body));
      assert.ok(!(await t.http.get("/api/v1/pos/sync/conflicts").set(manager())).body.some((c: { id: string }) => c.id === id), "resolved leaves the open list");
      assert.equal((await t.http.post(`/api/v1/pos/sync/conflicts/${id}/resolve`).set(manager()).send({ action: "DISCARD" })).body.code, "ALREADY_RESOLVED");
      assert.equal(await salesFor(s.idempotencyKey as string), 0, "a discarded sale is never applied by a later replay");
      assert.equal((await sync([s])).body.results[0].status, "CONFLICT");
      assert.equal(await salesFor(s.idempotencyKey as string), 0);
    });

    it("a sale parked for lack of stock and then DISCARDED by a manager is never applied by a later replay, even after the stock arrives", async () => {
      const drug = await seedDrug(t, f, { price: "10.00" });
      const s = offlineSale(drug.id);
      const r = await sync([s]);
      assert.equal(r.body.results[0].status, "CONFLICT"); assert.match(r.body.results[0].reason, /INSUFFICIENT_STOCK|NO_SELLABLE_LOT/);
      assert.equal((await t.http.post(`/api/v1/pos/sync/conflicts/${r.body.results[0].conflictId}/resolve`).set(manager()).send({ action: "DISCARD" })).status, 201);
      const lot = await receive(t, f, { drugId: drug.id, quantity: 5 });
      const again = await sync([s]);
      assert.equal(again.body.results[0].status, "CONFLICT"); assert.match(again.body.results[0].reason, /DISCARDED/);
      assert.equal(await salesFor(s.idempotencyKey as string), 0); assert.equal(await ledgerOnHand(t.prisma, lot.id), 5);
    });

    it("every parked sale writes one audit entry", async () => {
      const { drug } = await sellable(5);
      const before = await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: "pos.sync_conflict" } });
      await sync([offlineSale(drug.id, { payments: [{ method: "WALLET", amount: "10.00", walletRef: "w" }] })]);
      assert.equal(await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: "pos.sync_conflict" } }), before + 1);
    });
  });
});
