import { test } from "node:test";
import assert from "node:assert/strict";
import { assessRegistration } from "./registration";

const p = { name: "Synthetic Person", dob: "2020-05-01", sex: "F" };

test("a dependent needs a guardian; an international patient needs a travel document, whose number is not kept", () => {
  assert.deepEqual(assessRegistration("lab", p, { mode: "E_AUTHORIZED_REPRESENTATIVE" }), { ok: false, missing: ["representative"] });
  const dep = assessRegistration("lab", p, { mode: "E_AUTHORIZED_REPRESENTATIVE", representative: { name: "Guardian One", relationship: "PARENT" } });
  assert.equal(dep.ok && dep.registration.representative!.relationship, "PARENT");
  assert.deepEqual(assessRegistration("radiology", p, { mode: "F_INTERNATIONAL" }), { ok: false, missing: ["travelDocument"] });
  const intl = assessRegistration("radiology", p, { mode: "F_INTERNATIONAL", travelDocument: { number: "X1234567", issuingCountry: "de" } });
  assert.ok(intl.ok);
  assert.deepEqual(intl.registration.travelDocument, { type: "PASSPORT", issuingCountry: "DE", numberLast4: "4567" });
  assert.ok(!JSON.stringify(intl).includes("X1234567"));
});

test("a temporary record never blocks care and says it is provisional; an unknown mode is refused", () => {
  const t = assessRegistration("pharmacy", { name: "Synthetic Person" }, { mode: "D_TEMPORARY_UNKNOWN" });
  assert.equal(t.ok && t.registration.provisional, true);
  const full = assessRegistration("pharmacy", { name: "Synthetic Person", sex: "M" }, { mode: "D_TEMPORARY_UNKNOWN", approxAgeYears: 40 });
  assert.equal(full.ok && full.registration.provisional, false);
  assert.equal(assessRegistration("lab", p, { mode: "G_ANONYMOUS_RETAIL" as never }).ok, false);
});
