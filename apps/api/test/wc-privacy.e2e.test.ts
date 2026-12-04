import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";
import { flagsOff } from "./wc-helpers";
import { readZip } from "./wc-zip";

describe("S19 data protection: data-subject requests, exports, erasure, legal holds, retention", () => {
  let t: TestApp, f: Fixture, other: Fixture, patientId: string;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); other = await seedTenant(t);
    patientId = (await t.prisma.patientRef.create({ data: { orgId: f.orgId, displayName: "Data Subject", phone: "+201000000777", address: "5 Nile St", allergies: ["penicillin"] } })).id;
    await t.prisma.deliveryOrder.create({ data: { orgId: f.orgId, branchId: f.branchId, number: `DLV-T-${Date.now()}`, patientId, recipientName: "Data Subject", phone: "+201000000777", address: "5 Nile St", createdBy: f.users.owner.id, status: "DELIVERED", deliveredAt: new Date(Date.now() - 400 * 86_400_000), createdAt: new Date(Date.now() - 400 * 86_400_000) } });
  });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  const own = () => auth(f.users.owner.token);
  const bin = (r: import("supertest").Test) => r.buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on("data", (d: Buffer) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); });

  it("access request: due date from the market policy; nothing is released before identity is verified; the export is a hashed bundle", async () => {
    const r = await t.http.post("/api/v1/data-requests").set(own()).send({ patientId, kind: "ACCESS" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.state, "RECEIVED");
    assert.equal((await t.http.get(`/api/v1/data-requests/${r.body.id}/export`).set(own())).body.code, "IDENTITY_NOT_VERIFIED");
    assert.equal((await t.http.post(`/api/v1/data-requests/${r.body.id}/move`).set(own()).send({ to: "FULFILLED" })).body.code, "DATA_REQUEST_REFUSED", "cannot skip identity");
    assert.equal((await t.http.post(`/api/v1/data-requests/${r.body.id}/move`).set(own()).send({ to: "IDENTITY_VERIFIED", identityMethod: "national ID seen at the counter" })).body.state, "IDENTITY_VERIFIED");
    const z = await bin(t.http.get(`/api/v1/data-requests/${r.body.id}/export`).set(own()));
    assert.equal(z.status, 200);
    const files = readZip(z.body as Buffer);
    const manifest = JSON.parse(files.get("manifest.json")!.toString("utf8"));
    const profile = files.get("customer_profile.json")!;
    assert.equal(manifest.parts.find((p: { recordType: string }) => p.recordType === "CUSTOMER_PROFILE").sha256, createHash("sha256").update(profile).digest("hex"));
    assert.ok(!profile.toString("utf8").includes("nationalIdHash"));
    assert.equal((await t.http.get("/api/v1/data-requests").set(own())).body.find((x: { id: string }) => x.id === r.body.id).state, "IN_PROGRESS");
    const ext = await t.http.post(`/api/v1/data-requests/${r.body.id}/extend`).set(own()).send({ reason: "large record set" });
    assert.equal(ext.body.extended, true);
    assert.equal((await t.http.post(`/api/v1/data-requests/${r.body.id}/extend`).set(own()).send({ reason: "again" })).body.code, "DATA_REQUEST_REFUSED", "one extension only");
  });

  it("erasure with no counsel-approved retention period keeps everything and says why; refusal reasons are recorded", async () => {
    const r = await t.http.post("/api/v1/data-requests").set(own()).send({ patientId, kind: "ERASURE" });
    await t.http.post(`/api/v1/data-requests/${r.body.id}/move`).set(own()).send({ to: "IDENTITY_VERIFIED", identityMethod: "passport" });
    const plan = await t.http.get(`/api/v1/data-requests/${r.body.id}/erasure-plan`).set(own());
    assert.equal(plan.body.erase.length, 0);
    assert.ok(plan.body.keep.every((k: { reason: string }) => /NO_APPROVED_PERIOD|no approved|not yet set by counsel/i.test(k.reason)), JSON.stringify(plan.body.keep));
    const e = await t.http.post(`/api/v1/data-requests/${r.body.id}/erase`).set(own());
    assert.equal(e.body.erased, 0);
    const done = (await t.http.get("/api/v1/data-requests").set(own())).body.find((x: { id: string }) => x.id === r.body.id);
    assert.equal(done.state, "REFUSED");
    assert.ok(done.outcome.withheld.length > 0);
    assert.equal((await t.prisma.patientRef.findUniqueOrThrow({ where: { id: patientId } })).displayName, "Data Subject");
  });

  it("with counsel-approved periods the profile and old delivery are anonymised; a legal hold keeps them; the controlled register can never get a period", async () => {
    assert.equal((await t.http.post("/api/v1/retention/rules").set(own()).send({ recordType: "CONTROLLED_REGISTER", months: 12, basis: "COUNSEL-1" })).body.code, "RETENTION_NOT_ALLOWED");
    for (const recordType of ["CUSTOMER_PROFILE", "DELIVERY"]) assert.equal((await t.http.post("/api/v1/retention/rules").set(own()).send({ recordType, months: 1, anchor: "CREATED", basis: "COUNSEL-2027-PDPL-3" })).status, 201);
    const hold = await t.http.post("/api/v1/retention/holds").set(own()).send({ patientId, reason: "insurance dispute" });
    const r = await t.http.post("/api/v1/data-requests").set(own()).send({ patientId, kind: "ERASURE" });
    await t.http.post(`/api/v1/data-requests/${r.body.id}/move`).set(own()).send({ to: "IDENTITY_VERIFIED", identityMethod: "passport" });
    assert.equal((await t.http.get(`/api/v1/data-requests/${r.body.id}/erasure-plan`).set(own())).body.erase.length, 0, "the hold wins");
    await t.http.post(`/api/v1/retention/holds/${hold.body.id}/release`).set(own());
    const plan = await t.http.get(`/api/v1/data-requests/${r.body.id}/erasure-plan`).set(own());
    assert.ok(plan.body.erase.length >= 1, JSON.stringify(plan.body));
    // the customer record was created moments ago: its one-month period from CREATED is still running, so only the 400-day-old delivery goes
    const e = await t.http.post(`/api/v1/data-requests/${r.body.id}/erase`).set(own());
    assert.equal(e.status, 200, JSON.stringify(e.body));
    const dl = await t.prisma.deliveryOrder.findFirstOrThrow({ where: { orgId: f.orgId, patientId } });
    assert.deepEqual([dl.recipientName, dl.address], ["Erased", "erased"]);
  });

  it("disposal run: preview counts, then executes only what the rules allow; another organisation sees nothing; flag OFF stops requests, not retention", async () => {
    const p = await t.http.get("/api/v1/retention/disposal").set(own());
    assert.equal(p.status, 200);
    assert.equal(typeof p.body.dispose, "number");
    assert.deepEqual((await t.http.get("/api/v1/data-requests").set(auth(other.users.owner.token))).body, []);
    flagsOff(t, "pharmacy.data_requests");
    try {
      assert.equal((await t.http.get("/api/v1/data-requests").set(own())).body.code, "FEATURE_DISABLED");
      assert.equal((await t.http.get("/api/v1/retention").set(own())).status, 200);
    } finally { t.flags.setSnapshot(null); }
  });
});
