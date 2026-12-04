// Phase 0 Gate D, Pharmacy ledger part (3 Dec 2026): financial invariants over every Pharmacy money store, checked after EVERY step of seeded mixed runs
// (3 seeds x 30 operations: cash, card, split and credit sales, returns, voids, customer credit payments, supplier invoices and payments, replays), plus a
// positive control (a corrupted projection is detected). Recomputed from rows, never from the projections they check. Mock PSP only; no real money.
//  D1 exact money: every stored amount has at most 2 decimal places.
//  D2 double entry: each projection equals its append-only entries (customer credit balance, supplier balance, lot quantities) and stays within its limits.
//  D3 payments cover: every non-voided sale is covered exactly by its payments (cash change only).
//  D4 refund and reversal symmetry: refunds never exceed what was paid; returned units equal restocked units; a void reverses its credit charge exactly and restores
//     stock once; per sale the net credit posted equals credit paid minus credit refunded (0 for a void).
//  D5 stock conservation: on hand = received - sold (non-voided) + returned (non-voided).
//  D6 idempotent posting: replaying any keyed operation (sale, return, customer payment, supplier payment) posts nothing.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { ledger as lg } from "@kiorex/engines/testkit";
import { Prisma } from "../src/generated/prisma/client";
import { auth, bootApp, isoDate, key, openShift, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

const D = (v: string | number | Prisma.Decimal) => new Prisma.Decimal(v);
const mulberry32 = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

async function checkOrg(t: TestApp, orgId: string, label: string) {
  const p = t.prisma;
  const [sales, accounts, credit, suppliers, supplierEntries, lots, moves] = await Promise.all([
    p.sale.findMany({ where: { orgId }, include: { lines: true, payments: true, returns: true } }),
    p.customerAccount.findMany({ where: { orgId } }), p.customerCreditEntry.findMany({ where: { orgId } }),
    p.supplier.findMany({ where: { orgId } }), p.supplierLedgerEntry.findMany({ where: { orgId } }),
    p.stockLot.findMany({ where: { orgId } }), p.stockMovement.findMany({ where: { orgId } }),
  ]);
  // D1
  lg.assertExactMoney(`${label} D1`, [...sales.flatMap((s) => [s.total, ...s.payments.map((x) => x.amount), ...s.returns.map((r) => r.refund)]), ...credit.map((c) => c.amount), ...supplierEntries.map((e) => e.amount), ...accounts.map((a) => a.balance), ...suppliers.map((s) => s.balance)]);
  // D2
  for (const a of accounts) { lg.assertBalanceMatchesEntries(`${label} D2 credit ${a.id}`, a.balance, credit.filter((c) => c.accountId === a.id)); lg.assertWithin(`${label} D2 limit ${a.id}`, a.balance, "0", a.creditLimit); }
  for (const s of suppliers) lg.assertBalanceMatchesEntries(`${label} D2 supplier ${s.id}`, s.balance, supplierEntries.filter((e) => e.supplierId === s.id), (type) => (type === "INVOICE" ? "positive" : "negative"));
  for (const l of lots) {
    const mv = moves.filter((m) => m.lotId === l.id);
    assert.equal(l.qtyOnHand, mv.filter((m) => m.type !== "RESERVE" && m.type !== "RELEASE_RESERVATION").reduce((a, m) => a + m.qtyDelta, 0), `${label} D2 lot onHand ${l.id}`);
    assert.ok(l.qtyReserved >= 0 && l.qtyOnHand >= 0, `${label} D2 lot non-negative ${l.id}`);
  }
  // D3 + D4
  for (const s of sales) {
    if (s.status !== "VOIDED") lg.assertPaymentsCover(`${label} D3 sale ${s.receiptNo}`, s.total, s.payments);
    const refunded = s.returns.reduce((a, r) => a.plus(r.refund), D(0));
    assert.ok(refunded.lte(s.total), `${label} D4 refunds ${refunded} > total ${s.total} on ${s.receiptNo}`);
    const returnedQty = s.returns.reduce((a, r) => a + r.quantity, 0);
    const restocked = moves.filter((m) => m.refId === s.id && m.type === "RETURN_FROM_CUSTOMER" && m.refType === "SaleReturn").reduce((a, m) => a + m.qtyDelta, 0);
    assert.equal(restocked, returnedQty, `${label} D4 returned units == restocked units on ${s.receiptNo}`);
    const voidRestock = moves.filter((m) => m.refId === s.id && m.refType === "SaleVoid").reduce((a, m) => a + m.qtyDelta, 0);
    assert.equal(voidRestock, s.status === "VOIDED" ? s.lines.reduce((a, l) => a + l.quantity, 0) : 0, `${label} D4 void restores stock exactly once on ${s.receiptNo}`);
    const creditPaid = s.payments.filter((x) => x.method === "CUSTOMER_CREDIT").reduce((a, x) => a.plus(x.amount), D(0));
    const creditRefunded = s.returns.filter((r) => r.refundMethod === "CUSTOMER_CREDIT").reduce((a, r) => a.plus(r.refund), D(0));
    const net = credit.filter((c) => c.saleId === s.id).reduce((a, c) => a.plus(c.amount), D(0));
    const want = s.status === "VOIDED" ? D(0) : creditPaid.minus(creditRefunded);
    assert.ok(net.eq(want), `${label} D4 credit symmetry on ${s.receiptNo}: posted ${net}, expected ${want}`);
  }
  // D5
  const received = moves.filter((m) => m.type === "RECEIPT").reduce((a, m) => a + m.qtyDelta, 0);
  const live = sales.filter((s) => s.status !== "VOIDED");
  const sold = live.reduce((a, s) => a + s.lines.reduce((b, l) => b + l.quantity, 0), 0);
  const back = live.reduce((a, s) => a + s.returns.reduce((b, r) => b + r.quantity, 0), 0);
  assert.equal(lots.reduce((a, l) => a + l.qtyOnHand, 0), received - sold + back, `${label} D5 stock conservation`);
}

/** Rows that a replay must never add (D6). */
const footprint = async (t: TestApp, orgId: string) => Promise.all([t.prisma.sale.count({ where: { orgId } }), t.prisma.salePayment.count({ where: { sale: { orgId } } }), t.prisma.saleReturn.count({ where: { sale: { orgId } } }), t.prisma.customerCreditEntry.count({ where: { orgId } }), t.prisma.supplierLedgerEntry.count({ where: { orgId } }), t.prisma.stockMovement.count({ where: { orgId } })]);

describe("Gate D: Pharmacy financial invariants (seeded mixed runs)", () => {
  let t: TestApp;
  before(async () => { t = await bootApp(); });
  after(async () => { await t.close(); });

  for (const seed of [11, 2026, 90210]) {
    it(`seed ${seed}: 30 mixed operations keep D1 to D6 after every step`, async () => {
      const f: Fixture = await seedTenant(t); await openShift(t, f, "200.00");
      const rnd = mulberry32(seed); const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)]!; const n = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
      const cashier = auth(f.users.cashier.token), owner = auth(f.users.owner.token);
      const approval = { approval: { email: f.users.manager.email, password: "Passw0rd!x" } };
      const drug = (await seedDrug(t, f, { price: "10.00" })).id;
      const supplier = (await t.http.post("/api/v1/suppliers").set(owner).send({ name: `GD-${seed}`, phone: "01000000009" })).body.id as string;
      const r0 = await t.http.post("/api/v1/inventory/receipts").set(owner).send({ branchId: f.branchId, supplierId: supplier, invoiceTotal: "1600.00", lines: [{ drugId: drug, lotNumber: `GD-${seed}`, expiryDate: isoDate(400), quantity: 400, unitCost: "4.00" }] });
      assert.equal(r0.status, 201, JSON.stringify(r0.body));
      const acct = (await t.http.post("/api/v1/pos/customers").set(cashier).send({ displayName: `GD-${seed}`, creditLimit: "300.00" })).body.id as string;
      const replays: Array<{ name: string; run: () => Promise<{ status: number }> }> = [];
      const sale = (qty: number, payments: Array<{ method: string; amount: string }>, credit = false) => { const k = key(); const run = () => t.http.post("/api/v1/pos/sales").set(cashier).send({ idempotencyKey: k, lines: [{ drugId: drug, quantity: qty }], payments, ...(credit ? { customerAccountId: acct } : {}) }); replays.push({ name: "sale", run }); return run(); };
      const ops: Record<string, () => Promise<{ status: number; body?: { code?: string } }>> = {
        cash: () => { const q = n(1, 4); return sale(q, [{ method: "CASH", amount: `${q * 10 + n(0, 3) * 5}.00` }]); },
        card: () => { const q = n(1, 4); return sale(q, [{ method: "CARD", amount: `${q * 10}.00` }]); },
        split: () => { const q = n(2, 5); return sale(q, [{ method: "CASH", amount: "10.00" }, { method: "CARD", amount: `${q * 10 - 10}.00` }]); },
        credit: () => { const q = n(1, 3); return sale(q, [{ method: "CUSTOMER_CREDIT", amount: `${q * 10}.00` }], true); },
        ret: async () => {
          const s = await t.prisma.sale.findMany({ where: { orgId: f.orgId, status: { in: ["COMPLETED", "PARTIALLY_RETURNED"] } }, include: { lines: true, payments: true }, orderBy: { receiptNo: "asc" } }); // ordered: the seeded pick must not depend on heap order
          if (!s.length) return { status: 0 };
          const x = pick(s); const line = x.lines[0]!; const k = key();
          const method = x.payments.find((p) => p.method === "CUSTOMER_CREDIT") ? "CUSTOMER_CREDIT" : x.payments.find((p) => p.method === "CARD") && rnd() < 0.5 ? "CARD" : "CASH";
          const run = () => t.http.post(`/api/v1/pos/sales/${x.id}/returns`).set(cashier).send({ lines: [{ saleLineId: line.id, quantity: n(1, line.quantity) }], reason: "customer returned", refundMethod: method, idempotencyKey: k, ...approval });
          replays.push({ name: "return", run }); return run();
        },
        void: async () => {
          const s = await t.prisma.sale.findMany({ where: { orgId: f.orgId, status: "COMPLETED" }, orderBy: { receiptNo: "asc" } });
          if (!s.length) return { status: 0 };
          const x = pick(s); return t.http.post(`/api/v1/pos/sales/${x.id}/void`).set(cashier).send({ reason: "entered wrongly", ...approval });
        },
        creditPay: async () => {
          const a = await t.prisma.customerAccount.findUniqueOrThrow({ where: { id: acct } });
          if (D(a.balance).lte(0)) return { status: 0 };
          const amount = D(a.balance).div(n(1, 3)).toFixed(2, Prisma.Decimal.ROUND_DOWN); const k = key();
          const run = () => t.http.post(`/api/v1/pos/customers/${acct}/payments`).set(cashier).send({ amount: amount === "0.00" ? "0.01" : amount, branchId: f.branchId, idempotencyKey: k });
          replays.push({ name: "creditPay", run }); return run();
        },
        supInvoice: () => t.http.post("/api/v1/inventory/receipts").set(owner).send({ branchId: f.branchId, supplierId: supplier, invoiceTotal: `${n(1, 9) * 12}.00`, lines: [{ drugId: drug, lotNumber: `GD-${seed}-${n(1, 3)}`, expiryDate: isoDate(400), quantity: n(1, 9) * 3, unitCost: "4.00" }] }),
        supPay: async () => { const k = key(); const run = () => t.http.post(`/api/v1/suppliers/${supplier}/payments`).set(owner).send({ amount: `${n(1, 50)}.00`, idempotencyKey: k }); replays.push({ name: "supPay", run }); return run(); },
        replay: async () => {
          if (!replays.length) return { status: 0 };
          const r = pick(replays); const before_ = await footprint(t, f.orgId); const res = await r.run();
          assert.deepEqual(await footprint(t, f.orgId), before_, `D6 replay of ${r.name} posted something (status ${res.status})`);
          return res;
        },
      };
      const names = Object.keys(ops); const tally: Record<string, number> = {};
      for (let step = 0; step < 30; step++) {
        const op = pick(names);
        const res = await ops[op]!();
        assert.ok(res.status < 500, `seed ${seed} step ${step} ${op}: ${res.status} ${JSON.stringify(res.body)}`);
        if (res.status >= 200 && res.status < 300) tally[op] = (tally[op] ?? 0) + 1;
        await checkOrg(t, f.orgId, `seed ${seed} step ${step} after ${op}`);
      }
      const ok = Object.values(tally).reduce((a, x) => a + x, 0);
      console.log(`gate-d seed ${seed}: ${ok}/30 operations posted`, JSON.stringify(tally));
      assert.ok(ok >= 15, `too few operations posted (${ok}/30): the run would prove little`);
    });
  }

  it("D6: a customer credit payment retried with its idempotency key (sequential and 5 in parallel) posts once", async () => {
    const f = await seedTenant(t); await openShift(t, f, "50.00");
    const cashier = auth(f.users.cashier.token);
    const drug = (await seedDrug(t, f, { price: "10.00" })).id;
    await t.http.post("/api/v1/inventory/receipts").set(auth(f.users.owner.token)).send({ branchId: f.branchId, lines: [{ drugId: drug, lotNumber: "GD-P", expiryDate: isoDate(400), quantity: 50, unitCost: "4.00" }] });
    const acct = (await t.http.post("/api/v1/pos/customers").set(cashier).send({ displayName: "GD pay", creditLimit: "300.00" })).body.id as string;
    assert.equal((await t.http.post("/api/v1/pos/sales").set(cashier).send({ idempotencyKey: key(), customerAccountId: acct, lines: [{ drugId: drug, quantity: 10 }], payments: [{ method: "CUSTOMER_CREDIT", amount: "100.00" }] })).status, 201);
    const k = key();
    const pay = () => t.http.post(`/api/v1/pos/customers/${acct}/payments`).set(cashier).send({ amount: "20.00", branchId: f.branchId, idempotencyKey: k });
    assert.ok((await pay()).status < 300);
    const par = await Promise.all(Array.from({ length: 5 }, pay));
    assert.ok(par.every((r) => r.status < 300), par.map((r) => `${r.status}:${r.body?.code ?? ""}`).join(" "));
    assert.equal(await t.prisma.customerCreditEntry.count({ where: { accountId: acct, kind: "PAYMENT" } }), 1);
    assert.ok(D((await t.prisma.customerAccount.findUniqueOrThrow({ where: { id: acct } })).balance).eq(80));
    await checkOrg(t, f.orgId, "credit payment replay");
  });

  it("D2/D4: a return refunded to customer credit never takes the balance below zero, also when two returns race (red before the fix: balance -10)", async () => {
    const f = await seedTenant(t); await openShift(t, f, "50.00");
    const cashier = auth(f.users.cashier.token); const owner = auth(f.users.owner.token);
    const drug = (await seedDrug(t, f, { price: "10.00" })).id;
    await t.http.post("/api/v1/inventory/receipts").set(owner).send({ branchId: f.branchId, lines: [{ drugId: drug, lotNumber: "GD-R", expiryDate: isoDate(400), quantity: 50, unitCost: "4.00" }] });
    const acct = (await t.http.post("/api/v1/pos/customers").set(cashier).send({ displayName: "GD refund", creditLimit: "300.00" })).body.id as string;
    const creditSale = async () => (await t.http.post("/api/v1/pos/sales").set(cashier).send({ idempotencyKey: key(), customerAccountId: acct, lines: [{ drugId: drug, quantity: 2 }], payments: [{ method: "CUSTOMER_CREDIT", amount: "20.00" }] })).body.sale as { id: string; lines: Array<{ id: string }> };
    const a = await creditSale(), b = await creditSale();
    // the customer pays 30 of the 40 owed: 10 left on the account
    assert.ok((await t.http.post(`/api/v1/pos/customers/${acct}/payments`).set(cashier).send({ amount: "30.00", branchId: f.branchId, idempotencyKey: key() })).status < 300);
    const ret = (s: { id: string; lines: Array<{ id: string }> }) => t.http.post(`/api/v1/pos/sales/${s.id}/returns`).set(owner).send({ lines: [{ saleLineId: s.lines[0]!.id, quantity: 2 }], reason: "returned", refundMethod: "CUSTOMER_CREDIT", idempotencyKey: key() });
    const [ra, rb] = await Promise.all([ret(a), ret(b)]);
    const bal = D((await t.prisma.customerAccount.findUniqueOrThrow({ where: { id: acct } })).balance);
    assert.ok(bal.gte(0), `balance went to ${bal}`);
    // 20 to credit exceeds the 10 still owed: refused with the amount the account can take; the rest is refunded another way
    for (const r of [ra, rb]) assert.deepEqual([r.status, r.body.code], [409, "CREDIT_REFUND_EXCEEDS_BALANCE"], JSON.stringify(r.body));
    assert.equal(ra.body.details.balance, "10.00");
    await checkOrg(t, f.orgId, "credit refund above balance");
    // a refund the account can absorb (one unit = 10) still goes to credit
    const one = await t.http.post(`/api/v1/pos/sales/${a.id}/returns`).set(owner).send({ lines: [{ saleLineId: a.lines[0]!.id, quantity: 1 }], reason: "returned", refundMethod: "CUSTOMER_CREDIT", idempotencyKey: key() });
    assert.equal(one.status, 201, JSON.stringify(one.body));
    assert.ok(D((await t.prisma.customerAccount.findUniqueOrThrow({ where: { id: acct } })).balance).eq(0));
    await checkOrg(t, f.orgId, "credit refund within balance");
  });

  it("positive control: the checker detects a projection that drifted from its entries", async () => {
    const f = await seedTenant(t);
    const acct = (await t.http.post("/api/v1/pos/customers").set(auth(f.users.cashier.token)).send({ displayName: "GD ctl", creditLimit: "300.00" })).body.id as string;
    await checkOrg(t, f.orgId, "clean");
    await t.prisma.customerAccount.update({ where: { id: acct }, data: { balance: "12.34" } });
    await assert.rejects(checkOrg(t, f.orgId, "corrupted"), /D2|balance/i);
    await t.prisma.customerAccount.update({ where: { id: acct }, data: { balance: "0" } });
  });
});
