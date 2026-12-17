import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { contrastWithWhite, isPortalLogoPath, publicProjection, publicQrUrl, publicWebBase, robotsFor, safeReturnUrl, validateSlug, widgetOriginAllowed, type PortalRow } from "./portal-profile.core";

const row = (over: Partial<PortalRow> = {}): PortalRow => ({ slug: "synthetic-pharmacy", status: "PUBLISHED", displayName: "Synthetic Pharmacy", primaryColor: "#1E3A8A", logoAssetPath: null, poweredBy: true, services: [{ name: "Blood pressure check", priceMinor: 5000, currency: "EGP" }], hours: null, directions: null, publicContact: null, allowedWidgetOrigins: [], internalNotes: "secret", customerCount: 9, ...over });

describe("pharmacy portal profile rules (same contract as the Clinic)", () => {
  it("slug rules", () => {
    assert.deepEqual(validateSlug("synthetic-pharmacy"), { ok: true });
    assert.equal((validateSlug("a") as { reason: string }).reason, "FORMAT");
    assert.equal((validateSlug("a--b") as { reason: string }).reason, "DOUBLE_HYPHEN");
    assert.equal((validateSlug("passport") as { reason: string }).reason, "RESERVED");
    assert.equal((validateSlug("shop") as { reason: string }).reason, "RESERVED");
    assert.equal((validateSlug("-bad") as { reason: string }).reason, "FORMAT");
    assert.equal((validateSlug("Upper") as { reason: string }).reason, "FORMAT");
  });
  it("projection is an allow-list and only for PUBLISHED", () => {
    assert.equal(publicProjection(row({ status: "DRAFT" })), null);
    assert.equal(publicProjection(row({ status: "UNPUBLISHED" })), null);
    const p = publicProjection(row())!;
    assert.ok(!JSON.stringify(p).includes("secret")); assert.ok(!("customerCount" in p));
    assert.equal(robotsFor("DRAFT"), "noindex,nofollow"); assert.equal(robotsFor("PUBLISHED"), "index,follow");
  });
  it("low-contrast brand colour falls back", () => {
    assert.ok(contrastWithWhite("#FFFF00") < 4.5);
    assert.equal((publicProjection(row({ primaryColor: "#FFFF00" }))!.brand as { primaryColor: string }).primaryColor, "#4338CA");
  });
  it("return urls, widget origins, logo path and QR carry no personal data", () => {
    assert.equal(safeReturnUrl("https://evil.test/x", ["ph.example"]), "/"); assert.equal(safeReturnUrl("//evil.test", []), "/");
    assert.equal(safeReturnUrl("https://ph.example/a", ["ph.example"]), "https://ph.example/a"); assert.equal(safeReturnUrl("/ok", []), "/ok");
    assert.equal(widgetOriginAllowed("https://a.example", ["https://a.example"]), true); assert.equal(widgetOriginAllowed(undefined, []), false);
    assert.equal(isPortalLogoPath("/a/b.png"), true); assert.equal(isPortalLogoPath("//evil.test/x.png"), false); assert.equal(isPortalLogoPath("https://x.test/a.png"), false);
    assert.equal(publicQrUrl("https://pharmacies.test.kiorly.com", "synthetic-pharmacy", "poster", "BR1"), "https://pharmacies.test.kiorly.com/p/synthetic-pharmacy?s=poster&b=BR1");
    assert.equal(publicQrUrl("https://x.test", "s-ph", "qr", "bad code"), "https://x.test/p/s-ph?s=qr");
  });
  it("QR base comes from configuration only", () => {
    assert.equal(publicWebBase({ PUBLIC_WEB_BASE_URL: "https://web.example/x/y" }), "https://web.example");
    assert.equal(publicWebBase({ PUBLIC_API_BASE_URL: "https://api.example" }), "https://api.example");
    assert.equal(publicWebBase({ PUBLIC_API_BASE_URL: "http://insecure.example" }), null);
    assert.equal(publicWebBase({}), null);
  });
});
