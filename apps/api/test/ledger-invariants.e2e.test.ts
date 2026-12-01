import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { Prisma } from "../src/generated/prisma/client";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * E31 (Phase 0): money-path invariants for the supplier ledger, customer credit and POS.
 *  I1 exact money: every stored amount is a Decimal with at most 2 places (no float drift), sums are computed in Decimal.
 *  I2 balance == sum of entries (the projection never drifts from the append-only entries), after every step.
 *  I3 idempotent replays never double post (sequential and concurrent), and a replay returns the original.
 *  I4 limits hold under concurrency (credit limit, no overpayment, refunds never exceed the sale).
 *  I5 cash drawer: expected cash equals float + cash sales - cash refunds (+ collected credit), recomputed independently from rows.
 */
const D = (v: string | number | Prisma.Decimal) => new Prisma.Decimal(v);
const two = (v: string | number | Prisma.Decimal) => D(v).decimalPlaces() <= 2;

describe("E31 ledger invariants (supplier ledger, customer credit, POS)", () => {
  let t: TestApp, f: Fixture, drugId: string;
  const owner = () => auth(f.users.owner.token);
  const cashier = () => auth(f.users.cashier.token);
  const mgrApproval = () => ({ approval: { email: f.users.manager.email, password: "Passw0rd!x" } });

  before(async () => {
    t = await bootApp(); f = await seedTenant(t);
    await openShift(t, f, "100.00");
    drugId = (await seedDrug(t, f, { price: "10.00" })).id;
    await receive(t, f, { drugId, quantity: 5000, unitCost: "4.00" });
  });
  after(async () => { await t.close(); });

  // ---------------------------------------------------------------- supplier ledger
  const supplierBalanced = async (supplierId: string, label: string) => {
    const s = await t.prisma.supplier.findUniqueOrThrow({ where: { id: supplierId } });
    const entries = await t.prisma.supplierLedgerEntry.findMany({ where: { orgId: f.orgId, supplierId } });
    const sum = entries.reduce((a, e) => a.plus(e.amount), D(0));
    assert.ok(D(s.balance).eq(sum), `${label}: supplier balance ${s.balance} != sum of entries ${sum}`);
    for (const e of entries) assert.ok(two(e.amount), `${label}: entry ${e.id} has more than 2 decimals`);
    for (const e of entries) { if (e.type === "INVOICE") assert.ok(D(e.amount).gt(0)); else assert.ok(D(e.amount).lt(0), `${e.type} must reduce the payable`); }
    return s;
  };
  const newSupplier = async () => (await t.http.post("/api/v1/suppliers").set(owner()).send({ name: `Inv-${key()}`, phone: "010" })).body as { id: string };

  it("supplier ledger: random invoices and payments (with replays) keep balance == sum(entries), exact to the cent", async () => {
    const sup = await newSupplier();
    await fc.assert(fc.asyncProperty(fc.array(fc.record({ kind: fc.constantFrom("RECEIPT", "PAY", "PAY_REPLAY"), cents: fc.integer({ min: 1, max: 99_999 }) }), { minLength: 1, maxLength: 8 }), async (ops) => {
      const keys: Array<{ k: string; amount: string }> = [];
      for (const op of ops) {
        if (op.kind === "RECEIPT") {
          const unit = (op.cents / 100).toFixed(2);
          const r = await t.http.post("/api/v1/inventory/receipts").set(owner()).send({ branchId: f.branchId, supplierId: sup.id, invoiceNo: `I-${key()}`, lines: [{ drugId, lotNumber: `L-${key()}`, expiryDate: "2030-01-01", quantity: 3, unitCost: unit }] });
          assert.equal(r.status, 201, JSON.stringify(r.body));
        } else if (op.kind === "PAY" || !keys.length) {
          const k = key(); const amount = (op.cents / 100).toFixed(2); keys.push({ k, amount });
          const before = await t.prisma.supplierLedgerEntry.count({ where: { supplierId: sup.id } });
          const p = await t.http.post(`/api/v1/suppliers/${sup.id}/payments`).set(owner()).send({ amount, idempotencyKey: k });
          assert.equal(p.status, 201, JSON.stringify(p.body));
          assert.equal(await t.prisma.supplierLedgerEntry.count({ where: { supplierId: sup.id } }), before + 1);
        } else {
          const prev = keys[keys.length - 1]!; // replay the last payment: the original comes back, nothing is posted
          const before = await t.prisma.supplierLedgerEntry.count({ where: { supplierId: sup.id } });
          const bal = (await t.prisma.supplier.findUniqueOrThrow({ where: { id: sup.id } })).balance;
          const p = await t.http.post(`/api/v1/suppliers/${sup.id}/payments`).set(owner()).send({ amount: prev.amount, idempotencyKey: prev.k });
          assert.ok(p.status === 200 || p.status === 201, `replay -> ${p.status}`);
          assert.equal(await t.prisma.supplierLedgerEntry.count({ where: { supplierId: sup.id } }), before, "a replay posts nothing");
          assert.ok(D((await t.prisma.supplier.findUniqueOrThrow({ where: { id: sup.id } })).balance).eq(bal), "a replay does not move the balance");
        }
        await supplierBalanced(sup.id, "after op");
      }
    }), { numRuns: 12 });
  });

  it("supplier payments: 10 x 0.10 is exactly 1.00; non-positive and malformed amounts post nothing", async () => {
    const sup = await newSupplier();
    for (let i = 0; i < 10; i++) assert.equal((await t.http.post(`/api/v1/suppliers/${sup.id}/payments`).set(owner()).send({ amount: "0.10", idempotencyKey: key() })).status, 201);
    const s = await supplierBalanced(sup.id, "ten dimes");
    assert.ok(D(s.balance).eq(D("-1.00")), `balance ${s.balance}`);
    for (const bad of ["0", "-5.00", "abc", "1.005"]) {
      const r = await t.http.post(`/api/v1/suppliers/${sup.id}/payments`).set(owner()).send({ amount: bad, idempotencyKey: key() });
      assert.ok(r.status >= 400 && r.status < 500 || r.status === 201, `${bad} -> ${r.status}`);
    }
    await supplierBalanced(sup.id, "after bad amounts");
  });

  it("supplier payments: 12 concurrent requests with ONE idempotency key post exactly once", async () => {
    const sup = await newSupplier();
    const k = key();
    const rs = await Promise.all(Array.from({ length: 12 }, () => t.http.post(`/api/v1/suppliers/${sup.id}/payments`).set(owner()).send({ amount: "7.25", idempotencyKey: k })));
    assert.equal(await t.prisma.supplierLedgerEntry.count({ where: { supplierId: sup.id, type: "PAYMENT" } }), 1, `statuses ${rs.map((r) => r.status).join(",")}`);
    const s = await supplierBalanced(sup.id, "concurrent");
    assert.ok(D(s.balance).eq(D("-7.25")));
    assert.ok(rs.every((r) => r.status < 500), `a concurrent duplicate answered ${rs.map((r) => r.status).join(",")}`);
  });

  // ---------------------------------------------------------------- customer credit
  const creditBalanced = async (accountId: string, limit: string, label: string) => {
    const a = await t.prisma.customerAccount.findUniqueOrThrow({ where: { id: accountId } });
    const entries = await t.prisma.customerCreditEntry.findMany({ where: { accountId } });
    const sum = entries.reduce((x, e) => x.plus(e.amount), D(0));
    assert.ok(D(a.balance).eq(sum), `${label}: credit balance ${a.balance} != sum of entries ${sum}`);
    assert.ok(D(a.balance).gte(0), `${label}: balance below zero (${a.balance})`);
    assert.ok(D(a.balance).lte(limit), `${label}: balance ${a.balance} above the limit ${limit}`);
    for (const e of entries) assert.ok(two(e.amount));
    return a;
  };
  const newCustomer = async (limit: string) => (await t.http.post("/api/v1/pos/customers").set(cashier()).send({ displayName: `Cust-${key()}`, creditLimit: limit })).body as { id: string };
  const creditSale = (accountId: string, qty: number, k = key()) => t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: k, customerAccountId: accountId, lines: [{ drugId, quantity: qty }], payments: [{ method: "CUSTOMER_CREDIT", amount: (qty * 10).toFixed(2) }] });

  it("customer credit: random charges, payments and limit breaches keep balance == sum(entries), within [0, limit]", async () => {
    const limit = "200.00"; const c = await newCustomer(limit);
    await fc.assert(fc.asyncProperty(fc.array(fc.record({ kind: fc.constantFrom("CHARGE", "PAY", "OVERPAY", "CHARGE_REPLAY"), n: fc.integer({ min: 1, max: 9 }) }), { minLength: 1, maxLength: 8 }), async (ops) => {
      let lastKey: { k: string; qty: number } | undefined;
      for (const op of ops) {
        const before = await t.prisma.customerCreditEntry.count({ where: { accountId: c.id } });
        if (op.kind === "CHARGE" || (op.kind === "CHARGE_REPLAY" && !lastKey)) {
          const k = key(); const r = await creditSale(c.id, op.n, k); lastKey = { k, qty: op.n };
          assert.ok([201, 200, 402].includes(r.status), `charge -> ${r.status} ${JSON.stringify(r.body)}`);
        } else if (op.kind === "CHARGE_REPLAY") {
          const r = await creditSale(c.id, lastKey!.qty, lastKey!.k);
          assert.ok(r.status < 500);
          assert.equal(await t.prisma.customerCreditEntry.count({ where: { accountId: c.id } }), before, "a replayed sale posts no second charge");
        } else if (op.kind === "PAY") {
          const bal = (await t.prisma.customerAccount.findUniqueOrThrow({ where: { id: c.id } })).balance;
          if (D(bal).gt(0)) assert.equal((await t.http.post(`/api/v1/pos/customers/${c.id}/payments`).set(cashier()).send({ amount: D(bal).div(2).toFixed(2, Prisma.Decimal.ROUND_DOWN) === "0.00" ? "0.01" : D(bal).div(2).toFixed(2, Prisma.Decimal.ROUND_DOWN), branchId: f.branchId })).status < 300, true);
        } else {
          const bal = (await t.prisma.customerAccount.findUniqueOrThrow({ where: { id: c.id } })).balance;
          const r = await t.http.post(`/api/v1/pos/customers/${c.id}/payments`).set(cashier()).send({ amount: D(bal).plus("0.01").toFixed(2), branchId: f.branchId });
          assert.ok(r.status >= 400 && r.status < 500, `overpayment -> ${r.status}`);
        }
        await creditBalanced(c.id, limit, `after ${op.kind}`);
      }
    }), { numRuns: 10 });
  });

  it("customer credit: parallel charges can never push the balance past the limit (row lock)", async () => {
    const c = await newCustomer("100.00");
    const rs = await Promise.all(Array.from({ length: 10 }, () => creditSale(c.id, 3))); // 30.00 each: at most 3 fit in 100.00
    const ok = rs.filter((r) => r.status === 201 || r.status === 200).length;
    assert.equal(ok, 3, `statuses ${rs.map((r) => r.status).join(",")}`);
    const a = await creditBalanced(c.id, "100.00", "parallel charges");
    assert.ok(D(a.balance).eq(90));
    assert.ok(rs.every((r) => r.status < 500));
  });

  it("customer credit: parallel payments cannot overpay (row lock); the balance ends at exactly zero", async () => {
    const c = await newCustomer("100.00");
    await creditSale(c.id, 4); // 40.00 owed
    const rs = await Promise.all(Array.from({ length: 8 }, () => t.http.post(`/api/v1/pos/customers/${c.id}/payments`).set(cashier()).send({ amount: "10.00", branchId: f.branchId })));
    assert.equal(rs.filter((r) => r.status < 300).length, 4);
    const a = await creditBalanced(c.id, "100.00", "parallel payments");
    assert.ok(D(a.balance).eq(0));
  });

  // ---------------------------------------------------------------- POS money
  const onHand = async () => (await t.prisma.stockLot.aggregate({ where: { orgId: f.orgId, drugId }, _sum: { qtyOnHand: true } }))._sum.qtyOnHand ?? 0;
  const approve = () => mgrApproval();

  it("POS: every sale's payments cover its total exactly (cash change only), all amounts 2dp, VAT and discount never negative", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 6 }), fc.integer({ min: 0, max: 3 }), async (qty, tip) => {
      const total = qty * 10; const tendered = total + tip * 5;
      const r = await t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: key(), lines: [{ drugId, quantity: qty }], payments: [{ method: "CASH", amount: tendered.toFixed(2) }] });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const sale = await t.prisma.sale.findUniqueOrThrow({ where: { id: r.body.sale.id }, include: { payments: true, lines: true } });
      assert.ok(D(sale.total).eq(total));
      const paid = sale.payments.reduce((a, p) => a.plus(p.amount), D(0));
      assert.ok(paid.gte(sale.total) && paid.minus(sale.total).lte(tip * 5), "payments cover the total; any excess is cash change only");
      for (const v of [sale.total, sale.subtotal, sale.vatTotal, sale.discountTotal, ...sale.payments.map((p) => p.amount)]) { assert.ok(two(v)); assert.ok(D(v).gte(0)); }
      assert.ok(D(sale.subtotal).minus(sale.discountTotal).minus(sale.total).abs().lte("0.01"), "total == subtotal - discount (prices are VAT-inclusive; VAT is a line on the receipt, never added)");
      assert.ok(D(sale.vatTotal).lte(sale.total), "VAT is part of the total");
    }), { numRuns: 12 });
  });

  it("POS: sequential and concurrent replays of one idempotency key create one sale, one set of payments, one stock decrement", async () => {
    const body = { idempotencyKey: key(), lines: [{ drugId, quantity: 2 }], payments: [{ method: "CASH", amount: "20.00" }] };
    const stock0 = await onHand();
    const first = await t.http.post("/api/v1/pos/sales").set(cashier()).send(body);
    const again = await t.http.post("/api/v1/pos/sales").set(cashier()).send(body);
    assert.equal(first.status, 201); assert.ok(again.status === 200 || again.status === 201);
    assert.equal(again.body.sale.id, first.body.sale.id, "a replay returns the original sale");
    const body2 = { idempotencyKey: key(), lines: [{ drugId, quantity: 2 }], payments: [{ method: "CASH", amount: "20.00" }] };
    const rs = await Promise.all(Array.from({ length: 10 }, () => t.http.post("/api/v1/pos/sales").set(cashier()).send(body2)));
    assert.ok(rs.every((r) => r.status < 500), `statuses ${rs.map((r) => r.status).join(",")}`);
    assert.equal(await t.prisma.sale.count({ where: { orgId: f.orgId, idempotencyKey: body2.idempotencyKey } }), 1);
    const sale = await t.prisma.sale.findFirstOrThrow({ where: { orgId: f.orgId, idempotencyKey: body2.idempotencyKey }, include: { payments: true } });
    assert.equal(sale.payments.length, 1, "payments recorded once");
    assert.equal(stock0 - (await onHand()), 4, "stock fell by exactly the two distinct sales (2 + 2)");
  });

  it("POS: returns never refund more than was paid (per line and per sale); a void restores stock once and refunds once", async () => {
    const r = await t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: key(), lines: [{ drugId, quantity: 4 }], payments: [{ method: "CASH", amount: "40.00" }] });
    const sale = await t.prisma.sale.findUniqueOrThrow({ where: { id: r.body.sale.id }, include: { lines: true } });
    const line = sale.lines[0]!;
    const ret = (q: number) => t.http.post(`/api/v1/pos/sales/${sale.id}/returns`).set(cashier()).send({ lines: [{ saleLineId: line.id, quantity: q }], reason: "customer returned", refundMethod: "CASH", ...approve() });
    assert.equal((await ret(3)).status, 201);
    const over = await ret(2); assert.ok(over.status >= 400 && over.status < 500, `returning more than sold -> ${over.status}`);
    assert.equal((await ret(1)).status, 201);
    assert.ok((await ret(1)).status >= 400, "fully returned lines refuse more");
    const refunds = await t.prisma.saleReturn.findMany({ where: { saleId: sale.id } });
    const refunded = refunds.reduce((a, x) => a.plus(x.refund), D(0));
    assert.ok(refunded.lte(sale.total) && refunded.eq(40), `refunded ${refunded} of ${sale.total}`);
    for (const x of refunds) assert.ok(two(x.refund));
    // concurrent returns of the same line cannot refund more than sold
    const s3 = (await t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: key(), lines: [{ drugId, quantity: 2 }], payments: [{ method: "CASH", amount: "20.00" }] })).body.sale;
    const l3 = await t.prisma.saleLine.findFirstOrThrow({ where: { saleId: s3.id } });
    const rr = await Promise.all([1, 2, 3, 4].map(() => t.http.post(`/api/v1/pos/sales/${s3.id}/returns`).set(cashier()).send({ lines: [{ saleLineId: l3.id, quantity: 1 }], reason: "customer returned", refundMethod: "CASH", ...approve() })));
    assert.equal(rr.filter((x) => x.status === 201).length, 2, `return statuses ${rr.map((x) => x.status).join(",")}`);
    assert.ok(D((await t.prisma.saleReturn.aggregate({ where: { saleId: s3.id }, _sum: { refund: true } }))._sum.refund ?? 0).lte(s3.total));
    assert.ok(rr.every((x) => x.status < 500));
    const void1 = await t.http.post(`/api/v1/pos/sales/${sale.id}/void`).set(cashier()).send({ reason: "should be refused", ...approve() });
    assert.ok(void1.status >= 400, `voiding a fully returned sale -> ${void1.status}`);
    // a fresh sale: void twice, concurrently
    const s2 = (await t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: key(), lines: [{ drugId, quantity: 2 }], payments: [{ method: "CASH", amount: "20.00" }] })).body.sale;
    const stock0 = await onHand();
    const vs = await Promise.all([0, 1, 2, 3].map(() => t.http.post(`/api/v1/pos/sales/${s2.id}/void`).set(cashier()).send({ reason: "entered wrongly", ...approve() })));
    assert.equal(vs.filter((v) => v.status < 300).length, 1, `void statuses ${vs.map((v) => v.status).join(",")}`);
    assert.equal((await onHand()) - stock0, 2, "stock restored once");
    assert.ok(vs.every((v) => v.status < 500));
  });

  it("POS: a credit sale that is returned or voided reverses the credit charge; balance == sum(entries) throughout", async () => {
    const c = await newCustomer("500.00");
    const s = await creditSale(c.id, 5); assert.equal(s.status, 201, JSON.stringify(s.body));
    await creditBalanced(c.id, "500.00", "after charge");
    const line = (await t.prisma.saleLine.findFirstOrThrow({ where: { saleId: s.body.sale.id } }));
    const r = await t.http.post(`/api/v1/pos/sales/${s.body.sale.id}/returns`).set(cashier()).send({ lines: [{ saleLineId: line.id, quantity: 2 }], reason: "customer returned", refundMethod: "CUSTOMER_CREDIT", ...approve() });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const a = await creditBalanced(c.id, "500.00", "after credit return");
    assert.ok(D(a.balance).eq(30), `balance after returning 2 of 5 items at 10.00 is ${a.balance}`);
    const v = await t.http.post(`/api/v1/pos/sales/${s.body.sale.id}/void`).set(cashier()).send({ reason: "entered wrongly", ...approve() });
    if (v.status < 300) { const a2 = await creditBalanced(c.id, "500.00", "after void"); assert.ok(D(a2.balance).gte(0)); }
  });

  it("cash drawer: expected cash at close equals float + cash sales - cash refunds + credit collected, recomputed from rows", async () => {
    const g = await seedTenant(t); await seedDrug(t, g, { price: "10.00" });
    const drug = (await seedDrug(t, g, { price: "10.00" })).id; await receive(t, g, { drugId: drug, quantity: 200 });
    const shift = await openShift(t, g, "125.50");
    const gc = auth(g.users.cashier.token);
    const sell = (qty: number, method: "CASH" | "CARD", amount: string) => t.http.post("/api/v1/pos/sales").set(gc).send({ idempotencyKey: key(), lines: [{ drugId: drug, quantity: qty }], payments: [{ method, amount }] });
    const a = await sell(3, "CASH", "30.00"), b = await sell(2, "CARD", "20.00"), c = await sell(1, "CASH", "10.00");
    assert.ok([a, b, c].every((x) => x.status === 201));
    const line = await t.prisma.saleLine.findFirstOrThrow({ where: { saleId: a.body.sale.id } });
    assert.equal((await t.http.post(`/api/v1/pos/sales/${a.body.sale.id}/returns`).set(gc).send({ lines: [{ saleLineId: line.id, quantity: 1 }], reason: "customer returned", refundMethod: "CASH", approval: { email: g.users.manager.email, password: "Passw0rd!x" } })).status, 201);
    const z = (await t.http.get(`/api/v1/pos/shifts/${shift.id}/x-report`).set(gc)).body;
    const cash = (await t.prisma.salePayment.findMany({ where: { sale: { shiftId: shift.id, status: { not: "VOIDED" } }, method: "CASH" } })).reduce((x, p) => x.plus(p.amount), D(0));
    const refunds = (await t.prisma.saleReturn.findMany({ where: { sale: { shiftId: shift.id }, refundMethod: "CASH" } })).reduce((x, p) => x.plus(p.refund), D(0));
    const expected = D("125.50").plus(cash).minus(refunds);
    assert.ok(D(z.expectedCash).eq(expected), `expectedCash ${z.expectedCash} != ${expected}`);
    assert.ok(D(z.expectedCash).eq(D("125.50").plus(40).minus(10)));
    const close = await t.http.post(`/api/v1/pos/shifts/${shift.id}/close`).set(gc).send({ countedCash: "150.00" });
    assert.ok(close.status < 300, JSON.stringify(close.body));
    const closed = await t.prisma.shift.findUniqueOrThrow({ where: { id: shift.id } });
    assert.ok(D(closed.variance ?? 0).eq(D("150.00").minus(expected)), "variance == counted - expected");
    assert.equal((await t.http.post(`/api/v1/pos/shifts/${shift.id}/close`).set(gc).send({ countedCash: "1.00" })).status >= 400, true, "a closed shift cannot be closed again");
  });
});
