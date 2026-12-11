import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DomainError } from "../../common/errors";
import { demographicsConflict, phoneVariants, sameFullName, validateNationalIdOrThrow } from "./patient-identity";

describe("patient identity helpers (pure)", () => {
  it("sameFullName: needs 2+ tokens, same script, every token equal after engine normalisation", () => {
    assert.equal(sameFullName("أحمد حسن علي", "احمد حسن علي"), true);
    assert.equal(sameFullName("Mohamed Ali Hassan", "Muhammad Ali Hasan"), true);
    assert.equal(sameFullName("Omar Tarek Mansour", "Amr Tarek Mansour"), false, "twins");
    assert.equal(sameFullName("Ahmed", "Ahmed"), false, "one token");
    assert.equal(sameFullName("أحمد حسن", "Ahmed Hassan"), false, "mixed script is never auto-reused");
    assert.equal(sameFullName(null, "Ahmed Hassan"), false);
  });
  it("phoneVariants covers stored shapes and rejects invalid numbers", () => {
    assert.deepEqual(phoneVariants("01012345678").slice(0, 3), ["+201012345678", "201012345678", "01012345678"]);
    assert.deepEqual(phoneVariants("12345"), []);
  });
  it("validateNationalIdOrThrow decodes, normalises Arabic digits, and throws NATIONAL_ID_INVALID with status 400", () => {
    const ok = validateNationalIdOrThrow("٢٩٨٠١٠١١٢٣٤٥٦٧");
    assert.equal(ok.nid, "29801011234567"); assert.equal(ok.birthDate, "1998-01-01"); assert.equal(ok.sex, "F");
    for (const bad of ["", "1", "29801011234", "30001010000777"]) {
      try { validateNationalIdOrThrow(bad); assert.fail("must throw"); } catch (e) { assert.ok(e instanceof DomainError); assert.equal((e as DomainError).code, "NATIONAL_ID_INVALID"); assert.equal((e as DomainError).getStatus(), 400); }
    }
  });
  it("demographicsConflict: missing data never conflicts; different dob, year or sex does", () => {
    const p = { dateOfBirth: new Date("1998-01-01"), birthYear: 1998, gender: "M" } as never;
    assert.equal(demographicsConflict(p, {}), false);
    assert.equal(demographicsConflict(p, { dateOfBirth: "1998-01-01", gender: "M" }), false);
    assert.equal(demographicsConflict(p, { dateOfBirth: "1999-01-01" }), true);
    assert.equal(demographicsConflict(p, { gender: "F" }), true);
    assert.equal(demographicsConflict({ birthYear: 2015, gender: null, dateOfBirth: null } as never, { birthYear: 1985 }), true);
  });
});

import { assertDispensingPatient, assertRegistrationName, UNNAMED_ORDER_PATIENT } from "./patient-identity";
describe("V4.1 B3/B4 server-side registration policy (pharmacy)", () => {
  it("a dispensing without a patient record is refused: Mode G / retail_otc is never a dispensing path", () => {
    for (const patient of [null, undefined]) {
      try { assertDispensingPatient(patient, "prescription_dispense"); assert.fail("must throw"); } catch (e) { assert.ok(e instanceof DomainError); assert.equal((e as DomainError).code, "PATIENT_REQUIRED_FOR_DISPENSING"); assert.equal((e as DomainError).getStatus(), 409); }
    }
  });
  it("retail_otc / unknown workflow can never satisfy a dispensing check", () => {
    for (const wf of ["retail_otc", "nonexistent", ""]) {
      try { assertDispensingPatient({ displayName: "Mona Ali", phone: null, gender: null, dateOfBirth: null, birthYear: null } as never, wf); assert.fail(`must throw for ${wf}`); } catch (e) { assert.ok(e instanceof DomainError); assert.equal((e as DomainError).code, "DISPENSING_WORKFLOW_INVALID"); }
    }
  });
  it("a named patient satisfies prescription_dispense (L1 = name); a blank name does not", () => {
    assertDispensingPatient({ displayName: "Mona Ali", phone: null, gender: null, dateOfBirth: null, birthYear: null } as never, "prescription_dispense");
    assert.throws(() => assertDispensingPatient({ displayName: "  ", phone: null } as never, "prescription_dispense"), (e: unknown) => e instanceof DomainError && e.code === "PATIENT_INCOMPLETE_FOR_DISPENSING");
  });
});

it("the Kiorly order placeholder is not a name: no dispensing until the person is named", () => {
  assert.throws(() => assertDispensingPatient({ displayName: UNNAMED_ORDER_PATIENT }, "prescription_dispense"), /missing required details/);
  assert.throws(() => assertRegistrationName(" kiorex patient "), /needs the person's name/);
  assertRegistrationName("Kiorly marketplace Patient Hassan");
});
