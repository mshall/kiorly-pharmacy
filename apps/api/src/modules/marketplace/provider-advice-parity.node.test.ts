import { OPERATING_MODE_MARKETPLACE, OPERATING_MODE_STANDALONE } from "../../common/contract-wire";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { providerOnboarding } from "@kiorly/engines";
import { pharmacyProviderAdvice } from "./kiorly-connect.logic";

/** The removed local adapter (provider-policy-advice.ts before OB-26), kept here only as the parity reference. */
function legacyAdvice(input: {
  marketCode?: string | null;
  connectStatus: string;
  agreementsSigned?: boolean;
  licenceDocument?: boolean;
}) {
  const pack = providerOnboarding.EGYPT_POLICY_PACK_V1;
  const marketplaceIntent = ["REQUESTED", "CHANGES_REQUESTED", "APPROVED", "PAUSED", "LIVE"].includes(input.connectStatus.toUpperCase());
  const operatingMode: providerOnboarding.OperatingMode = marketplaceIntent ? OPERATING_MODE_MARKETPLACE : OPERATING_MODE_STANDALONE;
  const organizationType: providerOnboarding.OrganizationType = "SINGLE_BRANCH";
  const req = providerOnboarding.requirementsFor(pack, { verticals: ["PHARMACY"], organizationType, operatingMode });
  const draft = providerOnboarding.seedRequiredTasks(
    {
      applicationId: "pharmacy-connect",
      countryCode: (input.marketCode ?? "EG").toUpperCase().slice(0, 2) || "EG",
      verticals: ["PHARMACY"],
      organizationType,
      operatingMode,
      status: "CONFIGURATION_IN_PROGRESS",
      verificationMode: "FIXTURE",
      tasks: input.licenceDocument ? { pharmacy_licence: "SUBMITTED", eda_pharmacy: "SUBMITTED" } : {},
      riskSignals: [],
      agreementsSigned: Boolean(input.agreementsSigned),
      subscriptionReady: true,
      payReady: false,
      workspaceProvisioned: true,
      marketplaceEligible: marketplaceIntent,
      policyVersion: pack.version,
    },
    pack,
  );
  const risk = providerOnboarding.assessRisk(draft, pack);
  return {
    policyVersion: pack.version,
    countryCode: pack.countryCode,
    vertical: "PHARMACY" as const,
    operatingMode,
    organizationType,
    documents: req.documents.map((d) => ({ key: d.key, kind: d.kind, required: d.required })),
    credentials: req.credentials.map((c) => ({ key: c.key, kind: c.kind, required: c.required, ...(c.registry ? { registry: c.registry } : {}) })),
    activationGates: providerOnboarding.activationGates(draft, risk),
    risk,
    straightThroughEligible: providerOnboarding.straightThroughEligible(draft, pack),
    productionVerificationRequired: true as const,
    governmentRegistryIntegration: "AWAITING_HUMAN_CONFIRMATION" as const,
  };
}

const byKey = <T extends { key: string }>(xs: T[]) => [...xs].sort((x, y) => x.key.localeCompare(y.key));
const STATUSES = ["NOT_CONNECTED", "DRAFT", "REQUESTED", "CHANGES_REQUESTED", "APPROVED", "PAUSED", "LIVE", "REJECTED"];

describe("OB-26 parity: engines adviceFor gives the Pharmacy the same advice as the removed adapter", () => {
  it("same mode, organisation, documents, gates, risk and straight-through for every connect status, agreement and licence state (EG)", () => {
    for (const connectStatus of STATUSES) for (const agreementsSigned of [false, true]) for (const licenceDocument of [false, true]) {
      const i = { marketCode: "EG", connectStatus, agreementsSigned, licenceDocument };
      const a = legacyAdvice(i), b = pharmacyProviderAdvice(i)!;
      const at = JSON.stringify(i);
      assert.match(b.policyVersion, /^EG\/.*@\d+\.\d+\.\d+/, at); // the version now names the resolved Egypt layers (was the single pack id)
      assert.equal(b.countryCode, a.countryCode, at); assert.equal(b.vertical, a.vertical, at);
      assert.equal(b.operatingMode, a.operatingMode, at); assert.equal(b.organizationType, a.organizationType, at);
      assert.deepEqual(byKey(b.documents), byKey(a.documents), at); // same set (the layered pack lists them in another order)
      assert.deepEqual(b.activationGates, a.activationGates, at);
      assert.deepEqual(b.risk, a.risk, at);
      assert.equal(b.straightThroughEligible, a.straightThroughEligible, at);
      assert.equal(b.productionVerificationRequired, true); assert.equal(b.governmentRegistryIntegration, a.governmentRegistryIntegration, at);
      // identical credentials (the pharmacists_syndicate credential, N-5, comes from the engines 0.14.0 policy pack for both)
      assert.deepEqual(byKey(b.credentials), byKey(a.credentials), at);
    }
  });
});
