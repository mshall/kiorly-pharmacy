import type { StaffRole } from "../generated/prisma/client";

/** Fine-grained permissions. Roles map to sets below; guards check permissions, never roles (RBAC, KX-08 §09). */
export const PERMISSIONS = [
  "catalogue.read", "catalogue.write", "price.write",
  "inventory.read", "inventory.receive", "inventory.adjust", "inventory.count", "inventory.count.approve",
  "inventory.transfer", "inventory.quarantine", "inventory.negative_stock",
  "recall.manage",
  "rx.read", "rx.intake", "rx.validate", "dispense.create", "dispense.signoff", "dispense.complete", "controlled.read",
  "pos.sell", "pos.shift", "pos.refund_approve", "customer.credit",
  "supplier.read", "supplier.write", "po.write", "po.approve",
  "orders.read", "orders.respond",
  "claims.manage", "forecast.read",
  "reports.read", "audit.read",
  "settings.read", "settings.write", "staff.manage",
  // standalone suite
  "customer.read", "customer.write", "customer.merge", "loyalty.manage",
  "prescriber.manage", "rx.refill", "rx.transfer",
  "safety.kb.manage", "safety.rule.approve", "controlled.manage",
  "promo.manage", "pos.discount_override", "pos.cash_drawer",
  "expense.read", "expense.write", "finance.read",
  "roles.manage", "data.import", "data.export", "notifications.read",
  /** Reset (archive) the pharmacy's own medicine catalogue and undo it: owner only, never granted per tenant. */
  "catalogue.reset",
  /** E46: list failed and dead-lettered inbound events and replay them (owner only by default). */
  "inbox.replay",
  /** E48: seal and verify the audit hash chain (owner only by default). */
  "audit.verify",
  /** E24: approve a pending price-book change made by someone else (owner and branch manager by default). */
  "price.approve",
  /** Choose the provider mode and adapter per organisation (owner only by default). */
  "providers.manage",
  // vertical world-class programme (wave 2)
  /** P02: create delivery orders, build and reconcile runs. */
  "delivery.manage",
  /** P02: see one's own run and record handover or failure as the driver. */
  "delivery.drive",
  /** E32: import bank statements, match and decide lines, prepare the close (maker). */
  "finance.reconcile",
  /** E32: approve a reconciliation close prepared by someone else (checker). */
  "finance.reconcile.approve",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL = new Set<Permission>(PERMISSIONS);
const without = (...p: Permission[]) => new Set<Permission>(PERMISSIONS.filter((x) => !p.includes(x)));

/** Safety-critical permissions: never overridable per tenant (ADR-025) — pharmacist sign-off stays licence-bound. */
export const LOCKED_PERMISSIONS: readonly Permission[] = ["safety.rule.approve", "dispense.signoff", "controlled.read", "controlled.manage", "roles.manage", "staff.manage", "catalogue.reset"];

export const ROLE_PERMISSIONS: Record<StaffRole, ReadonlySet<Permission>> = {
  OWNER: ALL,
  /** Pharmacist on shift: clinical + counter; cannot manage staff/settings or approve cash refunds by default. */
  PHARMACIST: new Set<Permission>([
    "catalogue.read", "inventory.read", "inventory.receive", "inventory.adjust", "inventory.count", "inventory.quarantine",
    "recall.manage", "rx.read", "rx.intake", "rx.validate", "dispense.create", "dispense.signoff", "dispense.complete",
    "controlled.read", "safety.rule.approve", "pos.sell", "pos.shift", "pos.refund_approve", "customer.credit", "supplier.read", "orders.read", "orders.respond",
    "forecast.read", "reports.read",
    "customer.read", "customer.write", "rx.refill", "rx.transfer", "prescriber.manage", "controlled.manage", "pos.cash_drawer", "pos.discount_override", "promo.manage", "notifications.read", "expense.read", "finance.read",
    "delivery.manage", "delivery.drive",
  ]),
  CASHIER: new Set<Permission>(["catalogue.read", "inventory.read", "pos.sell", "pos.shift", "customer.credit", "rx.read", "dispense.create", "dispense.complete", "customer.read", "customer.write", "pos.cash_drawer", "notifications.read", "delivery.drive"]),
  ASSISTANT: new Set<Permission>(["catalogue.read", "inventory.read", "inventory.receive", "inventory.count", "pos.sell", "pos.shift", "customer.credit", "customer.read", "customer.write", "rx.read", "rx.intake", "dispense.create", "dispense.complete", "notifications.read", "delivery.manage", "delivery.drive"]),
  /** Branch manager approves negative stock, refunds, count variances. Not a dispensing signer unless also licensed (service check). */
  BRANCH_MANAGER: without("staff.manage", "settings.write", "dispense.signoff", "roles.manage", "safety.kb.manage", "safety.rule.approve", "catalogue.reset", "inbox.replay", "audit.verify", "providers.manage"),
  CHAIN_OPS: new Set<Permission>([
    "catalogue.read", "catalogue.write", "price.write", "inventory.read", "inventory.transfer", "supplier.read", "supplier.write", "po.write",
    "reports.read", "forecast.read", "settings.read", "orders.read", "audit.read", "customer.read", "promo.manage", "finance.read", "expense.read", "notifications.read",
    "finance.reconcile",
  ]),
};

/** Roles that must present an MFA claim in production (KX-08 §09 privileged MFA). */
export const PRIVILEGED_ROLES: readonly StaffRole[] = ["OWNER", "BRANCH_MANAGER", "CHAIN_OPS", "PHARMACIST"];

export const roleHas = (role: StaffRole, p: Permission): boolean => ROLE_PERMISSIONS[role].has(p);

/** Effective permission set for a role in a tenant: built-in defaults + the tenant's overrides (never for OWNER or LOCKED permissions). */
export function effectivePermissions(role: StaffRole, overrides: ReadonlyArray<{ role: StaffRole; permission: string; granted: boolean }> = []): Set<Permission> {
  const set = new Set<Permission>(ROLE_PERMISSIONS[role]);
  if (role === "OWNER") return set;
  for (const o of overrides) {
    if (o.role !== role || !(PERMISSIONS as readonly string[]).includes(o.permission) || (LOCKED_PERMISSIONS as readonly string[]).includes(o.permission)) continue;
    if (o.granted) set.add(o.permission as Permission); else set.delete(o.permission as Permission);
  }
  return set;
}
