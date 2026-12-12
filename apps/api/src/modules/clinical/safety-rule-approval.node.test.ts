import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { safetyRules } from "@kiorly/engines";
import { decideApproval } from "./safety-rule-approval";

describe("E22 rule approval decision == the @kiorly/engines RuleBook contract", () => {
  const cases = [
    { name: "different clinical approver", author: "u1", approver: "u2", clinical: true, state: "DRAFT" },
    { name: "author approving own rule", author: "u1", approver: "u1", clinical: true, state: "DRAFT" },
    { name: "non-clinical approver", author: "u1", approver: "u2", clinical: false, state: "DRAFT" },
    { name: "already approved", author: "u1", approver: "u2", clinical: true, state: "APPROVED" },
    { name: "retired", author: "u1", approver: "u2", clinical: true, state: "RETIRED" },
  ];
  for (const c of cases) it(c.name, () => {
    const mine = decideApproval({ ruleId: "r", version: 2, author: c.author, state: c.state }, { id: c.approver, isClinical: c.clinical });
    // the engine's verdict for the same facts
    const book = new safetyRules.RuleBook();
    book.draft({ id: "r", kind: "INTERACTION", a: "x", severity: "WARN", author: c.author }); book.draft({ id: "r", kind: "INTERACTION", a: "x", severity: "WARN", author: c.author });
    let engineOk = true; try { book.approve("r", 2, c.approver, c.clinical, 1); } catch { engineOk = false; }
    assert.equal(mine.ok, c.state === "DRAFT" ? engineOk : false);
  });
  it("error codes are specific", () => {
    assert.equal((decideApproval({ ruleId: "r", version: 1, author: "a", state: "DRAFT" }, { id: "a", isClinical: true }) as { code: string }).code, "AUTHOR_CANNOT_APPROVE");
    assert.equal((decideApproval({ ruleId: "r", version: 1, author: "a", state: "DRAFT" }, { id: "b", isClinical: false }) as { code: string }).code, "APPROVER_NOT_CLINICAL");
    assert.equal((decideApproval({ ruleId: "r", version: 1, author: "a", state: "APPROVED" }, { id: "b", isClinical: true }) as { code: string }).code, "RULE_NOT_DRAFT");
  });
});
