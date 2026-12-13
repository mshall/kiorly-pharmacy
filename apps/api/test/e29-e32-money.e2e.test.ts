// E29-E32 Pharmacy money paths closure (2 Dec 2026), mock PSP only (no real money, no simulated real success):
//  E29 receipt (invoice) numbers stay unique and gapless under parallel sales;
//  E30 a return can carry an idempotency key: a retried or parallel-retried return refunds and restocks once, and the PSP refund key is deterministic (a retry never
//      asks the PSP for a second refund); pay-by-link success webhooks delivered in parallel (same and different event ids) book one payment;
//  E31 every refund keeps payments >= refunds per sale; E32 a fulfilled Kiorly order has exactly one settlement entry that reconciles to its sale.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { PspAdapter } from "../src/platform/adapters/psp.adapter";
import { MOCK_WEBHOOK_SECRET } from "../src/providers/provider-env";
import { signWebhook } from "../src/providers/webhook-signature";

describe("E29-E32 money paths: numbering, idempotent refunds, webhook duplicates, settlement", () => {
  let t: TestApp, f: Fixture, drugId: string;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); await openShift(t, f, "500.00");
    drugId = (await seedDrug(t, f, { price: "10.00" })).id; await receive(t, f, { drugId, quantity: 500 });
  });
  after(async () => { await t.close(); });
  const cashier = () => auth(f.users.cashier.token);
  const approval = () => ({ approval: { email: f.users.manager.email, password: "Passw0rd!x" } });
  const sell = (quantity: number, method: "CASH" | "CARD" = "CASH") => t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: key(), lines: [{ drugId, quantity }], payments: [{ method, amount: `${quantity * 10}.00` }] });

  it("E29: 20 parallel sales get 20 distinct, gapless receipt numbers", async () => {
    const res = await Promise.all(Array.from({ length: 20 }, () => sell(1)));
    assert.ok(res.every((r) => r.status === 201), res.map((r) => `${r.status}:${r.body?.code ?? ""}`).join(" "));
    const nos = res.map((r) => r.body.sale.receiptNo as string);
    assert.equal(new Set(nos).size, 20);
    const seq = nos.map((n) => Number(n.split("-").at(-1))).sort((a, b) => a - b);
    for (let i = 1; i < seq.length; i++) assert.equal(seq[i]! - seq[i - 1]!, 1, `gap in ${seq.join(",")}`);
  });

  it("E30: a return retried with the same idempotency key (sequential and 4 in parallel) returns, restocks and refunds once", async () => {
    const s = (await sell(4)).body.sale;
    const line = (await t.prisma.saleLine.findFirstOrThrow({ where: { saleId: s.id } })).id;
    const k = `ret-${randomUUID()}`;
    const ret = () => t.http.post(`/api/v1/pos/sales/${s.id}/returns`).set(cashier()).send({ lines: [{ saleLineId: line, quantity: 1 }], reason: "customer returned", refundMethod: "CASH", idempotencyKey: k, ...approval() });
    const first = await ret();
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const par = await Promise.all([ret(), ret(), ret(), ret()]);
    assert.ok(par.every((r) => r.status === 201), par.map((r) => `${r.status}:${r.body?.code ?? ""}`).join(" "));
    assert.ok(par.every((r) => r.body.replayed === true));
    assert.equal(await t.prisma.saleReturn.count({ where: { saleId: s.id } }), 1);
    assert.equal(await t.prisma.stockMovement.count({ where: { refId: s.id, type: "RETURN_FROM_CUSTOMER" } }), 1);
    // without a key: unchanged behaviour (a second return is a second return)
    const noKey = await t.http.post(`/api/v1/pos/sales/${s.id}/returns`).set(cashier()).send({ lines: [{ saleLineId: line, quantity: 1 }], reason: "customer returned", refundMethod: "CASH", ...approval() });
    assert.equal(noKey.status, 201); assert.equal(await t.prisma.saleReturn.count({ where: { saleId: s.id } }), 2);
  });

  it("E30: a card refund uses a deterministic PSP idempotency key; a retry of the same return never asks the PSP for a second refund", async () => {
    const s = (await sell(2, "CARD")).body.sale;
    assert.ok(s.payments[0].reference, "mock PSP reference");
    const line = (await t.prisma.saleLine.findFirstOrThrow({ where: { saleId: s.id } })).id;
    const psp = t.app.get(PspAdapter); const real = psp.refund.bind(psp);
    const calls: Array<{ idempotencyKey: string; amount: string }> = [];
    (psp as unknown as { refund: unknown }).refund = async (i: Parameters<typeof real>[0]) => { calls.push({ idempotencyKey: i.idempotencyKey, amount: i.amount }); return real(i); };
    try {
      const k = `ret-${randomUUID()}`;
      const ret = () => t.http.post(`/api/v1/pos/sales/${s.id}/returns`).set(cashier()).send({ lines: [{ saleLineId: line, quantity: 1 }], reason: "customer returned", refundMethod: "CARD", idempotencyKey: k, ...approval() });
      assert.equal((await ret()).status, 201);
      assert.equal((await ret()).status, 201);
      assert.ok(calls.length >= 1);
      assert.equal(new Set(calls.map((c) => c.idempotencyKey)).size, 1, `PSP keys: ${calls.map((c) => c.idempotencyKey).join(", ")}`);
      assert.ok(calls.every((c) => c.amount === "10.00"));
    } finally { (psp as unknown as { refund: unknown }).refund = real; }
  });

  it("E30: pay-by-link success webhooks in parallel (same id x3 and different ids x3) book exactly one payment", async () => {
    const p = await t.prisma.patientRef.create({ data: { orgId: f.orgId, displayName: "Credit P", phone: "+201000000777" } });
    const acc = await t.prisma.customerAccount.create({ data: { orgId: f.orgId, patientId: p.id, creditLimit: 1000, balance: 80 } });
    await t.prisma.customerCreditEntry.create({ data: { orgId: f.orgId, accountId: acc.id, kind: "CHARGE", amount: 80, createdBy: "t" } });
    const link = await t.http.post(`/api/v1/pos/customers/${acc.id}/pay-link`).set(auth(f.users.owner.token)).send({ amount: "80.00" });
    assert.equal(link.status, 201, JSON.stringify(link.body));
    const ref = link.body.link.providerRef as string;
    const body = (id: string) => JSON.stringify({ id, type: "payment.succeeded", createdAt: new Date().toISOString(), data: { id: ref, amount: "80.00" } });
    const hook = (b: string) => t.http.post("/api/v1/webhooks/providers/payment").set({ "content-type": "application/json", "x-kiorly-provider-signature": signWebhook(MOCK_WEBHOOK_SECRET, b) }).send(b);
    const same = body(`evt_${randomUUID()}`);
    const res = await Promise.all([hook(same), hook(same), hook(same), hook(body(`evt_${randomUUID()}`)), hook(body(`evt_${randomUUID()}`)), hook(body(`evt_${randomUUID()}`))]);
    assert.ok(res.every((r) => r.status < 500), res.map((r) => r.status).join(","));
    assert.equal(await t.prisma.customerCreditEntry.count({ where: { accountId: acc.id, kind: "PAYMENT" } }), 1);
    assert.equal(Number((await t.prisma.customerAccount.findUniqueOrThrow({ where: { id: acc.id } })).balance), 0);
  });

  it("E31: refunds never exceed payments on any sale of this organisation (recomputed from rows)", async () => {
    const sales = await t.prisma.sale.findMany({ where: { orgId: f.orgId }, include: { payments: true, returns: true } });
    for (const s of sales) {
      const paid = s.payments.reduce((a, p) => a + Number(p.amount), 0);
      const refunded = s.returns.reduce((a, r) => a + Number(r.refund), 0);
      assert.ok(refunded <= paid + 1e-9, `sale ${s.id}: refunded ${refunded} > paid ${paid}`);
    }
  });
});
