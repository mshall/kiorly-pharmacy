import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";
import { SubscriptionService } from "../src/subscription/subscription.service";

/**
 * Behaviour gained with @kiorly/commerce-kernel 0.1.0 (each red on the Pharmacy's local copy):
 *  - a charge that throws withdraws the fresh invoice, so a later pass renews (the local copy left it ISSUED and every later pass skipped it);
 *  - a monthly period that starts on the 31st ends at the month's end, not three days into the next month;
 *  - a late Kiorly Pay callback after a downgrade never puts a Lite pharmacy past due, and a late payment is not a renewal: it goes to staff review.
 */
describe("subscription on the commerce kernel: charge-error retry, month-end clamp, late callbacks", () => {
  let t: TestApp, svc: SubscriptionService;
  const saved: Record<string, string | undefined> = {};
  before(async () => {
    t = await bootApp(); svc = t.app.get(SubscriptionService);
    saved.BILLING_MODE = process.env.BILLING_MODE;
    await t.prisma.planPrice.deleteMany({ where: { edition: "PRO", marketCode: "EG", interval: "MONTHLY" } });
    await t.prisma.planPrice.create({ data: { edition: "PRO", marketCode: "EG", interval: "MONTHLY", currency: "EGP", amount: "100.00", validFrom: new Date("2020-01-01T00:00:00Z") } });
  });
  after(async () => { if (saved.BILLING_MODE === undefined) delete process.env.BILLING_MODE; else process.env.BILLING_MODE = saved.BILLING_MODE; await t.close(); });
  const sub = (f: Fixture) => t.prisma.orgSubscription.findUniqueOrThrow({ where: { orgId: f.orgId } });
  const paid = async (f: Fixture) => {
    await svc.ensure(f.orgId);
    await t.prisma.orgSubscription.update({ where: { orgId: f.orgId }, data: { paymentTokenRef: "tok_visa_ok", paymentLast4: "4242" } });
  };

  it("a charge that throws leaves no stuck invoice: the next pass renews and charges once", async () => {
    const f = await seedTenant(t, { edition: "PRO" }); await paid(f);
    const end = new Date(Date.now() - 86_400_000);
    await t.prisma.orgSubscription.update({ where: { orgId: f.orgId }, data: { currentPeriodStart: new Date(end.getTime() - 30 * 86_400_000), currentPeriodEnd: end } });
    process.env.BILLING_MODE = "real"; // pharmacy.kiorly_pay is OFF for this organisation: the Kiorly Pay charge refuses with KIORLY_PAY_DISABLED
    try { await svc.runDaily(new Date(), { orgIds: [f.orgId] } as never); } catch { /* the pass reports the error */ }
    assert.equal(await t.prisma.subscriptionInvoice.count({ where: { orgId: f.orgId, status: "ISSUED" } }), 0, "the invoice of the failed charge attempt is withdrawn");
    process.env.BILLING_MODE = "mock";
    await svc.runDaily(new Date(), { orgIds: [f.orgId] } as never);
    const inv = await t.prisma.subscriptionInvoice.findMany({ where: { orgId: f.orgId } });
    assert.deepEqual(inv.map((i) => i.status), ["PAID"]);
    assert.ok((await sub(f)).currentPeriodEnd > end);
  });

  it("a monthly period starting on 31 January ends on 28 February", async () => {
    const f = await seedTenant(t, { edition: "PRO" }); await paid(f);
    await t.prisma.orgSubscription.update({ where: { orgId: f.orgId }, data: { interval: "MONTHLY", currentPeriodStart: new Date("2026-12-31T00:00:00Z"), currentPeriodEnd: new Date("2027-01-31T00:00:00Z") } });
    process.env.BILLING_MODE = "mock";
    await svc.runDaily(new Date("2027-01-31T06:00:00Z"), { orgIds: [f.orgId] } as never);
    const s = await sub(f);
    assert.equal(s.currentPeriodStart.toISOString().slice(0, 10), "2027-01-31");
    assert.equal(s.currentPeriodEnd.toISOString().slice(0, 10), "2027-02-28");
  });

  const downgradedWithPendingInvoice = async () => {
    const f = await seedTenant(t, { edition: "PRO" }); await paid(f);
    const start = new Date(Date.now() - 20 * 86_400_000), end = new Date(Date.now() + 10 * 86_400_000);
    const inv = await t.prisma.subscriptionInvoice.create({ data: { orgId: f.orgId, number: `SUB-T-${f.orgId.slice(-8)}`, periodKey: start.toISOString().slice(0, 10), periodStart: start, periodEnd: end, edition: "PRO", currency: "EGP", subtotal: "100.00", tax: "0.00", total: "100.00", status: "ISSUED", providerRef: "pi_late_1", attempts: 1 } });
    assert.equal(await svc.downgradeToLite(f.orgId, "payment_failed", null), true);
    return { f, inv };
  };

  it("a late FAILED callback after the downgrade keeps the Lite pharmacy active (never past due)", async () => {
    const { f, inv } = await downgradedWithPendingInvoice();
    assert.equal(await svc.applyRenewalOutcome(inv.id, "pi_late_1", "FAILED"), true);
    const s = await sub(f);
    assert.equal(s.status, "ACTIVE");
    assert.equal((await t.prisma.tenant.findUniqueOrThrow({ where: { id: f.orgId } })).edition, "LITE");
  });

  it("a late SUCCEEDED callback after the downgrade is recorded as paid, is not a renewal, and goes to staff review", async () => {
    const { f, inv } = await downgradedWithPendingInvoice();
    const before = await sub(f);
    assert.equal(await svc.applyRenewalOutcome(inv.id, "pi_late_1", "SUCCEEDED"), true);
    assert.equal((await t.prisma.subscriptionInvoice.findUniqueOrThrow({ where: { id: inv.id } })).status, "PAID");
    assert.equal(await t.prisma.subscriptionEvent.count({ where: { orgId: f.orgId, type: "renewed" } }), 0);
    assert.equal(await t.prisma.subscriptionNotice.count({ where: { orgId: f.orgId, kind: "payment_needs_review" } }), 1);
    const s = await sub(f);
    assert.equal(s.currentPeriodEnd.toISOString(), before.currentPeriodEnd.toISOString(), "the period does not roll for a Lite pharmacy");
    assert.equal((await t.prisma.tenant.findUniqueOrThrow({ where: { id: f.orgId } })).edition, "LITE");
  });
});
