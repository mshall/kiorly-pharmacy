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
