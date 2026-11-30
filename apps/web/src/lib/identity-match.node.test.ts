import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { identityMatchBody } from "./identity-match";

const blank = { displayName: "", phone: "", nationalId: "", dateOfBirth: "", gender: "" };
describe("identityMatchBody", () => {
  it("stays quiet until there is enough to search", () => {
    assert.equal(identityMatchBody(blank), null);
    assert.equal(identityMatchBody({ ...blank, displayName: "Mona Hassan" }), null);
    assert.equal(identityMatchBody({ ...blank, phone: "01012345678" }), null);
    assert.equal(identityMatchBody({ ...blank, displayName: "Mo", phone: "01012345678" }), null);
  });
  it("searches on name + phone, name + dob, or a full national id", () => {
    assert.deepEqual(identityMatchBody({ ...blank, displayName: "Mona Hassan", phone: "01012345678" }), { name: "Mona Hassan", phone: "01012345678", nationalId: undefined, dateOfBirth: undefined, gender: undefined });
    assert.ok(identityMatchBody({ ...blank, displayName: "منى حسن", dateOfBirth: "1990-05-01", gender: "F" }));
    assert.ok(identityMatchBody({ ...blank, nationalId: "٢٩٨٠١٠١١٢٣٤٥٦٧" }));
    assert.equal(identityMatchBody({ ...blank, nationalId: "2980101123" }), null);
  });
});
