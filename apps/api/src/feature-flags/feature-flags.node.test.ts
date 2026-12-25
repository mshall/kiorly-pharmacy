import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { FeatureFlagsService } from "./feature-flags.service";
import { FLAG_DEFINITIONS } from "./feature-flag-keys";
import { SafetyControlNotAFlagError, SAFETY_CONTROL_IDS } from "./safety-controls";
import { CONTROL_PLANE_PRODUCT_KEY_HEADER, signSnapshot } from "@kiorly/contracts";
import { signSnapshotRequest } from "./flag-snapshot";

const signed = (flags: object[], secret = "s") => { const b = snap(flags); return { ...b, signature: signSnapshot(secret, b as never) }; };
const snap = (flags: object[]) => ({ product: "kiorly-pharmacy", version: 1, generatedAt: new Date().toISOString(), flags: flags as never });

describe("feature flag evaluator (stub)", () => {
  it("defaults every flag ON when no snapshot is loaded", () => {
    const s = new FeatureFlagsService();
    for (const f of FLAG_DEFINITIONS) assert.equal(s.isEnabled(f.key), !f.launchLocked, f.key); // launch-locked flags (e.g. pharmacy.inbound_inbox, E46) stay OFF until gate evidence
  });

  it("global OFF reports scope and dependents go OFF with scope dependency", () => {
    const s = new FeatureFlagsService();
    s.setSnapshot(snap([{ key: "pharmacy.module", values: { global: "OFF" } }]));
    assert.deepEqual({ ...s.evaluate("pharmacy.module"), reason: undefined }, { key: "pharmacy.module", enabled: false, scope: "global", reason: undefined });
    assert.equal(s.evaluate("pharmacy.kiorly_orders").scope, "dependency");
  });

  it("market and org OFF only affect that context", () => {
    const s = new FeatureFlagsService();
    s.setSnapshot(snap([{ key: "pharmacy.kiorly_orders", values: { markets: { EG: "OFF" }, orgs: { o1: "OFF" } } }]));
    assert.equal(s.evaluate("pharmacy.kiorly_orders", { market: "EG" }).scope, "market");
    assert.equal(s.evaluate("pharmacy.kiorly_orders", { orgId: "o1" }).scope, "org");
    assert.equal(s.isEnabled("pharmacy.kiorly_orders", { market: "SA", orgId: "o2" }), true);
  });

  it("launch-locked flag is OFF without gate evidence, ON with it", () => {
    const s = new FeatureFlagsService();
    s.setSnapshot(snap([{ key: "pharmacy.kiorly_orders", launchLocked: true, gateSatisfied: false }]));
    assert.equal(s.evaluate("pharmacy.kiorly_orders").scope, "launch-locked");
    s.setSnapshot(snap([{ key: "pharmacy.kiorly_orders", launchLocked: true, gateSatisfied: true }]));
    assert.equal(s.isEnabled("pharmacy.kiorly_orders"), true);
  });

  it("safety controls can never be evaluated as flags (ADR-025)", () => {
    const s = new FeatureFlagsService();
    for (const id of SAFETY_CONTROL_IDS) assert.throws(() => s.evaluate(id), SafetyControlNotAFlagError);
    assert.throws(() => s.evaluate("safety.anything"), SafetyControlNotAFlagError);
  });

  it("no flag key collides with a safety control", () => {
    for (const f of FLAG_DEFINITIONS) assert.ok(!SAFETY_CONTROL_IDS.includes(f.key) && !f.key.startsWith("safety."));
  });

  it("refresh keeps last good snapshot on failure and honours 304", async () => {
    process.env.KIORLY_FLAGS_URL = "http://localhost:4000/api/v1/control/v1/flags/snapshot";
    process.env.KIORLY_PRODUCT_KEY = "k";
    process.env.KIORLY_PRODUCT_SECRET = "s";
    const s = new FeatureFlagsService();
    const ok = await s.refresh((async () => new Response(JSON.stringify(signed([])), { status: 200, headers: { etag: '"v1"' } })) as typeof fetch);
    assert.equal(ok, "updated");
    let sentEtag: string | null = null;
    const nm = await s.refresh((async (_u: unknown, init?: RequestInit) => { const h = init?.headers as Record<string, string>; sentEtag = h[Object.keys(h).find((k) => k.toLowerCase() === "if-none-match") ?? ""] ?? null; return new Response(null, { status: 304 }); }) as typeof fetch);
    assert.equal(nm, "not-modified");
    assert.equal(sentEtag, '"v1"');
    const bad = await s.refresh((async () => { throw new Error("down"); }) as typeof fetch);
    assert.equal(bad, "failed");
    assert.equal(s.getSnapshotVersion(), 1);
  });

  it("control-plane request is signed with the product key header and never carries the secret", () => {
    const h = signSnapshotRequest("ff_k", "s3cret", "/api/v1/control/v1/flags/snapshot", 1_700_000_000_000, "n1");
    assert.equal(h[CONTROL_PLANE_PRODUCT_KEY_HEADER], "ff_k");
    assert.match(h["X-Kiorly-Signature"]!, /^[A-Za-z0-9_-]+$/);
    assert.ok(!JSON.stringify(h).includes("s3cret"));
    assert.deepEqual(h, signSnapshotRequest("ff_k", "s3cret", "/api/v1/control/v1/flags/snapshot", 1_700_000_000_000, "n1"));
  });

  it("plan entitlement false turns the flag OFF with scope entitlement", () => {
    const s = new FeatureFlagsService();
    assert.deepEqual(s.evaluate("pharmacy.forecasting", { entitled: false }), { key: "pharmacy.forecasting", enabled: false, scope: "entitlement", reason: "not_entitled" });
  });
});

describe("Kiorly flag aliases", () => {
  it("pharmacy.kiorly_orders resolves to the stored key and reports it", () => {
    const s = new FeatureFlagsService();
    s.setSnapshot({ ...snap([{ key: "pharmacy.kiorly_orders", values: { orgs: { o1: "OFF" } } }]) });
    const d = s.evaluate("pharmacy.kiorly_orders", { orgId: "o1" });
    assert.equal(d.enabled, false);
    assert.equal(d.key, "pharmacy.kiorly_orders", "the OFF body keeps the stored key");
    assert.equal(s.isEnabled("pharmacy.kiorly_orders", { orgId: "o2" }), true);
  });
});
