import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_RX_VALIDITY_DAYS, directionsOf, mapPrescriber, mapQuantity, mapValidity, rxValidityDaysFor, skuCoveredBySignedLines } from "./erx-intake.core";

const fb = { name: "Clinic prescriber abc123", licenceNo: "KIORLY:clin_1", badge: true };
const issued = new Date("2026-11-01T10:00:00Z");

describe("eRx intake mapping (P0-5 / P0-6)", () => {
  it("keeps the prescriber's real name, licence and facility; the licence flag drives the badge", () => {
    const h = mapPrescriber({ name: "Dr Amira Hassan", licenceNo: "EG-MD-4411", licenceVerified: true, profession: "PHYSICIAN", facility: { id: "cl_1", name: "Nile Clinic", nameAr: "عيادة النيل" } }, fb);
    assert.equal(h.prescriberName, "Dr Amira Hassan");
    assert.equal(h.prescriberLicenceNo, "EG-MD-4411");
    assert.equal(h.prescriberFacility, "Nile Clinic");
    assert.equal(h.prescriberVerifiedBadge, true);
    assert.deepEqual(h.prescriberMeta, { profession: "PHYSICIAN", licenceVerified: true, facility: { id: "cl_1", nameAr: "عيادة النيل" } });
    assert.equal(mapPrescriber({ name: "Dr X", licenceNo: "L", licenceVerified: false }, fb).prescriberVerifiedBadge, false);
    assert.equal(mapPrescriber({ name: "Dr X", licenceNo: "L" }, fb).prescriberVerifiedBadge, false, "no flag = not verified");
  });
  it("a block without a licence leaves the licence empty (never the placeholder); no block at all keeps the legacy placeholder", () => {
    assert.equal(mapPrescriber({ name: "Dr X" }, fb).prescriberLicenceNo, null);
    const legacy = mapPrescriber(undefined, fb);
    assert.deepEqual([legacy.prescriberName, legacy.prescriberLicenceNo, legacy.prescriberVerifiedBadge], [fb.name, fb.licenceNo, true]);
    assert.equal(mapPrescriber({}, fb).prescriberName, fb.name);
  });
  it("validity: real validUntil, then validityDays, then the marked market default", () => {
    assert.deepEqual(mapValidity({ validUntil: "2026-12-24T00:00:00Z" }, issued), { validUntil: new Date("2026-12-24T00:00:00Z"), validUntilSource: "EVENT" });
    const d = mapValidity({ validityDays: 7 }, issued);
    assert.equal(d.validUntilSource, "EVENT_DAYS");
    assert.equal(d.validUntil.getTime(), issued.getTime() + 7 * 86_400_000);
    const m = mapValidity({}, issued);
    assert.equal(m.validUntilSource, "MARKET_DEFAULT");
    assert.equal(m.validUntil.getTime(), issued.getTime() + DEFAULT_RX_VALIDITY_DAYS * 86_400_000);
    assert.equal(mapValidity({ validUntil: "not a date", validityDays: 3 }, issued).validUntilSource, "EVENT_DAYS");
  });
  it("quantity: UNSPECIFIED (or none) is flagged, never silently accepted; prescriber and derived pass; no source = legacy", () => {
    assert.deepEqual(mapQuantity(1, "UNSPECIFIED"), { quantity: 1, quantitySource: "UNSPECIFIED" });
    assert.deepEqual(mapQuantity(undefined, "PRESCRIBER"), { quantity: 1, quantitySource: "UNSPECIFIED" });
    assert.deepEqual(mapQuantity(2.2, "PRESCRIBER"), { quantity: 3, quantitySource: "PRESCRIBER" });
    assert.deepEqual(mapQuantity(4, "DERIVED"), { quantity: 4, quantitySource: "DERIVED" });
    assert.deepEqual(mapQuantity(1, undefined), { quantity: 1, quantitySource: "LEGACY" });
  });
  it("directions join dose, route, frequency and duration; the old dose-only text is unchanged", () => {
    assert.equal(directionsOf({ dose: "1 cap 3x daily" }), "1 cap 3x daily");
    assert.equal(directionsOf({ dose: "500 mg", frequency: "BID", durationDays: 5 }), "500 mg · BID · 5 d");
    assert.equal(directionsOf({}), undefined);
  });
  it("an ordered Rx product must be on the signed lines (ingredient, and strength when both state one)", () => {
    const lines = [{ name: "Augmentin", activeIngredient: "Amoxicillin", strength: "500 mg" }];
    assert.equal(skuCoveredBySignedLines({ activeIngredient: "amoxicillin", strength: "500mg" }, lines), true);
    assert.equal(skuCoveredBySignedLines({ activeIngredient: "amoxicillin", strength: "1 g" }, lines), false);
    assert.equal(skuCoveredBySignedLines({ activeIngredient: "warfarin", strength: "5 mg" }, lines), false);
    assert.equal(skuCoveredBySignedLines({ activeIngredient: "warfarin", strength: "5 mg" }, [{ name: "unnamed" }]), true, "cannot prove a mismatch without ingredients");
  });
});

