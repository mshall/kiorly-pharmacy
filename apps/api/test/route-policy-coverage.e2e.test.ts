import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { DiscoveryService, MetadataScanner, Reflector, ModulesContainer } from "@nestjs/core";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { routePolicy } from "@kiorly/engines/testkit";
import { IS_PUBLIC, REQUIRES_PERM } from "../src/auth/decorators";
import { bootApp, type TestApp } from "./helpers";

/**
 * E02 default-deny at the route level: every HTTP handler is either explicitly @Public (own authentication) or demands @Perm(...). Handlers that
 * only need a signed-in user must be on the reviewed list below, so a new route can never silently become "any logged-in user may call it".
 * The audit is @kiorly/engines/testkit routePolicy (with its Nest adapter, framework symbols injected); this file keeps only the reviewed list.
 */
const AUTH_ONLY = new Set<string>([
  // PINNED snapshot of the handlers that today need only a signed-in user (self-service, mobile device and inbox, setup wizard, growth links, flag view).
  // Pinning is the control: a NEW route cannot join this list by accident. Their internal role checks (e.g. growth statements are owner/manager/chain-ops
  // in the service) were not re-audited by this test; E02 parity here covers the permission table and the route inventory, not those service checks.
  "AuthController.me",
  "FlagsController.effective",
  "GrowthMobileController.commissionRate",
  "GrowthMobileController.commissionStatement",
  "GrowthMobileController.create",
  "GrowthMobileController.links",
  "GrowthMobileController.overview",
  "GrowthMobileController.qr",
  "GrowthMobileController.update",
  "MePreferencesController.get",
  "MePreferencesController.put",
  "MobileController.ack",
  "MobileController.alertList",
  "MobileController.bootstrap",
  "MobileController.inbox",
  "MobileController.list",
  "MobileController.pushToken",
  "MobileController.read",
  "MobileController.readAll",
  "MobileController.register",
  "MobileController.revoke",
  "MobileController.test",
  "MobileController.upgradeRequest",
  "MobilePharmacyController.search",
  "ProviderLinksController.access",
  "ProviderLinksController.commissionRate",
  "ProviderLinksController.commissionStatement",
  "ProviderLinksController.commissionStatementCsv",
  "ProviderLinksController.commissionStatementPrint",
  "ProviderLinksController.create",
  "ProviderLinksController.list",
  "ProviderLinksController.performance",
  "ProviderLinksController.poster",
  "ProviderLinksController.qrPng",
  "ProviderLinksController.qrSvg",
  "ProviderLinksController.recommendations",
  "ProviderLinksController.summary",
  "ProviderLinksController.update",
  "SetupController.dismiss",
  "SetupController.get",
  "SetupController.step",
]);

describe("E02 route policy coverage (default deny)", () => {
  let t: TestApp;
  before(async () => { t = await bootApp(); });
  after(async () => { await t.close(); });

  it("every route is @Public, @Perm-protected or on the reviewed signed-in-only list", () => {
    const routes = routePolicy.collectNestRoutes({ DiscoveryService, MetadataScanner, Reflector, ModulesContainer, METHOD_METADATA, PATH_METADATA } as never, t.app as never, { IS_PUBLIC, REQUIRES_PERM });
    const r = routePolicy.auditRoutePolicies(routes, AUTH_ONLY);
    console.log(`E02 routes=${r.total} public=${r.publicRoutes} perm=${r.permRoutes} signed-in-only=${r.signedInOnly.length}`);
    assert.ok(r.total > 300);
    assert.deepEqual(r.unreviewed, [], `routes with neither @Public nor @Perm (add @Perm, or review and list them):\n${r.unreviewed.join("\n")}`);
    assert.deepEqual(r.staleReviewed, [], `reviewed handlers that no longer exist (prune the list):\n${r.staleReviewed.join("\n")}`);
  });
});
