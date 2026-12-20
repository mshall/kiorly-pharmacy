import { OPERATING_MODE_MARKETPLACE, OPERATING_MODE_STANDALONE } from "../../common/contract-wire";
import { providerOnboarding, providerPolicyPacks } from "@kiorly/engines";
import type { ConnectStatus, ConnectStep, StepStatus } from "./kiorly-connect.core";

type ProviderPolicyAdvice = providerOnboarding.ProviderPolicyAdvice;

/** Kiorly Pharmacy: step checklist computed from real state (pure). */
export interface PharmacyConnectFacts {
  status: ConnectStatus;
  subscriptionStatus: string;
  optedInBranches: number;
  pricedItems: number;
  /** opted-in branches missing opening hours or a map pin */
  branchesMissingHours: number;
  branchesMissingLicenceNo: number;
  licenceDocument: boolean;
  payoutLabel: boolean;
  termsAccepted: boolean;
  liveOnKiorly: boolean;
}

/** Document keys Pharmacy Connect can satisfy locally (everything else is Kiorly-held / optional). */
const PRODUCT_LICENCE_DOC_KEYS = new Set(["pharmacy_licence", "facility_licence"]);
const PRODUCT_PAYOUT_DOC_KEYS = new Set(["bank_proof"]);

/**
 * OB-26: Connect setup plan driven by the shared policy pack when advice is present.
 * Product-held requirements (licence upload, payout label, terms) stay mandatory and map to pack document keys.
 * Registry credentials Kiorly verifies are listed as optional steps so they never block canRequest.
 */
export function computePharmacySteps(f: PharmacyConnectFacts, advice: ProviderPolicyAdvice | null = null): ConnectStep[] {
  const reqDocs = (advice?.documents ?? []).filter((d) => d.required);
  const reqCreds = (advice?.credentials ?? []).filter((c) => c.required);
  const licenceFromPack = !advice || reqDocs.some((d) => PRODUCT_LICENCE_DOC_KEYS.has(d.key) || d.kind === "PHARMACY_LICENCE" || d.kind === "FACILITY_LICENCE");
  const payoutFromPack = !advice || reqDocs.some((d) => PRODUCT_PAYOUT_DOC_KEYS.has(d.key) || d.kind === "BANK_OWNERSHIP");

  const s: ConnectStep[] = [];
  const sub = f.subscriptionStatus;
  s.push({ key: "subscription", status: sub === "ACTIVE" || sub === "TRIAL" ? "done" : "blocked", link: "/settings", detail: { subscription: sub } });
  s.push({ key: "branch_optin", status: f.optedInBranches > 0 ? "done" : "action_needed", link: "/orders", detail: { branches: f.optedInBranches } });
  s.push({ key: "catalogue", status: f.pricedItems > 0 ? "done" : "action_needed", link: "/catalogue", detail: { priced: f.pricedItems } });
  s.push({ key: "hours_delivery", status: f.optedInBranches > 0 && f.branchesMissingHours === 0 ? "done" : "action_needed", link: "/orders", detail: { missing: f.branchesMissingHours } });

  const licenceDone = !licenceFromPack || (f.optedInBranches > 0 && f.branchesMissingLicenceNo === 0 && f.licenceDocument);
  s.push({
    key: "licence",
    status: licenceDone ? "done" : "action_needed",
    link: "/settings",
    detail: {
      branchesMissingLicenceNo: f.branchesMissingLicenceNo,
      document: f.licenceDocument,
      ...(advice
        ? {
            policyVersion: advice.policyVersion,
            policyKeys: reqDocs.filter((d) => PRODUCT_LICENCE_DOC_KEYS.has(d.key) || d.kind === "PHARMACY_LICENCE" || d.kind === "FACILITY_LICENCE").map((d) => d.key),
          }
        : {}),
    },
  });

  const payoutDone = !payoutFromPack || f.payoutLabel;
  s.push({
    key: "payout",
    status: payoutDone ? "done" : "action_needed",
    detail: advice ? { policyVersion: advice.policyVersion, policyKeys: reqDocs.filter((d) => PRODUCT_PAYOUT_DOC_KEYS.has(d.key)).map((d) => d.key) } : {},
  });
  s.push({ key: "terms", status: f.termsAccepted ? "done" : "action_needed", detail: {} });

  // Kiorly-held registry credentials from the pack: optional, never block the request.
  if (advice) {
    const afterRequest = ["REQUESTED", "PAUSED", "CHANGES_REQUESTED", "APPROVED"].includes(f.status);
    for (const c of reqCreds) {
      const status: StepStatus = f.status === "APPROVED" ? "done" : afterRequest ? "waiting_kiorly" : "action_needed";
      s.push({
        key: `policy_${c.key}`,
        optional: true,
        status,
        detail: { credentialKey: c.key, kind: c.kind, ...(c.registry ? { registry: c.registry } : {}), policyVersion: advice.policyVersion },
      });
    }
  }

  const prereq = s.filter((x) => !x.optional).every((x) => x.status === "done");
  const requested: StepStatus = f.status === "APPROVED" ? "done" : ["REQUESTED", "PAUSED"].includes(f.status) ? "waiting_kiorly" : prereq ? "action_needed" : "blocked";
  s.push({ key: "request", status: f.status === "CHANGES_REQUESTED" || f.status === "REJECTED" ? (prereq ? "action_needed" : "blocked") : requested, detail: { connectStatus: f.status } });
  s.push({ key: "live", status: f.status === "APPROVED" && f.liveOnKiorly ? "done" : "blocked", detail: {} });
  return s;
}

/**
 * E09 provider-policy advice for Pharmacy Connect through @kiorly/engines providerOnboarding.adviceFor (ADR-109, OB-26). Advice only: it never approves
 * a credential or turns anything LIVE, verification stays FIXTURE (never straight-through), and a market without a policy pack gives no advice (the
 * engine fails closed) instead of borrowing Egypt's.
 */
export function pharmacyProviderAdvice(input: { marketCode?: string | null; connectStatus: string; agreementsSigned?: boolean; licenceDocument?: boolean; payoutLabel?: boolean }) {
  const marketplaceIntent = ["REQUESTED", "CHANGES_REQUESTED", "APPROVED", "PAUSED", "LIVE"].includes(input.connectStatus.toUpperCase());
  try {
    const tasks: Record<string, "SUBMITTED"> = {};
    if (input.licenceDocument) {
      tasks.pharmacy_licence = "SUBMITTED";
      tasks.facility_licence = "SUBMITTED";
      tasks.eda_pharmacy = "SUBMITTED";
    }
    if (input.payoutLabel) tasks.bank_proof = "SUBMITTED";
    return providerOnboarding.adviceFor({
      verticals: ["PHARMACY"], market: input.marketCode ?? "EG", organizationType: "SINGLE_BRANCH",
      operatingMode: marketplaceIntent ? OPERATING_MODE_MARKETPLACE : OPERATING_MODE_STANDALONE, status: "CONFIGURATION_IN_PROGRESS",
      verification: {
        tasks,
        agreementsSigned: Boolean(input.agreementsSigned), subscriptionReady: true, workspaceProvisioned: true, marketplaceEligible: marketplaceIntent,
      },
    });
  } catch (e) {
    if (e instanceof providerPolicyPacks.PolicyPackError && e.code === "UNKNOWN_MARKET") return null;
    throw e;
  }
}
