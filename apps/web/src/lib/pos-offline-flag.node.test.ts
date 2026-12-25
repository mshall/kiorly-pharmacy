import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { posOfflineFlagOn } from "./pos-offline-core";

/** W424: the till reads `kuxf.offline` from `me.flags`. Absent and true are ON; only an explicit false switches new offline sales off. */
describe("posOfflineFlagOn", () => {
  it("absent, undefined flags map and true are ON", () => {
    assert.equal(posOfflineFlagOn(undefined), true); assert.equal(posOfflineFlagOn({}), true); assert.equal(posOfflineFlagOn({ "pharmacy.module": true }), true);
    assert.equal(posOfflineFlagOn({ "kuxf.offline": true }), true);
  });
  it("only an explicit false is OFF", () => { assert.equal(posOfflineFlagOn({ "kuxf.offline": false }), false); });
  it("other flags being false do not matter", () => { assert.equal(posOfflineFlagOn({ "pharmacy.module": false, "kuxf.offline": true }), true); });
});
