import { OPERATING_MODE_MARKETPLACE } from "../../common/contract-wire";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pharmacyProviderAdvice } from "./kiorly-connect.logic";

describe("Pharmacy Connect provider-policy advice (engines providerOnboarding.adviceFor)", () => {
  it("fixture mode never grants marketplace activation or straight-through, and always needs a human decision", () => {
    const p = pharmacyProviderAdvice({ marketCode: "EG", connectStatus: "REQUESTED", agreementsSigned: true, licenceDocument: true })!;
    assert.equal(p.vertical, "PHARMACY");
    assert.equal(p.operatingMode, OPERATING_MODE_MARKETPLACE);
    assert.equal(p.straightThroughEligible, false);
    assert.equal(p.activationGates.marketplaceParticipation, false);
    assert.equal(p.productionVerificationRequired, true);
    assert.equal(p.decisionRequired, true);
    assert.ok(p.credentials.some((c) => c.registry === "EDA"));
  });
  it("pharmacists need the syndicate credential alongside EDA (N-5, counsel review)", () => {
    const keys = pharmacyProviderAdvice({ marketCode: "EG", connectStatus: "NOT_CONNECTED" })!.credentials.map((c) => c.key);
    assert.ok(keys.includes("eda_pharmacy"), keys.join(","));
    assert.ok(keys.includes("pharmacists_syndicate"), keys.join(","));
  });
  it("a market without a policy pack gives no advice (fail closed), never Egypt's", () => {
    assert.equal(pharmacyProviderAdvice({ marketCode: "ZQ", connectStatus: "REQUESTED" }), null);
  });
});
