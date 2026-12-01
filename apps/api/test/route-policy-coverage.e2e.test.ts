import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { DiscoveryService, MetadataScanner, Reflector, ModulesContainer } from "@nestjs/core";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { IS_PUBLIC, REQUIRES_PERM } from "../src/auth/decorators";
import { bootApp, type TestApp } from "./helpers";

/**
 * E02 default-deny at the route level: every HTTP handler is either explicitly @Public (own authentication) or demands @Perm(...). Handlers that
 * only need a signed-in user must be on the reviewed list below, so a new route can never silently become "any logged-in user may call it".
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
    const reflector = t.app.get(Reflector), scanner = new MetadataScanner();
    const found: string[] = []; let total = 0, pub = 0, perm = 0;
    for (const w of new DiscoveryService(t.app.get(ModulesContainer)).getControllers()) {
      const inst = w.instance as Record<string, unknown> | null; const cls = w.metatype; if (!inst || !cls) continue;
      const base = String(Reflect.getMetadata(PATH_METADATA, cls) ?? "");
      for (const name of scanner.getAllMethodNames(Object.getPrototypeOf(inst))) {
        const fn = (inst as Record<string, (...a: unknown[]) => unknown>)[name]!;
        if (Reflect.getMetadata(METHOD_METADATA, fn) === undefined) continue;
        total++;
        const isPublic = reflector.getAllAndOverride<boolean>(IS_PUBLIC, [fn, cls]);
        const need = reflector.getAllAndOverride<string[] | undefined>(REQUIRES_PERM, [fn, cls]);
        if (isPublic) pub++; else if (need?.length) perm++; else found.push(`${cls.name}.${name} [${base}/${String(Reflect.getMetadata(PATH_METADATA, fn))}]`);
      }
    }
    console.log(`E02 routes=${total} public=${pub} perm=${perm} signed-in-only=${found.length}`);
    assert.ok(total > 300);
    const unreviewed = found.filter((x) => !AUTH_ONLY.has(x.split(" ")[0]!));
    assert.deepEqual(unreviewed, [], `routes with neither @Public nor @Perm (add @Perm, or review and list them):\n${unreviewed.join("\n")}`);
  });
});
