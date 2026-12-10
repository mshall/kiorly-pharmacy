import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * V4.3 section 35: a settlement that dies part way (audit write fails, or the database connection is killed under it) leaves nothing behind,
 * and the same request then settles exactly once. The failure is injected in the database, after the claim and the payment are written.
 */
describe("claim settlement survives audit failure and process termination", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t, { edition: "CHAIN" }); });
  after(async () => { await unbreak(); await t.close(); });

  const unbreak = async () => {
    await t.prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS s35_break ON "AuditLog"`);
    await t.prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS s35_break()`);
  };
  const breakWith = async (statement: string) => {
    await unbreak();
    await t.prisma.$executeRawUnsafe(`CREATE FUNCTION s35_break() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = 'claim.payment' AND NEW."orgId" = '${f.orgId}' THEN ${statement}; END IF; RETURN NEW; END $$`);
    await t.prisma.$executeRawUnsafe(`CREATE TRIGGER s35_break BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION s35_break()`);
  };

  for (const [name, statement] of [["audit failure", "RAISE EXCEPTION 'audit store down'"], ["process termination", "PERFORM pg_terminate_backend(pg_backend_pid())"]] as const) {
    it(`${name} during settlement: nothing is recorded, then it settles once`, async () => {
      const claim = await t.prisma.insurerClaim.create({ data: { orgId: f.orgId, branchId: f.branchId, insurerName: "Synthetic Insurer", memberRef: "M-35", amountClaimed: "100.00", approvedAmount: "100.00", status: "APPROVED", createdBy: f.users.owner.id } });
      const pay = () => t.http.post(`/api/v1/claims/${claim.id}/payments`).set(auth(f.users.owner.token)).send({ amount: "100.00", reference: `RA-${claim.id}` });
      await breakWith(statement);
      const broken = await pay();
      assert.ok(broken.status >= 500, `${broken.status} ${JSON.stringify(broken.body)}`);
      await unbreak();
      assert.equal(Number((await t.prisma.insurerClaim.findUniqueOrThrow({ where: { id: claim.id } })).paidAmount), 0);
      assert.equal(await t.prisma.claimPayment.count({ where: { claimId: claim.id } }), 0);
      const retry = await pay();
      assert.ok(retry.status < 300, JSON.stringify(retry.body));
      assert.equal(await t.prisma.claimPayment.count({ where: { claimId: claim.id } }), 1);
    });
  }
});
