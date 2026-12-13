import type { automationPolicy } from "@kiorly/engines";
type DomainAction = automationPolicy.DomainAction;

/** First executable pharmacy action: a purchase-order DRAFT for one drug. It never sends the order (no supplier adapter is qualified): R2, approval required, retry-safe by key, reconcilable, undo = cancel the draft. No patient data. */
export const PO_DRAFT_ACTION: DomainAction = {
  id: "pharmacy.po.draft", domain: "PHARMACY", product: "pharmacy", title: "Create a purchase-order draft for one drug",
  input: { branchId: { type: "id", required: true }, supplierId: { type: "id", required: true }, drugId: { type: "id", required: true }, qty: { type: "number", required: true, max: 100000 }, unitCost: { type: "string", required: true, max: 20 } },
  output: { poId: { type: "id", required: true } },
  requiredPermission: "po.write", risk: "R2", maxAuthority: "A3", requiresApproval: true, tenantScope: "ORG", idempotency: "KEY", sideEffect: "INTERNAL_WRITE", externalDependency: null,
  compensation: { actionId: "pharmacy.po.cancel" },
};
export const PO_CANCEL_ACTION: DomainAction = {
  id: "pharmacy.po.cancel", domain: "PHARMACY", product: "pharmacy", title: "Cancel a purchase-order draft (compensation)",
  input: { poId: { type: "id", required: true } }, output: { ok: { type: "boolean", required: true } },
  requiredPermission: "po.write", risk: "R1", maxAuthority: "A3", requiresApproval: false, tenantScope: "ORG", idempotency: "NATURAL", sideEffect: "INTERNAL_WRITE", externalDependency: null, compensation: { reconcile: true },
};
export const ACTIONS: DomainAction[] = [PO_DRAFT_ACTION, PO_CANCEL_ACTION];

export const RESTOCK_WORKFLOW = {
  id: "pharmacy.restock_draft", version: 1, domain: "PHARMACY", product: "pharmacy", title: "Restock draft after approval", trigger: { eventType: "stock.low" }, riskTier: "R2" as const, level: "A3" as const,
  start: "ap", maxSteps: 10, maxDurationMs: 3 * 86_400_000, maxCausationDepth: 2, cooldownMs: 0, lifecycle: "ACTIVE" as const,
  steps: {
    ap: { id: "ap", kind: "wait_approval" as const, actionStepId: "po", ttlMs: 24 * 3_600_000, next: "po" },
    po: { id: "po", kind: "action" as const, actionId: "pharmacy.po.draft", params: { branchId: "$data.branchId", supplierId: "$data.supplierId", drugId: "$data.drugId", qty: "$data.qty", unitCost: "$data.unitCost" }, next: "end" },
    end: { id: "end", kind: "end" as const },
  },
};
