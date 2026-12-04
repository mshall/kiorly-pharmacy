import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { auth, bootApp, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { dm, flagsOff } from "./wc-helpers";

describe("P01 GS1 serial scanning (pharmacy.serial_scan)", () => {
  let t: TestApp, f: Fixture, other: Fixture, drug: { id: string };
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); other = await seedTenant(t);
    drug = await seedDrug(t, f, { gtin: "6223000000014" });
    await receive(t, f, { drugId: drug.id, lotNumber: "LOTA" });
  });
  after(async () => { t.flags.setSnapshot(null); delete process.env.KX_EMIT_VERTICAL_EVENTS; delete process.env.KX_WIRE_TRACK_TRACE; await t.close(); });
  const ph = () => auth(f.users.pharmacist.token);
  const sn = () => `S${randomUUID().slice(0, 10)}`;

  it("receipt stores the pack, matches the medicine by GTIN-13 and the lot; nothing is verified while the adapter is off", async () => {
    const r = await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: dm(sn()) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([r.body.pack.state, r.body.pack.verification, r.body.pack.verifiedVia, r.body.drugMatched, r.body.lotMatched, r.body.pack.drugId], ["IN_STOCK", "NOT_CHECKED", "none", true, true, drug.id]);
  });

  it("an incomplete or mistyped code is refused with every problem listed", async () => {
    const r = await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: "(01)06223000000018(10)L1" });
    assert.equal(r.status, 422);
    assert.equal(r.body.code, "SERIAL_SCAN_INVALID");
    assert.deepEqual(r.body.details.problems, ["GTIN_CHECK_DIGIT", "SERIAL_MISSING", "EXPIRY_MISSING"]);
  });

  it("a second receipt of the same serial is refused (409 SERIAL_DUPLICATE) and raises one CRITICAL alert", async () => {
    const s = sn();
    assert.equal((await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: dm(s) })).status, 201);
    const dup = await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: dm(s) });
    assert.equal(dup.status, 409); assert.equal(dup.body.code, "SERIAL_DUPLICATE");
    await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: dm(s) });
    assert.equal(await t.prisma.alert.count({ where: { orgId: f.orgId, kind: "SERIAL_SUSPECT", refId: dup.body.details.packId } }), 1);
  });

  it("dispensing marks the pack DISPENSED once; a second scan of the same serial is refused as possible counterfeit", async () => {
    const s = sn();
    await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: dm(s) });
    const d1 = await t.http.post("/api/v1/serials/dispense").set(ph()).send({ scan: dm(s), refType: "SALE", refId: "sale_1" });
    assert.equal(d1.status, 200, JSON.stringify(d1.body));
    assert.deepEqual([d1.body.pack.state, d1.body.pack.dispenseRefType, d1.body.reported], ["DISPENSED", "SALE", false]);
    const d2 = await t.http.post("/api/v1/serials/dispense").set(ph()).send({ scan: dm(s) });
    assert.deepEqual([d2.status, d2.body.code], [409, "SERIAL_ALREADY_DISPENSED"]);
  });

  it("parallel dispense scans of one pack: exactly one succeeds", async () => {
    const s = sn();
    await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: dm(s) });
    const rs = await Promise.all(Array.from({ length: 6 }, () => t.http.post("/api/v1/serials/dispense").set(ph()).send({ scan: dm(s) })));
    assert.equal(rs.filter((r) => r.status === 200).length, 1, JSON.stringify(rs.map((r) => [r.status, r.body.code])));
    assert.ok(rs.filter((r) => r.status !== 200).every((r) => r.body.code === "SERIAL_ALREADY_DISPENSED"), JSON.stringify(rs.map((r) => [r.status, r.body.code])));
    assert.ok(rs.filter((r) => r.status !== 200).every((r) => r.body.code === "SERIAL_ALREADY_DISPENSED"));
  });

  it("refuses a pack never received, an expired pack, and a lot that differs from the receipt", async () => {
    const never = await t.http.post("/api/v1/serials/dispense").set(ph()).send({ scan: dm(sn()) });
    assert.deepEqual([never.status, never.body.code], [404, "SERIAL_NOT_RECEIVED"]);
    const old = sn();
    await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: dm(old, { exp: "200131" }) });
    const exp = await t.http.post("/api/v1/serials/dispense").set(ph()).send({ scan: dm(old, { exp: "200131" }) });
    assert.deepEqual([exp.status, exp.body.code], [409, "SERIAL_EXPIRED"]);
    const s = sn();
    await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: dm(s) });
    const mm = await t.http.post("/api/v1/serials/dispense").set(ph()).send({ scan: dm(s, { lot: "OTHER" }) });
    assert.deepEqual([mm.status, mm.body.code], [409, "SERIAL_DATA_MISMATCH"]);
  });

  it("return, quarantine, restock and destroy follow the allowed transitions; a returned pack cannot be dispensed until restocked", async () => {
    const s = sn();
    const rc = await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: dm(s) });
    const id = rc.body.pack.id as string;
    assert.equal((await t.http.post(`/api/v1/serials/${id}/return`).set(ph()).send({ reason: "not dispensed yet" })).body.code, "SERIAL_STATE_INVALID");
    await t.http.post("/api/v1/serials/dispense").set(ph()).send({ scan: dm(s) });
    assert.equal((await t.http.post(`/api/v1/serials/${id}/return`).set(ph()).send({ reason: "customer return, sealed" })).body.state, "RETURNED");
    assert.equal((await t.http.post("/api/v1/serials/dispense").set(ph()).send({ scan: dm(s) })).body.code, "SERIAL_RETURNED_NOT_RESTOCKED");
    assert.equal((await t.http.post(`/api/v1/serials/${id}/restock`).set(ph()).send({ reason: "seal checked" })).body.state, "IN_STOCK");
    assert.equal((await t.http.post(`/api/v1/serials/${id}/quarantine`).set(ph()).send({ reason: "damaged box" })).body.state, "QUARANTINED");
    assert.equal((await t.http.post(`/api/v1/serials/${id}/destroy`).set(ph()).send({ reason: "destroyed with witness" })).body.state, "DESTROYED");
    assert.equal((await t.http.post(`/api/v1/serials/${id}/restock`).set(ph()).send({ reason: "nope" })).status, 409);
  });

  it("mock adapter: VERIFIED_MOCK; a FAKE serial is quarantined at receipt and cannot be dispensed", async () => {
    process.env.KX_WIRE_TRACK_TRACE = "mock";
    try {
      const good = await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: dm(sn()) });
      assert.deepEqual([good.body.pack.verification, good.body.pack.verifiedVia], ["VERIFIED_MOCK", "mock"]);
      const fake = `FAKE${randomUUID().slice(0, 6)}`;
      const bad = await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: dm(fake) });
      assert.deepEqual([bad.body.pack.verification, bad.body.pack.state], ["FAILED", "QUARANTINED"]);
      assert.equal((await t.http.post("/api/v1/serials/dispense").set(ph()).send({ scan: dm(fake) })).body.code, "SERIAL_QUARANTINED");
    } finally { delete process.env.KX_WIRE_TRACK_TRACE; }
  });

  it("SerialDispensed is enqueued (contract-valid, no patient data) only when KX_EMIT_VERTICAL_EVENTS=true", async () => {
    const s1 = sn();
    await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: dm(s1) });
    const a = await t.http.post("/api/v1/serials/dispense").set(ph()).send({ scan: dm(s1) });
    assert.equal(await t.prisma.outboxEvent.count({ where: { orgId: f.orgId, type: "SerialDispensed", aggregateId: a.body.pack.id } }), 0);
    process.env.KX_EMIT_VERTICAL_EVENTS = "true";
    try {
      const s2 = sn();
      await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: dm(s2) });
      const b = await t.http.post("/api/v1/serials/dispense").set(ph()).send({ scan: dm(s2) });
      const ev = await t.prisma.outboxEvent.findFirstOrThrow({ where: { orgId: f.orgId, type: "SerialDispensed", aggregateId: b.body.pack.id } });
      const data = (ev.payload as { data: Record<string, unknown> }).data;
      const allowed = new Set(["aggregateId", "aggregateType", "dispensedAt", "expiry", "gtin", "lot", "orgRef", "packId", "serial", "verification"]);
      assert.deepEqual(Object.keys(data).filter((k) => !allowed.has(k)), []);
      assert.equal(data.serial, s2);
    } finally { delete process.env.KX_EMIT_VERTICAL_EVENTS; }
  });

  it("organisations are isolated: another tenant cannot see or dispense this tenant's pack", async () => {
    const s = sn();
    const rc = await t.http.post("/api/v1/serials/receive").set(ph()).send({ scan: dm(s) });
    const o = auth(other.users.pharmacist.token);
    assert.equal((await t.http.post("/api/v1/serials/dispense").set(o).send({ scan: dm(s) })).body.code, "SERIAL_NOT_RECEIVED");
    assert.equal((await t.http.post(`/api/v1/serials/${rc.body.pack.id}/quarantine`).set(o).send({ reason: "cross tenant" })).status, 404);
    assert.ok(!(await t.http.get("/api/v1/serials").set(o)).body.items.some((i: { id: string }) => i.id === rc.body.pack.id));
  });

  it("a cashier cannot receive (inventory.receive); flag OFF answers 403 FEATURE_DISABLED and keeps data", async () => {
    assert.equal((await t.http.post("/api/v1/serials/receive").set(auth(f.users.cashier.token)).send({ scan: dm(sn()) })).status, 403);
    flagsOff(t, "pharmacy.serial_scan");
    try {
      const r = await t.http.get("/api/v1/serials").set(ph());
      assert.deepEqual([r.status, r.body.code, r.body.key], [403, "FEATURE_DISABLED", "pharmacy.serial_scan"]);
      assert.ok(await t.prisma.serialisedPack.count({ where: { orgId: f.orgId } }) > 0);
    } finally { t.flags.setSnapshot(null); }
  });
});
