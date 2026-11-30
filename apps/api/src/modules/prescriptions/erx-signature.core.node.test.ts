import assert from "node:assert/strict";
import { generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { describe, it } from "node:test";
import { HuaweiKmsSigner, detachJws, handoffContentDigest, signRxStatement } from "@kiorex/erx-core";
import { chooseKeySet, devKeysAllowed, gateTrust, judgeSignature, pinnedJwks, sigEnvEnabled, trustedJwksUrls } from "./erx-signature.core";

const kp = generateKeyPairSync("ec", { namedCurve: "P-256" });
const signer = new HuaweiKmsSigner({ signMessage: async (_k, m) => nodeSign("sha256", m, { key: kp.privateKey, dsaEncoding: "der" }), getPublicKeyDer: async () => kp.publicKey.export({ format: "der", type: "spki" }) }, "k", "kms-u1");
const base = () => ({ prescriptionId: "enc1", clinicId: "c1", issuedAt: "2026-11-30T10:00:00.000Z", validUntil: "2026-12-14T10:00:00.000Z", prescriber: { id: "u", name: "Dr A" }, items: [{ activeIngredient: "x", quantity: 2 }] } as Record<string, any>);
async function signed(d = base()) {
  const content = handoffContentDigest(d);
  const jws = await signRxStatement(signer, { v: 1, rxId: d.prescriptionId, version: 1, issuer: d.clinicId, digestSha256: "a".repeat(64), signedAt: d.issuedAt, contentSha256: content });
  return { ...d, signature: { jws: detachJws(jws), kid: signer.kid, alg: "ES256", digestSha256: "a".repeat(64), contentSha256: content, version: 1, issuer: d.clinicId, signedAt: d.issuedAt } };
}

describe("eRx signature rules (pure)", () => {
  it("flags default off; urls parsed; pinned set tolerant of junk", () => {
    assert.equal(sigEnvEnabled({}), false); assert.equal(sigEnvEnabled({ ERX_SIGNATURE_VERIFY: "on" }), true);
    assert.deepEqual(trustedJwksUrls({ ERX_TRUSTED_JWKS_URLS: " https://a/x , ,https://b/y" }), ["https://a/x", "https://b/y"]);
    assert.equal(pinnedJwks({ ERX_TRUSTED_JWKS_JSON: "{not json" }), null);
    assert.equal(devKeysAllowed({ ERX_ALLOW_DEV_KEYS: "1", NODE_ENV: "production" }), false);
    assert.equal(devKeysAllowed({ ERX_ALLOW_DEV_KEYS: "1", NODE_ENV: "test" }), true);
  });
  it("key set choice: pinned wins, the event's URL only counts when allow-listed, one trusted set is used when none is named", () => {
    assert.deepEqual(chooseKeySet({ jwksUrl: "https://evil" }, { ERX_TRUSTED_JWKS_JSON: '{"keys":[]}' }), { kind: "PINNED" });
    assert.deepEqual(chooseKeySet({ jwksUrl: "https://evil" }, { ERX_TRUSTED_JWKS_URLS: "https://good" }), { kind: "NONE", reason: "KEY_SET_NOT_TRUSTED" });
    assert.deepEqual(chooseKeySet({ jwksUrl: "https://good" }, { ERX_TRUSTED_JWKS_URLS: "https://good" }), { kind: "URL", url: "https://good" });
    assert.deepEqual(chooseKeySet({}, { ERX_TRUSTED_JWKS_URLS: "https://good" }), { kind: "URL", url: "https://good" });
    assert.deepEqual(chooseKeySet({}, { ERX_TRUSTED_JWKS_URLS: "https://a,https://b" }), { kind: "NONE", reason: "KEY_SET_NOT_NAMED" });
    assert.deepEqual(chooseKeySet({}, {}), { kind: "NONE", reason: "NO_TRUSTED_KEY_SET_CONFIGURED" });
  });
  it("judge: verified L2; tampered content INVALID; wrong issuer INVALID; no signature UNSIGNED L1; no key set UNVERIFIABLE; bad alg INVALID", async () => {
    const jwks = { keys: [await signer.publicJwk()] };
    const d = await signed();
    assert.deepEqual(judgeSignature(d, jwks, {}), { status: "VERIFIED", trustLevel: "L2", kid: "kms-u1", reason: null });
    assert.equal(judgeSignature({ ...d, items: [{ activeIngredient: "x", quantity: 3 }] }, jwks, {}).status, "INVALID");
    assert.equal(judgeSignature({ ...d, clinicId: "c2" }, jwks, {}).status, "INVALID");
    assert.deepEqual(judgeSignature(base(), jwks, {}), { status: "UNSIGNED", trustLevel: "L1", kid: null, reason: "NO_SIGNATURE" });
    assert.equal(judgeSignature(d, null, {}).status, "UNVERIFIABLE");
    assert.equal(judgeSignature({ ...d, signature: { ...d.signature, alg: "none" } }, jwks, {}).reason, "BAD_ALGORITHM");
    assert.equal(judgeSignature({ ...d, signature: { ...d.signature, kid: "other" } }, jwks, {}).kid, "kms-u1", "the key id comes from the signed header, not from the sender's claim");
  });
  it("gate: off allows; on follows the policy, unknown or missing level is L1, controlled never", () => {
    assert.deepEqual(gateTrust({ enforced: false, hasControlledLine: true, storedLevel: null }), { allow: true });
    assert.equal(gateTrust({ enforced: true, hasControlledLine: false, storedLevel: "L2" }).allow, true);
    assert.equal(gateTrust({ enforced: true, hasControlledLine: false, storedLevel: null }).allow, false);
    assert.equal(gateTrust({ enforced: true, hasControlledLine: false, storedLevel: "L0" }).allow, false);
    assert.equal(gateTrust({ enforced: true, hasControlledLine: true, storedLevel: "L4" }).allow, false);
    assert.equal(gateTrust({ enforced: true, hasControlledLine: false, storedLevel: null, policy: { default: { STANDARD: "L1" } } }).allow, true);
    assert.equal(gateTrust({ enforced: true, hasControlledLine: false, storedLevel: "L2", policy: "garbage" }).allow, true);
  });
});
