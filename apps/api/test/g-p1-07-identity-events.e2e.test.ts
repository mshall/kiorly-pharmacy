// G-P1-07 (ADR-102 adoption by Pharmacy): identity events at the two real decision points, behind pharmacy.identity_events (launch-locked, OFF).
// A pharmacist's merge emits PatientIdentityMerged; a new customer sharing a phone with others emits PatientIdentityConflictDetected (for review, never a merge).
// Opaque ids and closed codes only: no name, phone, national id or birth year leaves.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateEvent } from "@kiorex/contracts";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";
import type { FlagSnapshot } from "../src/feature-flags/flag-snapshot";

const snap = (on: boolean): FlagSnapshot => ({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: [{ key: "pharmacy.identity_events", class: "Integration", launchLocked: true, gateSatisfied: on, scopes: {}, values: { global: on ? "ON" : "OFF" } }] } as never);

describe("G-P1-07 Pharmacy identity events (merge, shared-phone conflict), OFF by default", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  const owner = (fx: Fixture = f) => auth(fx.users.owner.token);
  const mk = async (body: object, fx: Fixture = f) => { const r = await t.http.post("/api/v1/customers").set(owner(fx)).send(body); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body as { id: string }; };
  const events = (fx: Fixture, type: string) => t.prisma.outboxEvent.findMany({ where: { orgId: fx.orgId, type } });
  const PII = /Hassan|Ibrahim|Mona|Fatma|0105555|"phone"|"displayName"|"nationalId"|"birthYear"/i; // values and identifier fields; the closed code SHARED_PHONE_NEW_RECORD is allowed

  it("flag OFF (default): merge and shared phone stay inside the Pharmacy (audit only), no identity event is queued", async () => {
    t.flags.setSnapshot(null);
    const a = await mk({ displayName: "Off Hassan One", phone: "01055551001" });
    const b = await mk({ displayName: "Off Ibrahim Two", phone: "01055551001", force: true });
    assert.equal((await t.http.post(`/api/v1/customers/${a.id}/merge`).set(owner()).send({ sourceId: b.id })).status, 201);
    assert.equal((await events(f, "PatientIdentityMerged")).length + (await events(f, "PatientIdentityConflictDetected")).length, 0);
  });

  it("flag ON: a merge emits one PatientIdentityMerged that validates and carries opaque ids only; a repeated merge is refused and emits nothing more", async () => {
    t.flags.setSnapshot(snap(true));
    const keep = await mk({ displayName: "Mona Hassan Ali", phone: "01055551002" });
    const dupe = await mk({ displayName: "Mona Hassan Aly", phone: "01055551099" });
    const m = await t.http.post(`/api/v1/customers/${keep.id}/merge`).set(owner()).send({ sourceId: dupe.id });
    assert.equal(m.status, 201, JSON.stringify(m.body));
    const ev = (await events(f, "PatientIdentityMerged")).filter((e) => (e.payload as { data: { mergedPatientId: string } }).data.mergedPatientId === dupe.id);
    assert.equal(ev.length, 1);
    const env = ev[0]!.payload as { data: Record<string, unknown> };
    assert.equal(validateEvent("PatientIdentityMerged", env as never).valid, true);
    assert.deepEqual([env.data.survivorPatientId, env.data.tenantId, ev[0]!.aggregateType], [keep.id, f.orgId, "PatientIdentity"]);
    assert.doesNotMatch(JSON.stringify(env), PII);
    assert.equal((await t.http.post(`/api/v1/customers/${keep.id}/merge`).set(owner()).send({ sourceId: dupe.id })).status, 409);
    assert.equal((await events(f, "PatientIdentityMerged")).filter((e) => (e.payload as { data: { mergedPatientId: string } }).data.mergedPatientId === dupe.id).length, 1);
    assert.equal((await events(g, "PatientIdentityMerged")).length, 0, "another organisation sees nothing");
  });

  it("flag ON: a new customer sharing a phone emits PatientIdentityConflictDetected (code SHARED_PHONE_NEW_RECORD) for review; nobody is merged", async () => {
    t.flags.setSnapshot(snap(true));
    const mother = await mk({ displayName: "Fatma Hassan Ibrahim", phone: "01055551003" });
    const child = await mk({ displayName: "Youssef Karim Ibrahim", phone: "01055551003", force: true });
    const ev = (await events(f, "PatientIdentityConflictDetected")).filter((e) => e.aggregateId === child.id);
    assert.equal(ev.length, 1);
    const env = ev[0]!.payload as { data: Record<string, unknown> };
    assert.equal(validateEvent("PatientIdentityConflictDetected", env as never).valid, true);
    assert.deepEqual([env.data.patientId, env.data.otherPatientId, env.data.conflictCodes], [child.id, mother.id, ["SHARED_PHONE_NEW_RECORD"]]);
    assert.doesNotMatch(JSON.stringify(env), PII);
    assert.equal(await t.prisma.patientRef.count({ where: { orgId: f.orgId, phone: "01055551003", active: true, mergedIntoId: null } }), 2, "two people, two records");
    t.flags.setSnapshot(null);
  });
});
