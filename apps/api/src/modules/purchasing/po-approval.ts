import { procurement } from "@kiorly/engines";
import { D, money, type DecimalValue } from "../../common/money";

/** E27 approval tiers (contract mirrors platform/engines/procurement.ts): the PO total decides how many different people must approve. Pure, no I/O. */
export interface Tier { upTo: string | null; approvers: number }
export const DEFAULT_TIERS: Tier[] = [{ upTo: "5000.00", approvers: 1 }, { upTo: "50000.00", approvers: 2 }, { upTo: null, approvers: 3 }];

export function validateTiers(tiers: unknown): string[] {
  if (!Array.isArray(tiers) || tiers.length === 0) return ["tiers must be a non-empty list"];
  const errs: string[] = []; let prev = D(0);
  tiers.forEach((t, i) => {
    const x = t as Tier; const last = i === tiers.length - 1;
    if (!Number.isInteger(x?.approvers) || x.approvers < 1 || x.approvers > 5) errs.push(`tier ${i + 1}: approvers must be a whole number from 1 to 5`);
    if (last) { if (x?.upTo !== null) errs.push("the last tier must have no upper bound (upTo null)"); return; }
    if (typeof x?.upTo !== "string" || !/^\d+(\.\d{1,2})?$/.test(x.upTo)) { errs.push(`tier ${i + 1}: upTo must be a money amount`); return; }
    if (D(x.upTo).lte(prev)) errs.push(`tier ${i + 1}: upTo must be higher than the previous tier`); prev = D(x.upTo);
  });
  return errs;
}
const minor = (v: DecimalValue): number => D(v).mul(100).toDecimalPlaces(0).toNumber();
/** The tier decision itself is @kiorly/engines procurement.requiredApprovals (integer minor units); this converts Pharmacy's money strings. */
export function requiredApprovals(total: DecimalValue, tiers: Tier[] = DEFAULT_TIERS): number {
  return procurement.requiredApprovals(minor(total), tiers.map((t) => ({ upToMinor: t.upTo === null ? Number.MAX_SAFE_INTEGER : minor(t.upTo), approvers: t.approvers })));
}
export type ApproveCheck = { ok: true } | { ok: false; code: "PO_NOT_DRAFT" | "REQUESTER_CANNOT_APPROVE" | "ALREADY_APPROVED"; message: string };
export function canApprove(po: { status: string; createdBy: string | null }, approverId: string, existing: string[]): ApproveCheck {
  if (po.status !== "DRAFT") return { ok: false, code: "PO_NOT_DRAFT", message: `Purchase order is ${po.status}` };
  if (po.createdBy && po.createdBy === approverId) return { ok: false, code: "REQUESTER_CANNOT_APPROVE", message: "The person who created a purchase order cannot approve it" };
  if (existing.includes(approverId)) return { ok: false, code: "ALREADY_APPROVED", message: "You already approved this purchase order" };
  return { ok: true };
}
export const describe = (total: DecimalValue, have: number, tiers: Tier[] = DEFAULT_TIERS) => { const need = requiredApprovals(total, tiers); return { total: money(total), required: need, approved: have, remaining: Math.max(0, need - have), satisfied: have >= need }; };
