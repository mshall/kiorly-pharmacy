import { makerChecker } from "@kiorly/engines";

/**
 * E22: the maker-checker decision for a clinical rule version comes from @kiorly/engines makerChecker (the same decision the engine RuleBook applies, proved by
 * safety-rule-approval.node.test.ts), so Pharmacy and the contract cannot drift. This file only maps the engine's codes to Pharmacy's messages.
 */
export type ApprovalVerdict = { ok: true } | { ok: false; code: "RULE_NOT_DRAFT" | "APPROVER_NOT_CLINICAL" | "AUTHOR_CANNOT_APPROVE"; message: string };

const MAP = {
  NOT_PENDING: { code: "RULE_NOT_DRAFT", message: "Only a draft version can be approved" },
  CHECKER_LACKS_ROLE: { code: "APPROVER_NOT_CLINICAL", message: "The approver must be a licensed pharmacist" },
  MAKER_CANNOT_CHECK: { code: "AUTHOR_CANNOT_APPROVE", message: "The author of a rule version cannot approve it (maker-checker)" },
} as const;

export function decideApproval(v: { ruleId: string; version: number; author: string; state: string }, approver: { id: string; isClinical: boolean }): ApprovalVerdict {
  const r = makerChecker.decideMakerChecker({ state: v.state, makerId: v.author }, { id: approver.id, qualified: approver.isClinical }, "DRAFT");
  return r.ok ? { ok: true } : { ok: false, ...MAP[r.code] };
}
