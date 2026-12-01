import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("E48 audit tamper-evidence: seal and verify the hash chain", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); });
  after(async () => { await t.close(); });
  const owner = () => auth(f.users.owner.token);
  let supplierId = "";
  const act = async (n: number) => {
    if (!supplierId) supplierId = (await t.http.post("/api/v1/suppliers").set(owner()).send({ name: "Chain Supplier", phone: "010" })).body.id;
    for (let i = 0; i < n; i++) assert.equal((await t.http.post(`/api/v1/suppliers/${supplierId}/payments`).set(owner()).send({ amount: "1.00", idempotencyKey: `k-${Math.random()}` })).status, 201); // each payment writes an audit row
  };
  const seal = (m = 0) => t.http.post(`/api/v1/audit/seal?marginMinutes=${m}`).set(owner());
  const verify = async () => (await t.http.get("/api/v1/audit/verify").set(owner())).body;
  /** only a superuser (a restore, a DBA) can do this: disable the append-only trigger for one statement */
  const tamper = async (sql: string, ...args: unknown[]) => { await t.prisma.$transaction([t.prisma.$executeRawUnsafe(`ALTER TABLE "AuditLog" DISABLE TRIGGER audit_log_append_only`), t.prisma.$executeRawUnsafe(sql, ...args), t.prisma.$executeRawUnsafe(`ALTER TABLE "AuditLog" ENABLE TRIGGER audit_log_append_only`)]); };

  it("permission: only the owner seals and verifies; nothing to seal on a fresh org is reported, not invented", async () => {
    for (const who of [f.users.cashier, f.users.pharmacist, f.users.manager, f.users.chainOps]) { assert.equal((await t.http.get("/api/v1/audit/verify").set(auth(who.token))).status, 403); assert.equal((await t.http.post("/api/v1/audit/seal").set(auth(who.token))).status, 403); }
    const v0 = await verify(); assert.equal(v0.ok, true); assert.equal(v0.checkpoints, 0);
  });

  it("append-only still holds, seals chain, clean log verifies; unsealed rows are reported, not trusted", async () => {
    await act(4);
    await assert.rejects(t.prisma.auditLog.deleteMany({ where: { orgId: f.orgId } }), /append-only/i);
    const s1 = await seal(); assert.equal(s1.status, 201); assert.equal(s1.body.sealed, true); assert.equal(s1.body.seq, 1);
    await act(3);
    const s2 = await seal(); assert.equal(s2.body.seq, 2);
    const v = await verify(); assert.equal(v.ok, true, JSON.stringify(v)); assert.equal(v.checkpoints, 2); assert.ok(v.sealedRows >= 8, `sealed ${v.sealedRows} rows (7 payments + the first seal's own audit row + setup rows)`);
    await act(2); const v2 = await verify(); assert.ok(v2.unsealedRows > 0 && v2.ok);
    const margin = await t.http.post("/api/v1/audit/seal?marginMinutes=60").set(owner()); assert.equal(margin.body.sealed, false, "rows younger than the margin are not sealed (late-committing transactions)");
    assert.equal((await t.http.post("/api/v1/audit/seal?marginMinutes=-1").set(owner())).status, 400);
  });

  it("a modified row inside a sealed range is caught (HASH_MISMATCH) at the right checkpoint", async () => {
    const row = await t.prisma.auditLog.findFirstOrThrow({ where: { orgId: f.orgId, action: "supplier.payment" }, orderBy: { at: "asc" } });
    await tamper(`UPDATE "AuditLog" SET action = 'nothing.to.see' WHERE id = $1`, row.id);
    const v = await verify(); assert.equal(v.ok, false); assert.deepEqual(v.failures, [{ seq: 1, reason: "HASH_MISMATCH" }]);
    await tamper(`UPDATE "AuditLog" SET action = $2 WHERE id = $1`, row.id, row.action);
    assert.equal((await verify()).ok, true, "restoring the original value verifies again");
  });

  it("a removed row (ROW_COUNT_MISMATCH) and a back-dated inserted row are caught", async () => {
    const rows = await t.prisma.auditLog.findMany({ where: { orgId: f.orgId }, orderBy: { at: "asc" }, take: 6 });
    const victim = rows[5]!; // belongs to checkpoint 2's range or 1's; either way a sealed one
    const saved = { ...victim };
    await tamper(`DELETE FROM "AuditLog" WHERE id = $1`, victim.id);
    const v = await verify(); assert.equal(v.ok, false); assert.ok(v.failures.some((x: { reason: string }) => x.reason === "ROW_COUNT_MISMATCH"), JSON.stringify(v.failures));
    await tamper(`INSERT INTO "AuditLog" (id, "orgId", "actorId", action, "entityType", "entityId", meta, at) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`, saved.id, saved.orgId, saved.actorId, saved.action, saved.entityType, saved.entityId, JSON.stringify(saved.meta), saved.at);
    assert.equal((await verify()).ok, true, "reinstating the identical row verifies again");
    await tamper(`INSERT INTO "AuditLog" (id, "orgId", "actorId", action, "entityType", "entityId", at) VALUES ('forged1',$1,NULL,'forged','X','x',$2)`, f.orgId, new Date(rows[1]!.at.getTime() + 1));
    const v2 = await verify(); assert.equal(v2.ok, false); assert.ok(v2.failures.length >= 1);
    await tamper(`DELETE FROM "AuditLog" WHERE id = 'forged1'`);
    assert.equal((await verify()).ok, true);
  });

  it("checkpoints are append-only; a rewritten checkpoint is caught; tenants are independent", async () => {
    await assert.rejects(t.prisma.auditChainCheckpoint.updateMany({ where: { orgId: f.orgId }, data: { chainHash: "0".repeat(64) } }), /append-only/i);
    await assert.rejects(t.prisma.auditChainCheckpoint.deleteMany({ where: { orgId: f.orgId } }), /append-only/i);
    await t.prisma.$transaction([t.prisma.$executeRawUnsafe(`ALTER TABLE "AuditChainCheckpoint" DISABLE TRIGGER audit_chain_checkpoint_append_only`), t.prisma.$executeRawUnsafe(`UPDATE "AuditChainCheckpoint" SET "prevChainHash" = 'f' WHERE "orgId" = $1 AND seq = 2`, f.orgId), t.prisma.$executeRawUnsafe(`ALTER TABLE "AuditChainCheckpoint" ENABLE TRIGGER audit_chain_checkpoint_append_only`)]);
    const v = await verify(); assert.ok(v.failures.some((x: { seq: number; reason: string }) => x.seq === 2 && x.reason === "CHECKPOINT_CHAIN_BROKEN"), JSON.stringify(v.failures));
    const other = await t.http.get("/api/v1/audit/verify").set(auth(g.users.owner.token)); assert.equal(other.body.ok, true); assert.equal(other.body.checkpoints, 0, "another org's chain is separate");
  });
});
