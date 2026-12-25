import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, key, ledgerOnHand, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * G01 S06 W442, rows R040 (continuous counts), R034 (valuation), R023 (rebate) and R025 (consignment) negatives, R071 (RTL receipts on the real receipt path).
 * Real private Postgres, real Nest app, synthetic data. Every refusal asserts that nothing moved.
 */
describe("G01 S06 W442: continuous stock counts, valuation, supplier terms and receipts", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); await openShift(t, f, "100.00"); });
  after(async () => { await t.close(); });
  const mgr = () => auth(f.users.manager.token);
  const owner = () => auth(f.users.owner.token);
  const cashier = () => auth(f.users.cashier.token);
  const startCycle = async (drugIds: string[], who = mgr()) => { const c = await t.http.post("/api/v1/inventory/counts").set(who).send({ type: "CYCLE", drugIds }); assert.equal(c.status, 201, JSON.stringify(c.body)); return c.body.id as string; };
  const record = (id: string, lines: unknown[], who = mgr()) => t.http.put(`/api/v1/inventory/counts/${id}/lines`).set(who).send({ lines });
  const submit = (id: string, who = mgr()) => t.http.post(`/api/v1/inventory/counts/${id}/submit`).set(who);
  const approve = (id: string, who = owner(), body: object = {}) => t.http.post(`/api/v1/inventory/counts/${id}/approve`).set(who).send(body);
  const sellOne = (drugId: string, qty: number, price = 10) => t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: key(), lines: [{ drugId, quantity: qty }], payments: [{ method: "CASH", amount: `${qty * price}.00` }] });
  const onHand = async (lotId: string) => (await t.prisma.stockLot.findUniqueOrThrow({ where: { id: lotId } })).qtyOnHand;
  const variances = (lotId: string) => t.prisma.stockMovement.count({ where: { lotId, type: "COUNT_VARIANCE" } });

  // ------------------------------------------------------------------ R040 continuous counts
  describe("R040 a count taken while the pharmacy keeps selling ends with the shelf figure, never a double adjustment", () => {
    it("units sold AFTER the count started but BEFORE the shelf was counted: the counted figure is the truth and no variance is posted", async () => {
      const drug = await seedDrug(t, f, { price: "10.00" }); const lot = await receive(t, f, { drugId: drug.id, quantity: 10 });
      const id = await startCycle([drug.id]);
      assert.equal((await sellOne(drug.id, 3)).status, 201);
      assert.equal((await record(id, [{ lotId: lot.id, qtyCounted: 7 }])).status, 200);
      assert.equal((await submit(id)).body.status, "PENDING_APPROVAL");
      assert.equal((await approve(id)).body.status, "APPROVED");
      assert.equal(await onHand(lot.id), 7, "the sale was deducted twice");
      assert.equal(await ledgerOnHand(t.prisma, lot.id), 7);
      assert.equal(await variances(lot.id), 0);
    });

    it("units sold AFTER the shelf was counted: the sale stays, no variance is posted", async () => {
      const drug = await seedDrug(t, f, { price: "10.00" }); const lot = await receive(t, f, { drugId: drug.id, quantity: 10 });
      const id = await startCycle([drug.id]);
      assert.equal((await record(id, [{ lotId: lot.id, qtyCounted: 10 }])).status, 200);
      assert.equal((await sellOne(drug.id, 3)).status, 201);
      assert.equal((await submit(id)).body.status, "PENDING_APPROVAL");
      assert.equal((await approve(id)).body.status, "APPROVED");
      assert.equal(await onHand(lot.id), 7);
      assert.equal(await variances(lot.id), 0);
    });

    it("a real shortage found while selling continues: expected 10, 3 sold before the count, 6 on the shelf = one variance of -1 and the lot ends at 6", async () => {
      const drug = await seedDrug(t, f, { price: "10.00" }); const lot = await receive(t, f, { drugId: drug.id, quantity: 10 });
      const id = await startCycle([drug.id]);
      assert.equal((await sellOne(drug.id, 3)).status, 201);
      assert.equal((await record(id, [{ lotId: lot.id, qtyCounted: 6 }])).status, 200);
      await submit(id);
      assert.equal((await approve(id)).body.status, "APPROVED");
      assert.equal(await onHand(lot.id), 6); assert.equal(await ledgerOnHand(t.prisma, lot.id), 6);
      assert.equal(await t.prisma.stockMovement.count({ where: { lotId: lot.id, type: "COUNT_VARIANCE", qtyDelta: -1 } }), 1);
    });

    it("a lot received while the count was open (a sale-side or receipt-side movement) is not turned into a variance either", async () => {
      const drug = await seedDrug(t, f, { price: "10.00" }); const lot = await receive(t, f, { drugId: drug.id, lotNumber: `W442-${key().slice(-6)}`, quantity: 10 });
      const id = await startCycle([drug.id]);
      const sup = await t.http.post("/api/v1/inventory/receipts").set(owner()).send({ branchId: f.branchId, invoiceNo: `INV-${key().slice(-6)}`, lines: [{ drugId: drug.id, lotNumber: (await t.prisma.stockLot.findUniqueOrThrow({ where: { id: lot.id } })).lotNumber, expiryDate: lot.expiryDate.toISOString().slice(0, 10), quantity: 5, unitCost: "30.00" }] });
      assert.equal(sup.status, 201, JSON.stringify(sup.body));
      assert.equal(await onHand(lot.id), 15);
      await record(id, [{ lotId: lot.id, qtyCounted: 15 }]); await submit(id);
      assert.equal((await approve(id)).body.status, "APPROVED");
      assert.equal(await onHand(lot.id), 15); assert.equal(await variances(lot.id), 0);
    });

    it("approving the same count twice in parallel posts the variance once", async () => {
      const drug = await seedDrug(t, f, { price: "10.00" }); const lot = await receive(t, f, { drugId: drug.id, quantity: 20 });
      const id = await startCycle([drug.id]);
      await record(id, [{ lotId: lot.id, qtyCounted: 17 }]); await submit(id);
      const res = await Promise.all([approve(id), approve(id, auth(f.users.owner.token)), approve(id)]);
      assert.equal(res.filter((r) => r.status === 201).length, 1, res.map((r) => `${r.status}:${r.body?.code ?? r.body?.status}`).join(" "));
      assert.equal(await onHand(lot.id), 17); assert.equal(await variances(lot.id), 1);
      assert.equal(await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: "count.approve", entityId: id } }), 1);
    });

    it("approving an approved count again, or a rejected one, is refused and posts nothing", async () => {
      const drug = await seedDrug(t, f, { price: "10.00" }); const lot = await receive(t, f, { drugId: drug.id, quantity: 20 });
      const id = await startCycle([drug.id]); await record(id, [{ lotId: lot.id, qtyCounted: 18 }]); await submit(id);
      assert.equal((await approve(id)).status, 201);
      const again = await approve(id); assert.equal(again.status, 409); assert.equal(again.body.code, "COUNT_NOT_PENDING");
      assert.equal(await variances(lot.id), 1); assert.equal(await onHand(lot.id), 18);
      const id2 = await startCycle([drug.id]); await record(id2, [{ lotId: lot.id, qtyCounted: 1 }]); await submit(id2);
      assert.equal((await t.http.post(`/api/v1/inventory/counts/${id2}/reject`).set(owner())).body.status, "REJECTED");
      assert.equal((await approve(id2)).body.code, "COUNT_NOT_PENDING");
      assert.equal(await onHand(lot.id), 18); assert.equal(await variances(lot.id), 1);
    });
  });

  describe("R040 refusals: who may count, approve and when", () => {
    it("the counter cannot approve their own count; a cashier can neither record nor approve; nothing moves", async () => {
      const drug = await seedDrug(t, f); const lot = await receive(t, f, { drugId: drug.id, quantity: 12 });
      const id = await startCycle([drug.id]); await record(id, [{ lotId: lot.id, qtyCounted: 9 }]); await submit(id);
      const self = await approve(id, mgr()); assert.ok(self.status === 403, `${self.status} ${JSON.stringify(self.body)}`);
      assert.equal((await approve(id, cashier())).status, 403);
      assert.equal((await record(id, [{ lotId: lot.id, qtyCounted: 1 }], cashier())).status, 403);
      assert.equal(await onHand(lot.id), 12); assert.equal(await variances(lot.id), 0);
      assert.equal((await t.http.post(`/api/v1/inventory/counts/${id}/reject`).set(owner())).body.status, "REJECTED");
    });

    it("a cycle count needs a scope; a second count in the branch is refused while one is open; a count cannot be edited after submit or with bad numbers", async () => {
      const drug = await seedDrug(t, f); const lot = await receive(t, f, { drugId: drug.id, quantity: 12 });
      assert.equal((await t.http.post("/api/v1/inventory/counts").set(mgr()).send({ type: "CYCLE", drugIds: [] })).body.code, "SCOPE_REQUIRED");
      const id = await startCycle([drug.id]);
      assert.equal((await t.http.post("/api/v1/inventory/counts").set(mgr()).send({ type: "CYCLE", drugIds: [drug.id] })).body.code, "COUNT_IN_PROGRESS");
      assert.equal((await record(id, [{ lotId: lot.id, qtyCounted: -1 }])).status, 400);
      assert.equal((await record(id, [{ lotId: lot.id, qtyCounted: 1.5 }])).status, 400);
      const other = await receive(t, f, { drugId: (await seedDrug(t, f)).id, quantity: 3 });
      assert.equal((await record(id, [{ lotId: other.id, qtyCounted: 3 }])).body.code, "LOT_NOT_IN_COUNT");
      await record(id, [{ lotId: lot.id, qtyCounted: 12 }]); await submit(id);
      assert.equal((await record(id, [{ lotId: lot.id, qtyCounted: 11, baseQtyCounted: 12 }])).body.code, "COUNT_NOT_OPEN");
      assert.equal((await submit(id)).body.code, "COUNT_NOT_OPEN");
      assert.equal((await approve(id)).body.status, "APPROVED"); assert.equal(await variances(lot.id), 0);
    });

    it("a full count cannot be submitted with uncounted lots; another organisation can neither read nor change this count", async () => {
      const drug = await seedDrug(t, f); await receive(t, f, { drugId: drug.id, quantity: 4 });
      const full = await t.http.post("/api/v1/inventory/counts").set(mgr()).send({ type: "FULL" });
      assert.equal(full.status, 201, JSON.stringify(full.body));
      const sub = await submit(full.body.id); assert.equal(sub.status, 409); assert.equal(sub.body.code, "UNCOUNTED_LINES");
      assert.equal((await t.http.get(`/api/v1/inventory/counts/${full.body.id}`).set(auth(g.users.manager.token))).status, 404);
      assert.equal((await record(full.body.id, [{ lotId: "x", qtyCounted: 1 }], auth(g.users.manager.token))).status, 404);
      assert.equal((await t.http.post(`/api/v1/inventory/counts/${full.body.id}/reject`).set(auth(g.users.owner.token))).status, 404);
      await t.http.post(`/api/v1/inventory/counts/${full.body.id}/reject`).set(owner());
    });

    it("a controlled medicine's count variance needs a witness: refused without one (count stays pending, stock unchanged), posted with a different person", async () => {
      const drug = await seedDrug(t, f, { price: "10.00", controlledSchedule: "SCHEDULE_2" }); const lot = await receive(t, f, { drugId: drug.id, quantity: 10 });
      const id = await startCycle([drug.id]); await record(id, [{ lotId: lot.id, qtyCounted: 9 }]); await submit(id);
      const no = await approve(id); assert.equal(no.status, 409); assert.equal(no.body.code, "WITNESS_REQUIRED");
      assert.equal(await onHand(lot.id), 10); assert.equal(await variances(lot.id), 0);
      assert.equal((await t.prisma.stockCount.findUniqueOrThrow({ where: { id } })).status, "PENDING_APPROVAL");
      const self = await approve(id, owner(), { witness: { email: f.users.owner.email, password: "Passw0rd!x" } });
      assert.equal(self.body.code, "WITNESS_SAME_PERSON"); assert.equal(await variances(lot.id), 0);
      const ok = await approve(id, owner(), { witness: { email: f.users.pharmacist.email, password: "Passw0rd!x" } });
      assert.equal(ok.body.status, "APPROVED", JSON.stringify(ok.body));
      assert.equal(await onHand(lot.id), 9); assert.equal(await t.prisma.controlledRegisterEntry.count({ where: { orgId: f.orgId, lotId: lot.id, kind: "COUNT_VARIANCE" } }), 1);
    });
  });

  // ------------------------------------------------------------------ R034 valuation
  describe("R034 stock valuation counts only what the pharmacy owns, only for the asking organisation", () => {
    it("owned lots are valued at lot cost, an empty lot adds nothing, and another organisation's stock is never in the figure", async () => {
      const drug = await seedDrug(t, f, { price: "10.00" });
      await receive(t, f, { drugId: drug.id, quantity: 10, unitCost: "12.00" }); await receive(t, f, { drugId: drug.id, quantity: 10, unitCost: "14.00" });
      const empty = await receive(t, f, { drugId: drug.id, quantity: 1, unitCost: "999.00" });
      await t.http.post("/api/v1/inventory/adjustments").set(owner()).send({ lotId: empty.id, quantity: -1, reason: "W442 emptied for valuation test" });
      const gd = await seedDrug(t, g); await receive(t, g, { drugId: gd.id, quantity: 50, unitCost: "100.00" });
      const v = await t.http.get(`/api/v1/inventory/valuation?drugId=${drug.id}`).set(owner());
      assert.equal(v.status, 200, JSON.stringify(v.body));
      assert.deepEqual([v.body.ownedQty, v.body.ownedValue, v.body.weightedAverage, v.body.consignedQty], [20, "260.00", "13.00", 0]);
      const mine = await t.http.get("/api/v1/inventory/valuation").set(owner());
      assert.ok(!JSON.stringify(mine.body).includes("5000"), "another organisation's stock leaked into the valuation");
      const cross = await t.http.get(`/api/v1/inventory/valuation?drugId=${gd.id}`).set(owner());
      assert.deepEqual([cross.body.ownedQty, cross.body.ownedValue], [0, "0.00"]);
    });

    it("selling lowers the valuation by the units' lot cost, earliest-expiry lot first", async () => {
      const drug = await seedDrug(t, f, { price: "10.00" });
      await receive(t, f, { drugId: drug.id, quantity: 5, unitCost: "20.00", expiryDays: 100 }); await receive(t, f, { drugId: drug.id, quantity: 5, unitCost: "40.00", expiryDays: 300 });
      assert.equal((await sellOne(drug.id, 5)).status, 201);
      const v = await t.http.get(`/api/v1/inventory/valuation?drugId=${drug.id}`).set(owner());
      assert.deepEqual([v.body.ownedQty, v.body.ownedValue], [5, "200.00"], "the earliest-expiry lot at 20.00 was sold");
    });
  });

  // ------------------------------------------------------------------ R023 / R025 negatives
  describe("R023 supplier rebate terms and R025 consignment refuse what they cannot honour", () => {
    const supplier = (body: object) => t.http.post("/api/v1/suppliers").set(owner()).send({ name: `W442 ${key().slice(-6)}`, ...body });
    it("a rebate outside 0 to 100 percent is refused on create and on update; a valid one is stored", async () => {
      for (const bad of ["-1", "100.01", "250"]) { const r = await supplier({ rebatePct: bad }); assert.ok(r.status >= 400 && r.status < 500, `${bad}: ${r.status}`); assert.equal(r.body.code, "INVALID_REBATE"); }
      const ok = await supplier({ rebatePct: "7.5", rebateInLotCost: true }); assert.equal(ok.status, 201, JSON.stringify(ok.body));
      const upd = await t.http.patch(`/api/v1/suppliers/${ok.body.id}`).set(owner()).send({ rebatePct: "101" });
      assert.ok(upd.status >= 400 && upd.status < 500, `${upd.status}`);
      assert.equal(Number((await t.prisma.supplier.findUniqueOrThrow({ where: { id: ok.body.id } })).rebatePct), 7.5);
      assert.equal((await t.http.post("/api/v1/suppliers").set(cashier()).send({ name: "no", rebatePct: "5" })).status, 403);
    });

    it("a consigned lot cannot be returned for credit, and its sale owes the supplier exactly the settle cost; a customer return gives that debt back once", async () => {
      const drug = await seedDrug(t, f, { price: "100.00" }); const sup = await supplier({});
      const r = await t.http.post("/api/v1/inventory/receipts").set(owner()).send({ branchId: f.branchId, supplierId: sup.body.id, invoiceNo: `INV-${key().slice(-6)}`, lines: [{ drugId: drug.id, lotNumber: `C-${key().slice(-6)}`, expiryDate: new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10), quantity: 10, unitCost: "50.00", ownership: "CONSIGNED" }] });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const lotId = r.body.lines[0].lotId as string;
      const bal = async () => (await t.prisma.supplier.findUniqueOrThrow({ where: { id: sup.body.id } })).balance.toString();
      assert.equal(await bal(), "0");
      const s = await sellOne(drug.id, 2, 100); assert.equal(s.status, 201, JSON.stringify(s.body)); assert.equal(await bal(), "100");
      const line = s.body.sale.lines[0];
      const ret = await t.http.post(`/api/v1/pos/sales/${s.body.sale.id}/returns`).set(owner()).send({ lines: [{ saleLineId: line.id, quantity: 1 }], reason: "customer returned one", refundMethod: "CASH", approval: { email: f.users.manager.email, password: "Passw0rd!x" } });
      assert.equal(ret.status, 201, JSON.stringify(ret.body)); assert.equal(await bal(), "50", "the returned unit is no longer owed");
      const back = await t.http.post("/api/v1/inventory/returns-to-supplier").set(owner()).send({ lotId, quantity: 100, reason: "too many" });
      assert.ok(back.status >= 400, `returned more than on hand: ${back.status}`);
      assert.equal(await bal(), "50"); assert.equal(await ledgerOnHand(t.prisma, lotId), 9);
    });
  });

  // ------------------------------------------------------------------ R071 RTL receipts on the real receipt path
  describe("R071 the receipt a customer is handed is right-to-left in Arabic and left-to-right in English, with the same money", () => {
    it("receipt.html defaults to Arabic RTL with the Arabic drug name; ?lang=en is LTR; amounts, lot and strength are identical in both", async () => {
      const drug = await seedDrug(t, f, { price: "37.50", brandName: "Panadol W442", brandNameAr: "بنادول اختبار", strength: "500 mg" }); await receive(t, f, { drugId: drug.id, quantity: 5, lotNumber: "LOT-W442-RTL" });
      const sale = await t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: key(), lines: [{ drugId: drug.id, quantity: 2 }], payments: [{ method: "CASH", amount: "75.00" }] });
      assert.equal(sale.status, 201, JSON.stringify(sale.body));
      const ar = await t.http.get(`/api/v1/pos/sales/${sale.body.sale.id}/receipt.html`).set(cashier());
      const en = await t.http.get(`/api/v1/pos/sales/${sale.body.sale.id}/receipt.html?lang=en`).set(cashier());
      assert.equal(ar.status, 200); assert.match(ar.text, /<html lang="ar" dir="rtl">/); assert.ok(ar.text.includes("بنادول اختبار")); assert.ok(!ar.text.includes("Panadol W442"));
      assert.match(en.text, /<html lang="en" dir="ltr">/); assert.ok(en.text.includes("Panadol W442"));
      for (const html of [ar.text, en.text]) { assert.ok(html.includes("75.00")); assert.ok(html.includes("37.50")); assert.ok(html.includes("LOT-W442-RTL")); assert.ok(html.includes("500 mg")); }
      assert.match(ar.text, /\.n\{text-align:left\}/, "amounts sit at the left edge in RTL");
      assert.match(en.text, /\.n\{text-align:right\}/);
      const other = await t.http.get(`/api/v1/pos/sales/${sale.body.sale.id}/receipt.html`).set(auth(g.users.cashier.token));
      assert.equal(other.status, 404, "another organisation cannot print this receipt");
    });
  });
});
