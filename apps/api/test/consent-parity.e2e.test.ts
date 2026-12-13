import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { consent as engine } from "@kiorly/engines";
import { bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";
import { ConsentService } from "../src/platform/adapters/consent.service";

/** E19 parity: the pharmacy's persisted consent (ConsentRecord, expiry, revoke) and the @kiorly/engines ConsentLedger agree on "is this purpose allowed now" for the same history. */
describe("E19 consent: Pharmacy ConsentService == engine ConsentLedger decisions", () => {
  let t: TestApp, f: Fixture, svc: ConsentService;
  before(async () => { t = await bootApp(); f = await seedTenant(t); svc = t.app.get(ConsentService); });
  after(async () => { await t.close(); });

  /** replay the stored records of one subject into an engine ledger, then ask both */
  async function both(subjectRef: string, purpose: "MARKETING" | "DATA_SHARING", now = new Date()) {
    const rows = await t.prisma.consentRecord.findMany({ where: { orgId: f.orgId, subjectRef, purpose }, orderBy: { createdAt: "asc" } });
    const ledger = new engine.ConsentLedger();
    for (const r of rows) {
      ledger.grant({ id: r.id, tenantId: f.orgId, patientId: subjectRef, granteeId: f.orgId, purpose, scopes: [purpose], grantedAt: r.grantedAt.getTime(), expiresAt: r.expiresAt?.getTime() });
      if (r.status === "REVOKED") ledger.revoke(r.id, (r.revokedAt ?? now).getTime(), "x");
    }
    const e = ledger.check({ tenantId: f.orgId, patientId: subjectRef, granteeId: f.orgId, purpose, scope: purpose, now: now.getTime() });
    const mine = await svc.status(f.orgId, subjectRef, purpose);
    return { engine: e.allowed, pharmacy: mine.valid };
  }

  it("no consent, active, expired, revoked, re-granted: both always agree", async () => {
    const s = `subj-${Date.now()}`;
    assert.deepEqual(await both(s, "MARKETING"), { engine: false, pharmacy: false });
    const g = await svc.grant(f.orgId, { subjectRef: s, purpose: "MARKETING", source: "API" });
    assert.deepEqual(await both(s, "MARKETING"), { engine: true, pharmacy: true });
    await svc.revoke(f.orgId, g.id, "withdrawn");
    assert.deepEqual(await both(s, "MARKETING"), { engine: false, pharmacy: false });
    await svc.grant(f.orgId, { subjectRef: s, purpose: "MARKETING", source: "API" });
    assert.deepEqual(await both(s, "MARKETING"), { engine: true, pharmacy: true });
    const s2 = `subj2-${Date.now()}`;
    await svc.grant(f.orgId, { subjectRef: s2, purpose: "DATA_SHARING", source: "API", expiresAt: new Date(Date.now() + 1500) });
    assert.deepEqual(await both(s2, "DATA_SHARING"), { engine: true, pharmacy: true });
    await new Promise((r) => setTimeout(r, 1700));
    assert.deepEqual(await both(s2, "DATA_SHARING"), { engine: false, pharmacy: false });
  });
  it("purposes and tenants never mix: consent for one purpose or another organisation does not allow", async () => {
    const s = `subj3-${Date.now()}`; const other = await seedTenant(t);
    await svc.grant(f.orgId, { subjectRef: s, purpose: "MARKETING", source: "API" });
    assert.equal((await svc.status(f.orgId, s, "DATA_SHARING")).valid, false);
    assert.equal((await svc.status(other.orgId, s, "MARKETING")).valid, false);
  });
});
