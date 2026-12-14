import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assemblePharmacyBillingReadSnapshot,
  projectPharmacySubscription,
  type PharmacyOrgBillingFact,
} from "./billing-projection.core";

const asOf = new Date("2026-12-14T12:00:00.000Z");

function fact(over: Partial<PharmacyOrgBillingFact> = {}): PharmacyOrgBillingFact {
  return {
    orgId: "org_1",
    externalOrgId: "kx_org_1",
    subscriptionId: "sub_1",
    status: "ACTIVE",
    interval: "MONTHLY",
    edition: "PRO",
    marketCode: "EG",
    currentPeriodStart: "2026-12-01T00:00:00.000Z",
    currentPeriodEnd: "2027-01-01T00:00:00.000Z",
    autoRenew: true,
    downgradedToLiteAt: null,
    planPriceAmount: "999.00",
    planPriceCurrency: "EGP",
    planPriceVersion: 1,
    invoiceRefs: ["PH-1"],
    ...over,
  };
}

describe("FINAL-017 Pharmacy billing projection core", () => {
  it("projects authoritative per-org rows (not overview estimate)", () => {
    const row = projectPharmacySubscription(fact(), asOf);
    assert.equal(row.vertical, "PHARMACY");
    assert.equal(row.revenueKind, "contracted_authoritative");
    assert.equal(row.authority, "authoritative");
    assert.equal(row.contractedRecurringMinor, 99900);
    assert.equal(row.renewalAt, "2027-01-01T00:00:00.000Z");
    assert.equal(row.canonicalOrgId, "kx_org_1");
  });

  it("keeps contractedRecurringMinor null without active price (never 0)", () => {
    const row = projectPharmacySubscription(fact({ planPriceAmount: null, planPriceCurrency: null }), asOf);
    assert.equal(row.contractedRecurringMinor, null);
    assert.equal(row.reasonCode, "NO_ACTIVE_PLAN_PRICE");
    assert.equal(row.revenueKind, "unavailable");
  });

  it("aggregates paid contracted MRR; empty market is measured zero", () => {
    const snap = assemblePharmacyBillingReadSnapshot({
      market: "EG",
      asOf,
      facts: [
        fact(),
        fact({
          orgId: "org_2",
          externalOrgId: null,
          subscriptionId: "sub_2",
          status: "PAST_DUE",
          planPriceAmount: "100.00",
        }),
      ],
    });
    assert.equal(snap.aggregates.paidSubscriptionCount, 2);
    assert.equal(snap.aggregates.contractedAuthoritativeMrrMinor, 99900 + 10000);
    assert.equal(snap.guards.overviewRemainsEstimatedOnly, true);
    assert.equal(
      assemblePharmacyBillingReadSnapshot({ market: "EG", asOf, facts: [] }).aggregates
        .contractedAuthoritativeMrrMinor,
      0,
    );
  });
});
