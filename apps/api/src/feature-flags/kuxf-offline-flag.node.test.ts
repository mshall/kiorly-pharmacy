import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { FeatureFlagsService } from "./feature-flags.service";
import { FLAG_DEFINITIONS, isKnownFlagKey } from "./feature-flag-keys";

/** W424 (W396 follow-up 3): `kuxf.offline`, the kill switch of the offline queue, is in Pharmacy's own catalogue, default ON (founder rule 26 Dec 2026). */
const snap = (flags: object[]) => ({ product: "kiorly-pharmacy", version: 1, generatedAt: new Date().toISOString(), flags: flags as never });

describe("kuxf.offline in the Pharmacy flag catalogue", () => {
  it("is catalogued once, ON by default, not launch-locked, owned by pharmacy, with an off behaviour that never discards stored sales", () => {
    const d = FLAG_DEFINITIONS.filter((f) => f.key === "kuxf.offline");
    assert.equal(d.length, 1); assert.equal(isKnownFlagKey("kuxf.offline"), true);
    assert.equal(d[0]!.defaultEnabled, true); assert.equal(d[0]!.launchLocked, false); assert.equal(d[0]!.owner, "pharmacy");
    assert.match(d[0]!.offBehaviour, /stored|already/i);
  });
  it("absent from the snapshot or true: ON; only an explicit OFF value turns it off", () => {
    const s = new FeatureFlagsService();
    assert.equal(s.isEnabled("kuxf.offline"), true, "no snapshot");
    s.setSnapshot(snap([]));
    assert.equal(s.isEnabled("kuxf.offline", { orgId: "o1", market: "EG" }), true, "absent from the snapshot");
    s.setSnapshot(snap([{ key: "kuxf.offline", values: {} }]));
    assert.equal(s.isEnabled("kuxf.offline"), true, "present without an OFF value");
    s.setSnapshot(snap([{ key: "kuxf.offline", values: { global: "OFF" } }]));
    assert.equal(s.isEnabled("kuxf.offline"), false, "explicit global OFF");
    s.setSnapshot(snap([{ key: "kuxf.offline", values: { orgs: { o1: "OFF" } } }]));
    assert.equal(s.isEnabled("kuxf.offline", { orgId: "o1" }), false); assert.equal(s.isEnabled("kuxf.offline", { orgId: "o2" }), true, "another organisation is unaffected");
  });
  it("it is independent of the module flag: switching the module off does not switch the kill-switch semantics around", () => {
    const s = new FeatureFlagsService();
    s.setSnapshot(snap([{ key: "pharmacy.module", values: { global: "OFF" } }]));
    assert.equal(s.isEnabled("kuxf.offline"), true);
  });
});
