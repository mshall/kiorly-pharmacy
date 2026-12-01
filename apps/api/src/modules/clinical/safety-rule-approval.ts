import { safetyRules } from "@kiorex/engines";

/**
 * E22: the maker-checker decision for a clinical rule version, taken from the shared engine contract (@kiorex/engines safetyRules.RuleBook)
 * so Pharmacy and the contract cannot drift. Pure; the service adds the database state checks.
 */
export type ApprovalVerdict = { ok: true } | { ok: false; code: "RULE_NOT_DRAFT" | "APPROVER_NOT_CLINICAL" | "AUTHOR_CANNOT_APPROVE"; message: string };

export function decideApproval(v: { ruleId: string; version: number; author: string; state: string }, approver: { id: string; isClinical: boolean }): ApprovalVerdict {
  if (v.state !== "DRAFT") return { ok: false, code: "RULE_NOT_DRAFT", message: "Only a draft version can be approved" };
  const book = new safetyRules.RuleBook();
  for (let i = 1; i <= v.version; i++) book.draft({ id: v.ruleId, kind: "INTERACTION", a: "x", severity: "WARN", author: v.author });
  try { book.approve(v.ruleId, v.version, approver.id, approver.isClinical, Date.now()); return { ok: true }; }
  catch (e) {
    const m = (e as Error).message;
    if (/clinical/.test(m)) return { ok: false, code: "APPROVER_NOT_CLINICAL", message: "The approver must be a licensed pharmacist" };
    if (/author/.test(m)) return { ok: false, code: "AUTHOR_CANNOT_APPROVE", message: "The author of a rule version cannot approve it (maker-checker)" };
    return { ok: false, code: "RULE_NOT_DRAFT", message: m };
  }
}
