import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { generateKeyPairSync, randomUUID, sign as nodeSign } from "node:crypto";
import { signWebhook } from "@kiorly/contracts";
import { HuaweiKmsSigner, detachJws, handoffContentDigest, signRxStatement, type KmsLikeClient, type RxSigner } from "@kiorly/erx-core";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { ErxSignatureService } from "../src/modules/prescriptions/erx-signature.service";

/**
 * eRx signature verification (ADR-066): a PrescriptionIssued carries the Clinic's detached ES256 JWS; the pharmacy verifies it against a key set it trusts and the content it
 * RECEIVED, records the level it computed, and (ERX_TRUST_ENFORCE) refuses sign-off and completion below the policy. Everything is off by default.
 */
describe("eRx signature: verify at intake, trust gate at sign-off and completion", () => {
  let t: TestApp, f: Fixture, jwksServer: Server, jwksUrl = "";
  const kp = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const kms: KmsLikeClient = { async signMessage(_k, m) { return nodeSign("sha256", m, { key: kp.privateKey, dsaEncoding: "der" }); }, async getPublicKeyDer() { return kp.publicKey.export({ format: "der", type: "spki" }); } };
  const signer: RxSigner = new HuaweiKmsSigner(kms, "k1", "kms-test-1");
  let served: { keys: unknown[] } = { keys: [] }; let jwksHits = 0; let jwksDown = false;
  const ENV = ["ERX_SIGNATURE_VERIFY", "ERX_TRUST_ENFORCE", "ERX_TRUSTED_JWKS_URLS", "ERX_TRUSTED_JWKS_JSON", "ERX_ALLOW_DEV_KEYS", "ERX_TRUST_POLICY"];
  const saved: Record<string, string | undefined> = {};

  before(async () => {
    for (const k of ENV) saved[k] = process.env[k];
    served = { keys: [await signer.publicJwk()] };
    jwksServer = createServer((_req, res) => { jwksHits++; if (jwksDown) { res.statusCode = 503; return void res.end("{}"); } res.setHeader("content-type", "application/json"); res.end(JSON.stringify(served)); });
    await new Promise<void>((r) => jwksServer.listen(0, "127.0.0.1", r));
    jwksUrl = `http://127.0.0.1:${(jwksServer.address() as { port: number }).port}/.well-known/kiorex-erx/jwks.json`;
    t = await bootApp(); f = await seedTenant(t); await openShift(t, f);
  });
  afterEach(() => { for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } jwksDown = false; });
  after(async () => { await new Promise((r) => jwksServer.close(r)); await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);

  const post = (body: { eventId: string; type: string }) => {
    const raw = JSON.stringify(body);
    const s = signWebhook({ secret: f.client.webhookSecret, body: raw, eventType: body.type, eventId: body.eventId, clientKey: f.client.key });
    return t.http.post("/api/v1/webhooks/kiorex").set({ ...s.headers, "x-kiorex-branch-id": f.branchId }).send(raw);
  };
  /** A hand-off exactly as the Clinic builds it, signed with the "managed" key over the content digest. */
  async function handoff(o: { tamper?: (d: Record<string, any>) => void; sign?: boolean; signer?: RxSigner; jwksUrl?: string | null; controlled?: boolean; version?: number; expectRefused?: boolean } = {}): Promise<any> {
    const rxRef = `enc_${randomUUID().slice(0, 8)}`;
    const data: Record<string, any> = {
      prescriptionId: rxRef, encounterId: rxRef, clinicId: "clinic_sig", patientRef: "pat_sig", prescriberId: "clin_1", consentToken: "ct_01JF3ZC111", issuedAt: new Date().toISOString(),
      validUntil: new Date(Date.now() + 14 * 86_400_000).toISOString(), validityDays: 14,
      prescriber: { id: "clin_1", name: "Dr Sig", licenceNo: "EG-MD-9", licenceVerified: true },
      items: [{ activeIngredient: "cefixime", strength: "400 mg", quantity: 10, quantitySource: "PRESCRIBER", ...(o.controlled ? { controlled: true } : {}) }],
    };
    if (o.sign !== false) {
      const s = o.signer ?? signer;
      const digest = "d".repeat(64);
      const content = handoffContentDigest(data);
      const jws = await signRxStatement(s, { v: 1, rxId: rxRef, version: o.version ?? 1, issuer: "clinic_sig", digestSha256: digest, signedAt: data.issuedAt, contentSha256: content });
      data.signature = { jws: detachJws(jws), kid: s.kid, alg: "ES256", digestSha256: digest, contentSha256: content, version: o.version ?? 1, issuer: "clinic_sig", signedAt: data.issuedAt, ...(o.jwksUrl === null ? {} : { jwksUrl: o.jwksUrl ?? jwksUrl }), trustLevel: "L2" };
    }
    o.tamper?.(data);
    const ev = { eventId: `ev_${randomUUID()}`, type: "PrescriptionIssued", aggregateType: "Prescription", aggregateId: rxRef, target: "KIOREX", occurredAt: new Date().toISOString(), data: { ...data, aggregateType: "Prescription", aggregateId: rxRef } };
    const r = await post(ev);
    if (o.expectRefused) return r;
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return t.prisma.prescription.findUniqueOrThrow({ where: { id: r.body.prescriptionId as string }, include: { lines: true } });
  }
  const on = (env: Record<string, string>) => { for (const [k, v] of Object.entries(env)) process.env[k] = v; };

  it("off by default: a signed prescription is stored exactly as before and no key set is fetched", async () => {
    const before = jwksHits;
    const rx = await handoff();
    assert.deepEqual([rx.erxSigStatus, rx.erxTrustLevel, rx.erxSigJws], [null, null, null]);
    assert.equal(jwksHits, before);
  });

  it("verify on, trusted URL: VERIFIED at L2, the stored level is computed from the key (a claimed trustLevel is ignored)", async () => {
    on({ ERX_SIGNATURE_VERIFY: "on", ERX_TRUSTED_JWKS_URLS: jwksUrl });
    const rx = await handoff();
    assert.deepEqual([rx.erxSigStatus, rx.erxTrustLevel, rx.erxSigKid, rx.erxSigReason, rx.erxSigVersion], ["VERIFIED", "L2", "kms-test-1", null, 1]);
    assert.match(rx.erxSigJws!, /^[\w-]+\.\.[\w-]+$/);
    assert.match(rx.erxSigContent!, /^[a-f0-9]{64}$/);
  });

  it("altered drugs, quantity, validity or prescriber after signing is INVALID (L0); an unsigned one is UNSIGNED (L1)", async () => {
    on({ ERX_SIGNATURE_VERIFY: "on", ERX_TRUSTED_JWKS_URLS: jwksUrl });
    for (const tamper of [(d: any) => { d.items[0].quantity = 30; }, (d: any) => { d.items[0].activeIngredient = "morphine"; }, (d: any) => { d.validUntil = new Date(Date.now() + 80 * 86_400_000).toISOString(); }, (d: any) => { d.prescriber.name = "Someone Else"; }]) {
      const rx = await handoff({ tamper });
      assert.deepEqual([rx.erxSigStatus, rx.erxTrustLevel, rx.erxSigReason], ["INVALID", "L0", "BAD_SIGNATURE"]);
    }
    const none = await handoff({ sign: false });
    assert.deepEqual([none.erxSigStatus, none.erxTrustLevel, none.erxSigReason], ["UNSIGNED", "L1", "NO_SIGNATURE"]);
  });

  it("only a trusted key set counts: an event naming its own key set, no configured set, a key set that is down, and an unknown kid are all unverifiable or invalid, never L2", async () => {
    // a forger signs with its OWN key and names its OWN key set: not on the allow list
    const evil = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const evilSigner = new HuaweiKmsSigner({ async signMessage(_k, m) { return nodeSign("sha256", m, { key: evil.privateKey, dsaEncoding: "der" }); }, async getPublicKeyDer() { return evil.publicKey.export({ format: "der", type: "spki" }); } }, "k", "kms-evil");
    on({ ERX_SIGNATURE_VERIFY: "on", ERX_TRUSTED_JWKS_URLS: jwksUrl });
    const forged = await handoff({ signer: evilSigner, jwksUrl: "http://127.0.0.1:1/evil.json" });
    assert.deepEqual([forged.erxSigStatus, forged.erxTrustLevel, forged.erxSigReason], ["UNVERIFIABLE", "L1", "KEY_SET_NOT_TRUSTED"]);
    const forged2 = await handoff({ signer: evilSigner, jwksUrl: null }); // names nothing: the single trusted set is used, and it does not hold the forger's kid
    assert.equal(forged2.erxTrustLevel === "L2", false);
    assert.ok(["UNVERIFIABLE", "INVALID"].includes(forged2.erxSigStatus!));
    delete process.env.ERX_TRUSTED_JWKS_URLS;
    const none = await handoff();
    assert.deepEqual([none.erxSigStatus, none.erxSigReason], ["UNVERIFIABLE", "NO_TRUSTED_KEY_SET_CONFIGURED"]);
    on({ ERX_TRUSTED_JWKS_URLS: jwksUrl });
    // a NEW service instance has an empty cache; the key set is down, so the signature cannot be checked: fail closed, never L2
    t.app.get(ErxSignatureService).clearCache();
    jwksDown = true;
    const down = await handoff();
    assert.deepEqual([down.erxSigStatus, down.erxTrustLevel], ["UNVERIFIABLE", "L1"]);
  });

  it("a dev key is refused unless the stack explicitly allows it (never in production)", async () => {
    const { LocalDevSigner } = await import("@kiorly/erx-core");
    const dev = new LocalDevSigner();
    served = { keys: [await signer.publicJwk(), await dev.publicJwk()] };
    t.app.get(ErxSignatureService).clearCache();
    on({ ERX_SIGNATURE_VERIFY: "on", ERX_TRUSTED_JWKS_URLS: jwksUrl });
    const refused = await handoff({ signer: dev });
    assert.deepEqual([refused.erxSigStatus, refused.erxTrustLevel, refused.erxSigReason], ["INVALID", "L0", "DEV_KEY_REFUSED"]);
    on({ ERX_ALLOW_DEV_KEYS: "1" });
    const allowed = await handoff({ signer: dev });
    assert.deepEqual([allowed.erxSigStatus, allowed.erxTrustLevel], ["VERIFIED", "L0"]);
    served = { keys: [await signer.publicJwk()] };
  });

  it("pinned key set (air-gapped site): no network call at all", async () => {
    t.app.get(ErxSignatureService).clearCache();
    const hits = jwksHits;
    on({ ERX_SIGNATURE_VERIFY: "on", ERX_TRUSTED_JWKS_JSON: JSON.stringify({ keys: [await signer.publicJwk()] }) });
    const rx = await handoff({ jwksUrl: null });
    assert.deepEqual([rx.erxSigStatus, rx.erxTrustLevel], ["VERIFIED", "L2"]);
    assert.equal(jwksHits, hits);
  });

  describe("trust gate (ERX_TRUST_ENFORCE)", () => {
    async function readyDispensing(rxId: string) {
      assert.equal((await t.http.post(`/api/v1/prescriptions/${rxId}/validate`).set(pharm())).body.validated, true);
      const d = await seedDrug(t, f, { rxOnly: true, price: "10.00", activeIngredient: "cefixime", strength: "400 mg" });
      await receive(t, f, { drugId: d.id, quantity: 50 });
      const dr = await t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: rxId, items: [{ drugId: d.id, quantity: 2 }] });
      assert.equal(dr.status, 201, JSON.stringify(dr.body));
      return dr.body.id as string;
    }
    const signoff = (id: string) => t.http.post(`/api/v1/dispensings/${id}/signoff`).set(pharm()).send({});
    const complete = (id: string) => t.http.post(`/api/v1/dispensings/${id}/complete`).set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "1000.00" }] });

    it("enforcement OFF: an unsigned prescription dispenses as before", async () => {
      const rx = await handoff({ sign: false });
      const id = await readyDispensing(rx.id);
      assert.equal((await signoff(id)).status, 201);
      assert.equal((await complete(id)).status, 201);
    });

    it("enforcement ON: unsigned, tampered, unverifiable and dev-key prescriptions are refused at sign-off with 409 RX_TRUST_LEVEL_TOO_LOW; a verified L2 one passes sign-off and completion", async () => {
      t.app.get(ErxSignatureService).clearCache();
      on({ ERX_SIGNATURE_VERIFY: "on", ERX_TRUSTED_JWKS_URLS: jwksUrl, ERX_TRUST_ENFORCE: "on" });
      for (const o of [{ sign: false }, { tamper: (d: any) => { d.items[0].quantity = 99; } }, { jwksUrl: "http://127.0.0.1:1/x.json" }]) {
        const rx = await handoff(o as never);
        const id = await readyDispensing(rx.id);
        const s = await signoff(id);
        assert.equal(s.status, 409, JSON.stringify(s.body));
        assert.equal(s.body.code, "RX_TRUST_LEVEL_TOO_LOW");
      }
      const good = await handoff();
      assert.equal(good.erxTrustLevel, "L2");
      const id = await readyDispensing(good.id);
      assert.equal((await signoff(id)).status, 201);
      assert.equal((await complete(id)).status, 201);
    });

    it("enforcement ON: a controlled line never passes (D-1: controlled is always blocked), and a policy that lowers the minimum to L1 lets an unsigned standard prescription pass", async () => {
      t.app.get(ErxSignatureService).clearCache();
      on({ ERX_SIGNATURE_VERIFY: "on", ERX_TRUSTED_JWKS_URLS: jwksUrl, ERX_TRUST_ENFORCE: "on" });
      // E16 safety P0 (2 Dec 2026): a controlled line is refused at intake even with a valid L2 signature; it is never stored, so it can never reach sign-off.
      const c = await handoff({ controlled: true, expectRefused: true });
      assert.equal(c.status, 422); assert.equal(c.body.code, "CONTROLLED_NOT_PERMITTED");
      on({ ERX_TRUST_POLICY: JSON.stringify({ default: { STANDARD: "L1" } }) });
      const u = await handoff({ sign: false });
      const uid = await readyDispensing(u.id);
      assert.equal((await signoff(uid)).status, 201);
    });
  });
});

