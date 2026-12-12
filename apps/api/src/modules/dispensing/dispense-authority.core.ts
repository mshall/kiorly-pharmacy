/**
 * WP5 (spec 20, PH-04): who may approve a clinical dispensing transaction. Pure.
 * Only a human, licensed pharmacist (a staff user whose role carries `dispense.signoff` AND who has a licence number). Cashiers, delivery
 * personnel, marketplace operators, support agents, service accounts, jobs and AI never approve, whatever their permissions or the organisation's overrides.
 */
import { LOCKED_PERMISSIONS, roleHas } from "../../auth/permissions";
import type { StaffRole } from "../../generated/prisma/client";

export type Principal =
  | { kind: "STAFF"; role: StaffRole; pharmacistLicenceNo?: string | null }
  | { kind: "MARKETPLACE_OPERATOR" | "SUPPORT" | "DELIVERY" | "SERVICE" | "JOB" | "AI" | "ADMIN" };

export function canApproveDispensing(p: Principal): boolean {
  if (p.kind !== "STAFF") return false;
  return roleHas(p.role, "dispense.signoff") && !!p.pharmacistLicenceNo?.trim();
}
/** `dispense.signoff` cannot be granted to a role by a tenant override (it is a locked permission). */
export const SIGNOFF_IS_LOCKED = (LOCKED_PERMISSIONS as readonly string[]).includes("dispense.signoff");