describe("configurable validity (default 14, founder 30 Nov 2026)", () => {
  it("default is 14 days; an organisation setting wins; bad values are ignored", () => {
    assert.equal(DEFAULT_RX_VALIDITY_DAYS, 14);
    assert.equal(rxValidityDaysFor(undefined), 14);
    assert.equal(rxValidityDaysFor({ erxValidityDays: 5 }), 5);
    assert.equal(rxValidityDaysFor({ erxValidityDays: 0 }), 14);
    assert.equal(rxValidityDaysFor({ erxValidityDays: 91 }), 14);
    assert.equal(rxValidityDaysFor({ erxValidityDays: "7" }), 14);
    assert.equal(rxValidityDaysFor({ erxValidityDays: null }), 14);
  });
  it("an event without validity gets the organisation window, marked as the market default", () => {
    const issued = new Date("2026-12-01T00:00:00Z");
    const m = mapValidity({}, issued, rxValidityDaysFor({ erxValidityDays: 7 }));
    assert.equal(m.validUntil.getTime(), issued.getTime() + 7 * 86_400_000);
    assert.equal(m.validUntilSource, "MARKET_DEFAULT");
  });
  it("platform ops can set the deploy default by env (1 to 90 only)", () => {
    const prev = process.env.ERX_VALIDITY_DAYS_DEFAULT;
    try {
      process.env.ERX_VALIDITY_DAYS_DEFAULT = "10";
      assert.equal(rxValidityDaysFor(undefined), 10);
      assert.equal(rxValidityDaysFor({ erxValidityDays: 3 }), 3);
      process.env.ERX_VALIDITY_DAYS_DEFAULT = "500";
      assert.equal(rxValidityDaysFor(undefined), 14);
    } finally { if (prev === undefined) delete process.env.ERX_VALIDITY_DAYS_DEFAULT; else process.env.ERX_VALIDITY_DAYS_DEFAULT = prev; }
  });
});

import { wp5LineFacts } from "./erx-intake.core";
describe("WP5 line facts", () => {
  it("stores only what the issuer sent; unknown stays null (never a default)", () => {
    assert.deepEqual(wp5LineFacts({}, 0), { lineNo: 1, refills: null, substitutionPermission: null, medicationClass: null });
    assert.deepEqual(wp5LineFacts({ refills: 2 }, 2), { lineNo: 3, refills: 2, substitutionPermission: null, medicationClass: null });
    assert.equal(wp5LineFacts({ substitutionAllowed: true } as never, 0).substitutionPermission, "ALLOWED");
    assert.equal(wp5LineFacts({ substitutionAllowed: false } as never, 0).substitutionPermission, "NOT_ALLOWED");
    assert.equal(wp5LineFacts({ substitutionPermission: "MAYBE" } as never, 0).substitutionPermission, null);
    assert.equal(wp5LineFacts({ medicationClass: "BOGUS" } as never, 0).medicationClass, null);
    assert.equal(wp5LineFacts({ refills: -1 }, 0).refills, null);
  });
  it("a controlled line is CONTROLLED whatever else is sent", () => { assert.equal(wp5LineFacts({ controlled: true, medicationClass: "ORDINARY" } as never, 0).medicationClass, "CONTROLLED"); });
});
