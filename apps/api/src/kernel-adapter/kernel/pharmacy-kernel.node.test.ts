import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decideEntitlement, orderFee } from "@kiorly/commerce-kernel";
import { DEFAULT_ORDER_FEE_BPS, PHARMACY_CATALOG, orderFeeBps } from "./pharmacy-kernel";

describe("Pharmacy on @kiorly/commerce-kernel", () => {
  it("the edition matrix is unchanged: ranks LITE 0 to ENTERPRISE 3, limits and add-ons as before", () => {
    assert.deepEqual(PHARMACY_CATALOG.plans.map((p) => [p.edition, p.rank, p.maxUsers, p.maxBranches]), [["LITE", 0, 2, 1], ["PRO", 1, 5, null], ["CHAIN", 2, null, null], ["ENTERPRISE", 3, null, null]]);
    assert.deepEqual(PHARMACY_CATALOG.get("PRO").addOns, ["insurer_claims"]);
    assert.equal(PHARMACY_CATALOG.relation("PRO", "LITE"), "DOWNGRADE");
    assert.equal(PHARMACY_CATALOG.relation("PRO", "CHAIN"), "UPGRADE");
  });
  it("entitlements: plan, bought add-on only where the plan offers it, SUSPENDED gives nothing, Lite read-only grace", () => {
    const now = new Date("2026-12-04T00:00:00Z");
    const d = (s: Parameters<typeof decideEntitlement>[1], c: Parameters<typeof decideEntitlement<"purchasing" | "insurer_claims" | "transfers">>[2], ro = false) => decideEntitlement(PHARMACY_CATALOG as never, s, c, { readOnlyRequest: ro, now }).allowed;
    assert.equal(d({ edition: "PRO", status: "ACTIVE" }, "purchasing"), true);
    assert.equal(d({ edition: "PRO", status: "ACTIVE" }, "insurer_claims"), false);
    assert.equal(d({ edition: "PRO", status: "ACTIVE", addOns: ["insurer_claims"] }, "insurer_claims"), true);
    assert.equal(d({ edition: "LITE", status: "ACTIVE", addOns: ["insurer_claims"] }, "insurer_claims"), false);
    assert.equal(d({ edition: "CHAIN", status: "SUSPENDED" }, "transfers"), false);
    const grace = { edition: "LITE", status: "ACTIVE", previousEdition: "PRO", liteReadOnlyGraceUntil: new Date("2026-12-10T00:00:00Z") };
    assert.equal(d(grace, "purchasing", true), true);
    assert.equal(d(grace, "purchasing", false), false);
  });
  it("order fee rate: 4% (400 bps) default NEEDS_HUMAN, decimal env form kept, bad values refused", () => {
    assert.equal(orderFeeBps({}), DEFAULT_ORDER_FEE_BPS);
    assert.equal(orderFeeBps({ KIORLY_ORDER_FEE_RATE: "0.04" }), 400);
    assert.equal(orderFeeBps({ KIORLY_ORDER_FEE_RATE: "0.1234" }), 1234);
    assert.equal(orderFeeBps({ KIORLY_ORDER_FEE_RATE: "1" }), 10_000);
    for (const bad of ["4%", "0.12345", "1.5", "-0.04"]) assert.throws(() => orderFeeBps({ KIORLY_ORDER_FEE_RATE: bad }), /KIORLY_ORDER_FEE_RATE/);
    assert.equal(orderFee(30_000, 400), 1_200, "4% of 300.00 EGP is 12.00");
  });
});
