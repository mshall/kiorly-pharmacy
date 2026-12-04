import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { verifySurveyToken } from "@kiorex/contracts";
import { shortSurveyRef, signSurveyLink } from "./survey-link";

const secret = "s".repeat(40);
const base = { clientKey: "kc_1a2b3c4d", orgRef: "cmx8gqof10048gps36de93g0i", surveyRef: shortSurveyRef(), expiresAt: new Date(Date.now() + 14 * 864e5), locale: "ar" as const, providerRef: "cmx8gqof10048gps36de93g0j" };

describe("S08 survey link within the token limit", () => {
  it("a short Latin name keeps the full name; providerRef travels only when it fits (with 25-character ids it does not: filed under the organisation)", () => {
    const r = signSurveyLink(secret, { ...base, orgName: "Nile Pharmacy" })!;
    assert.equal(r.orgName, "Nile Pharmacy");
    const v = verifySurveyToken(r.token, [secret]);
    assert.ok(v.ok);
    assert.equal((v.ok && (v.claims as { providerRef?: string }).providerRef) || undefined, r.providerRef ? base.providerRef : undefined);
    const short = signSurveyLink(secret, { ...base, orgRef: "org1", clientKey: "kc1", providerRef: "br1", orgName: "Nile Pharmacy" })!;
    assert.equal(short.providerRef, true, "short references leave room for the listing id");
  });
  it("a long Arabic name never fails: shortened at a word, providerRef dropped first when needed (red before: signSurveyToken threw 'too long')", () => {
    const name = "صيدلية الشفاء للأدوية والمستلزمات الطبية بالمعادي الجديدة";
    const r = signSurveyLink(secret, { ...base, orgName: name })!;
    assert.ok(r, "a token is always produced");
    assert.ok(name.startsWith(r.orgName) && r.orgName.length >= 1);
    assert.ok(verifySurveyToken(r.token, [secret]).ok);
    assert.ok(r.token.length <= 256);
  });
  it("short survey references are unique and token-safe", () => {
    const refs = new Set(Array.from({ length: 1000 }, shortSurveyRef));
    assert.equal(refs.size, 1000);
    for (const x of refs) assert.match(x, /^[A-Za-z0-9]{12}$/);
  });
});
