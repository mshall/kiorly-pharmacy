import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";
import { PushService } from "../src/modules/mobile/push.service";

/** Shared provider host (@kiorex/engines providers.ProviderHost) over Prisma: push for staff devices. FIXTURE_TESTED (simulated adapter only); everything off by default. */
describe("provider host adoption: push through the shared host", () => {
  let t: TestApp, f: Fixture, g: Fixture, push: PushService;
  const rows = (org: string) => t.prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(`select id::text as id, org_id, direction, family, adapter_id, mode, provenance, operation, outcome, error_code, idempotency_key, vendor_ref from provider_audit where org_id = $1 order by id`, org);
  const send = () => push.send({ orgId: f.orgId, kind: "SAFETY", title: "Stock alert", titleAr: "تنبيه", body: "Lot expires soon", bodyAr: "تنتهي", data: { lotId: "L1", freeText: "patient has diabetes" } } as never);
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); push = t.app.get(PushService);
    await t.prisma.mobileDevice.create({ data: { orgId: f.orgId, userId: f.users.pharmacist.id, deviceId: "dev-1", platform: "android", name: "Phone", tokenHash: "x", pushToken: "fcm-token-host-1", pushProvider: "expo" } });
  });
  after(async () => { for (const k of ["KX_PROVIDER_HOST_PUSH", "PROVIDERS_PUSH_ENABLED"]) delete process.env[k]; await t.close(); });

  it("settings: owner only, known families only, secrets must be references; nothing is stored for another tenant", async () => {
    const put = (who: string, fam: string, body: object) => t.http.put(`/api/v1/providers/host/settings/${fam}`).set(auth(who)).send(body);
    assert.equal((await put(f.users.manager.token, "push", { mode: "simulated" })).status, 403);
    assert.equal((await put(f.users.owner.token, "nope", { mode: "simulated" })).status, 400);
    assert.equal((await put(f.users.owner.token, "push", { mode: "simulated", settings: { accessToken: "plain-secret-value" } })).status, 400, "a plain secret is refused");
    assert.equal((await t.http.get("/api/v1/providers/host/settings").set(auth(f.users.owner.token))).body.length, 0);
  });

  it("OFF by default: with the caller flag off, or no organisation setting, the existing sender runs and the host writes nothing", async () => {
    await send(); assert.equal((await rows(f.orgId)).length, 0);
    process.env.KX_PROVIDER_HOST_PUSH = "true"; process.env.PROVIDERS_PUSH_ENABLED = "1";
    await send(); assert.equal((await rows(f.orgId)).length, 0, "no organisation setting = family OFF for that organisation");
  });

  it("ON (caller flag + family switch + organisation setting, simulated): sent through the host, audited without tokens or text, idempotent per message, tenant-scoped", async () => {
    process.env.KX_PROVIDER_HOST_PUSH = "true"; process.env.PROVIDERS_PUSH_ENABLED = "1";
    const saved = await t.http.put("/api/v1/providers/host/settings/push").set(auth(f.users.owner.token)).send({ mode: "simulated" });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal((await t.http.get("/api/v1/providers/host/settings").set(auth(f.users.owner.token))).body[0].mode, "simulated");
    await send();
    const a = await rows(f.orgId); assert.equal(a.length, 1, JSON.stringify(a));
    assert.deepEqual([a[0]!.family, a[0]!.provenance, a[0]!.operation, a[0]!.outcome], ["push", "SIMULATED", "send", "OK"]);
    assert.doesNotMatch(JSON.stringify(a), /fcm-token-host-1|Stock alert|Lot expires|diabetes/);
    const idem = await t.prisma.$queryRawUnsafe<Array<{ state: string }>>(`select state from provider_idempotency where org_id = $1`, f.orgId); assert.deepEqual(idem.map((x) => x.state), ["DONE"]);
    assert.equal((await rows(g.orgId)).length, 0, "the other tenant has no rows");
    assert.equal((await t.http.get("/api/v1/providers/host/settings").set(auth(g.users.owner.token))).body.length, 0);
    await assert.rejects(t.prisma.$executeRawUnsafe(`delete from provider_audit where org_id = $1`, f.orgId), /append-only/i);
  });

  it("family switch off wins: the organisation setting alone does not turn it on", async () => {
    process.env.KX_PROVIDER_HOST_PUSH = "true"; delete process.env.PROVIDERS_PUSH_ENABLED;
    const before_ = (await rows(f.orgId)).length; await send(); assert.equal((await rows(f.orgId)).length, before_);
  });
});
