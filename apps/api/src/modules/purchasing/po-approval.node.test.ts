import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_TIERS, canApprove, describe, requiredApprovals, validateTiers } from "./po-approval";

test("tier boundaries: the upper bound belongs to the lower tier", () => {
  assert.equal(requiredApprovals("0.01"), 1); assert.equal(requiredApprovals("5000.00"), 1); assert.equal(requiredApprovals("5000.01"), 2);
  assert.equal(requiredApprovals("50000.00"), 2); assert.equal(requiredApprovals("50000.01"), 3); assert.equal(requiredApprovals("9999999"), 3);
});
test("tier validation rejects bad shapes", () => {
  assert.deepEqual(validateTiers(DEFAULT_TIERS), []);
  assert.ok(validateTiers([]).length); assert.ok(validateTiers("x").length);
  assert.ok(validateTiers([{ upTo: "100", approvers: 1 }]).some((e) => e.includes("no upper bound")));
  assert.ok(validateTiers([{ upTo: "100", approvers: 1 }, { upTo: "50", approvers: 2 }, { upTo: null, approvers: 3 }]).some((e) => e.includes("higher than the previous")));
  assert.ok(validateTiers([{ upTo: null, approvers: 0 }]).length); assert.ok(validateTiers([{ upTo: null, approvers: 9 }]).length);
  assert.ok(validateTiers([{ upTo: "ten", approvers: 1 }, { upTo: null, approvers: 1 }]).length);
});
test("who may approve: not the requester, not twice, only a draft", () => {
  const po = { status: "DRAFT", createdBy: "u1" };
  assert.equal(canApprove(po, "u2", []).ok, true);
  assert.deepEqual(canApprove(po, "u1", []), { ok: false, code: "REQUESTER_CANNOT_APPROVE", message: "The person who created a purchase order cannot approve it" });
  assert.equal((canApprove(po, "u2", ["u2"]) as { code: string }).code, "ALREADY_APPROVED");
  assert.equal((canApprove({ ...po, status: "SENT" }, "u2", []) as { code: string }).code, "PO_NOT_DRAFT");
});
test("describe reports what is still missing", () => {
  assert.deepEqual(describe("6000.00", 1), { total: "6000.00", required: 2, approved: 1, remaining: 1, satisfied: false });
  assert.equal(describe("6000.00", 2).satisfied, true);
});
