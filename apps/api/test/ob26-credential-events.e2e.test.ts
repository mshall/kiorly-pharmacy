import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, isoDate, seedTenant, type Fixture, type TestApp } from "./helpers";
import { lockedFlagOn } from "./wc-helpers";
import { OUTBOX_ORDER } from "./outbox-order";

/**
 * OB-26: ProviderCredentialStatusChanged (contracts 1.76.0) from the pharmacist credential register, through the outbox (contract-validated at
 * enqueue), only while the launch-locked pharmacy.credential_events is ON. Ids and states only: no name, licence number or issuer.
 */
describe("OB-26 credential events: ProviderCredentialStatusChanged behind pharmacy.credential_events (launch-locked, OFF)", () => {
  let t: TestApp, f: Fixture;
  const own = () => auth(f.users.owner.token);
  before(async () => { t = await bootApp(); f = await seedTenant(t); });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  const events = (aggregateId: string) => t.prisma.outboxEvent.findMany({ where: { orgId: f.orgId, type: "ProviderCredentialStatusChanged", aggregateId }, orderBy: OUTBOX_ORDER });
  const record = async (staffId: string, number: string, expiresIn: number) => (await t.http.post("/api/v1/credentials").set(own()).send({ staffId, kind: "PROFESSIONAL_LICENCE", issuer: "Egyptian Pharmacists Syndicate", number, expiresOn: isoDate(expiresIn) })).body.id as string;
  const data = (e: { payload: unknown }) => ((e.payload as { data?: Record<string, unknown> }).data ?? e.payload) as Record<string, unknown>;

  it("OFF (default, no snapshot): verifying and revoking record as today and send nothing", async () => {
    t.flags.setSnapshot(null);
    const id = await record(f.users.pharmacist.id, "PH-OFF-1", 200);
    assert.equal((await t.http.post(`/api/v1/credentials/${id}/verify`).set(own())).body.status, "VERIFIED");
    assert.ok((await t.http.post(`/api/v1/credentials/${id}/status`).set(own()).send({ status: "REVOKED", reason: "struck off" })).status < 300);
    assert.equal((await events(id)).length, 0);
  });

  it("ON: VERIFIED and REVOKED are sent once each, with ids and states only (no name, licence number or issuer)", async () => {
    lockedFlagOn(t, "pharmacy.credential_events");
    try {
      const id = await record(f.users.pharmacist.id, "PH-SECRET-77", 200);
      await t.http.post(`/api/v1/credentials/${id}/verify`).set(own());
      await t.http.post(`/api/v1/credentials/${id}/status`).set(own()).send({ status: "REVOKED", reason: "struck off" });
      const ev = await events(id);
      assert.deepEqual(ev.map((e) => data(e).status), ["VERIFIED", "REVOKED"]);
      const d = data(ev[0]!);
      assert.equal(d.evidenceId, id); assert.equal(d.subjectType, "PROFESSIONAL"); assert.equal(d.subjectRef, f.users.pharmacist.id); assert.equal(d.product, "PHARMACY");
      assert.equal(d.credentialKind, "PROFESSIONAL_LICENCE"); assert.equal(d.verificationSource, "HUMAN"); assert.equal(d.validUntil, isoDate(200));
      const text = JSON.stringify(ev.map((e) => e.payload));
      for (const secret of ["PH-SECRET-77", "Syndicate", "struck off", "pharm"]) assert.ok(!text.includes(secret), `no ${secret} in the event`);
    } finally { t.flags.setSnapshot(null); }
  });

  it("ON: a suspension is recorded but not sent (contracts has no SUSPENDED state; never reported as REVOKED)", async () => {
    lockedFlagOn(t, "pharmacy.credential_events");
    try {
      const id = await record(f.users.manager.id, "MG-1", 200);
      await t.http.post(`/api/v1/credentials/${id}/verify`).set(own());
      await t.http.post(`/api/v1/credentials/${id}/status`).set(own()).send({ status: "SUSPENDED", reason: "under review" });
      assert.deepEqual((await events(id)).map((e) => data(e).status), ["VERIFIED"]);
    } finally { t.flags.setSnapshot(null); }
  });

  it("ON: the expiry scan sends EXPIRING once per expiry date and EXPIRED once, for verified credentials only", async () => {
    lockedFlagOn(t, "pharmacy.credential_events");
    try {
      const soon = await record(f.users.owner.id, "OW-SOON", 25);
      await t.prisma.staffCredential.update({ where: { id: soon }, data: { status: "VERIFIED", verifiedBy: f.users.manager.id, verifiedAt: new Date() } });
      const gone = await record(f.users.cashier.id, "CA-GONE", 30);
      await t.prisma.staffCredential.update({ where: { id: gone }, data: { status: "VERIFIED", verifiedBy: f.users.manager.id, verifiedAt: new Date(), expiresOn: new Date(`${isoDate(-2)}T00:00:00Z`) } });
      const unverified = await record(f.users.chainOps.id, "CO-UNV", 20);
      await t.http.post("/api/v1/credentials/scan").set(own());
      await t.http.post("/api/v1/credentials/scan").set(own());
      assert.deepEqual((await events(soon)).map((e) => data(e).status), ["EXPIRING"]);
      assert.deepEqual((await events(gone)).map((e) => data(e).status), ["EXPIRED"]);
      assert.equal((await events(unverified)).length, 0);
    } finally { t.flags.setSnapshot(null); }
  });
});
