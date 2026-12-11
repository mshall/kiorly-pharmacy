import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { signWebhook, verifyKiorlyRequest } from "@kiorex/contracts";
import { bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";
import { MarketplaceConsentRegistry } from "../src/providers/kiorex-consent-registry";
import { consentRegistry } from "../src/providers/consent-provider";

/**
 * Real-mode consent registry that is Kiorex (CONSENT_MODE=real, CONSENT_REGISTRY=kiorex). The test double is a real HTTP server standing in for Kiorex: it verifies the request signature with the
 * organisation's integration client secret and answers like the Kiorex endpoint (active, or a closed refusal reason). Fail closed on every other outcome.
 */
describe("consent registry adapter: Kiorex answers for the tokens it relayed", () => {
  let t: TestApp, f: Fixture, kiorex: Server, base = "";
  let mode: "active" | "revoked" | "malformed" | "missing" | "down" | "off" | "garbage" | "unauth" = "active";
  const seen: { path: string; ok: boolean; body: any; hasSecretHeader: boolean }[] = [];
  const ENV = ["CONSENT_MODE", "CONSENT_REGISTRY"]; const saved: Record<string, string | undefined> = {};
  before(async () => {
    for (const k of ENV) saved[k] = process.env[k];
    t = await bootApp(); f = await seedTenant(t);
    kiorex = createServer((req, res) => {
      let raw = ""; req.on("data", (d) => (raw += d));
      req.on("end", () => {
        const secret = f.client.webhookSecret;
        const v = verifyKiorlyRequest({ headers: req.headers as never, method: req.method ?? "", path: (req.url ?? "").split("?")[0]!, body: Buffer.from(raw), secret });
        seen.push({ path: req.url ?? "", ok: v.ok, body: raw ? JSON.parse(raw) : null, hasSecretHeader: "x-kiorly-client-secret" in req.headers });
        res.setHeader("content-type", "application/json");
        if (mode === "down") { res.statusCode = 503; return void res.end("{}"); }
        if (mode === "off") { res.statusCode = 404; return void res.end("{}"); }
        if (mode === "unauth" || !v.ok) { res.statusCode = 401; return void res.end("{}"); }
        if (mode === "garbage") return void res.end("{\"hello\":1}");
        if (mode === "active") return void res.end(JSON.stringify({ active: true }));
        res.end(JSON.stringify({ active: false, reason: mode }));
      });
    });
    await new Promise<void>((r) => kiorex.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(kiorex.address() as { port: number }).port}`;
    await t.prisma.integrationClient.updateMany({ where: { orgId: f.orgId }, data: { kiorexBaseUrl: base } });
  });
  afterEach(() => { for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } mode = "active"; seen.length = 0; });
  after(async () => { await new Promise((r) => kiorex.close(r)); await t.close(); });
  const useMarketplace = () => { process.env.CONSENT_MODE = "real"; process.env.CONSENT_REGISTRY = "kiorex"; };

  const post = (consentToken: string) => {
    const body = { eventId: `ev_${randomUUID()}`, type: "PrescriptionIssued", aggregateType: "Prescription", aggregateId: "enc_c", target: "KIOREX", occurredAt: new Date().toISOString(), data: { prescriptionId: `enc_${randomUUID().slice(0, 6)}`, clinicId: "clinic_c", patientRef: "pat_c", prescriberId: "clin_1", consentToken, issuedAt: new Date().toISOString(), items: [{ activeIngredient: "cefixime", quantity: 2 }], aggregateType: "Prescription", aggregateId: "enc_c" } };
    const raw = JSON.stringify(body);
    const s = signWebhook({ secret: f.client.webhookSecret, body: raw, eventType: body.type, eventId: body.eventId, clientKey: f.client.key });
    return t.http.post("/api/v1/webhooks/kiorex").set({ ...s.headers, "x-kiorex-branch-id": f.branchId }).send(raw);
  };

  it("default (mock): the Clinic's rsc_ token is accepted by shape and Kiorex is never asked", async () => {
    const r = await post("rsc_AbCdEfGhIjKl");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(seen.length, 0);
  });

  it("active at Kiorex: stored; the request is signed, carries token, patient reference and clinic, and never sends the client secret", async () => {
    useMarketplace();
    const r = await post("rsc_AbCdEfGhIjKl");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(seen.length, 1);
    assert.deepEqual([seen[0]!.path, seen[0]!.ok, seen[0]!.hasSecretHeader], ["/api/v1/partner/erx/consent/introspect", true, false]);
    assert.deepEqual(seen[0]!.body, { token: "rsc_AbCdEfGhIjKl", patientRef: "pat_c", clinicId: "clinic_c" });
  });

  it("revoked, malformed or missing at Kiorex: 422 CONSENT_INVALID and nothing is stored", async () => {
    useMarketplace();
    const before = await t.prisma.prescription.count({ where: { orgId: f.orgId } });
    for (const m of ["revoked", "malformed", "missing"] as const) {
      mode = m;
      const r = await post("rsc_AbCdEfGhIjKl");
      assert.equal(r.status, 422, JSON.stringify(r.body));
      assert.equal(r.body.code, "CONSENT_INVALID");
      assert.equal(r.body.details?.reason ?? r.body.reason, m.toUpperCase());
    }
    assert.equal(await t.prisma.prescription.count({ where: { orgId: f.orgId } }), before);
  });

  it("fail closed: Kiorex down, capability off (404), refusing our credentials, or answering nonsense is 503 CONSENT_REGISTRY_UNAVAILABLE and nothing is stored", async () => {
    useMarketplace();
    const before = await t.prisma.prescription.count({ where: { orgId: f.orgId } });
    for (const m of ["down", "off", "unauth", "garbage"] as const) {
      mode = m;
      const r = await post("rsc_AbCdEfGhIjKl");
      assert.equal(r.status, 503, `${m}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.code, "CONSENT_REGISTRY_UNAVAILABLE");
    }
    assert.equal(await t.prisma.prescription.count({ where: { orgId: f.orgId } }), before);
  });

  it("the adapter is selected by CONSENT_REGISTRY only in real mode; grant, query and revoke stay local; a missing token is MISSING without a call", async () => {
    assert.equal(consentRegistry({ CONSENT_MODE: "mock", CONSENT_REGISTRY: "kiorex" }).name, "mock");
    const reg = consentRegistry({ CONSENT_MODE: "real", CONSENT_REGISTRY: "kiorex" });
    assert.equal(reg instanceof MarketplaceConsentRegistry, true);
    assert.equal((await reg.grant({ subjectRef: "s", purpose: "PRESCRIPTIONS" as never, idempotencyKey: "k1", reference: "r" } as never)).status, "ACTIVE");
    assert.deepEqual((await reg.query("s", "PRESCRIPTIONS" as never)).consents, []);
    assert.equal((await reg.revoke({ providerRef: "p", idempotencyKey: "k2" } as never)).status, "REVOKED");
    assert.deepEqual(await reg.introspect(undefined, { patientRef: "p" }), { valid: false, reason: "MISSING" });
    await assert.rejects(() => reg.introspect("rsc_x1234", { patientRef: "p", orgId: "o" }), /no Kiorex integration client/);
  });
});
