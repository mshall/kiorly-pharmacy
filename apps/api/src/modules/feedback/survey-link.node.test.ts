import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { verifySurveyToken } from "@kiorly/contracts";
import { shortSurveyRef, signSurveyLink } from "./survey-link";

const secret = "s".repeat(40);
const base = { clientKey: "kc_1a2b3c4d", orgRef: "cmx8gqof10048gps36de93g0i", surveyRef: shortSurveyRef(), expiresAt: new Date(Date.now() + 14 * 864e5), locale: "ar" as const, providerRef: "cmx8gqof10048gps36de93g0j" };

describe("S08 survey link (contracts 1.68.0)", () => {
  it("full name and providerRef with cuid ids", () => {
    const r = signSurveyLink(secret, { ...base, orgName: "Nile Pharmacy" })!;
    assert.deepEqual([r.providerRef, r.orgName], [true, "Nile Pharmacy"]);
    const v = verifySurveyToken(r.token, [secret]);
    assert.ok(v.ok && v.claims.orgName === "Nile Pharmacy" && (v.claims as { providerRef?: string }).providerRef === base.providerRef);
  });
  it("a 60-letter Arabic name keeps the whole name and the providerRef (red before 1.68.0: too long)", () => {
    const name = "صيدلية الشفاء للأدوية والمستلزمات الطبية بالمعادي الجديدة ب";
    const r = signSurveyLink(secret, { ...base, orgName: name })!;
    assert.ok(r, "a token is always produced");
    assert.deepEqual([r.providerRef, r.orgName], [true, name.slice(0, 60)]);
    assert.ok(verifySurveyToken(r.token, [secret]).ok);
  });
  it("never throws: an unusable secret gives null so the caller skips the sale", () => {
    assert.equal(signSurveyLink("short", { ...base, orgName: "X" }), null);
  });
});
