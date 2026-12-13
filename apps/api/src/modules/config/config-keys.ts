import type { configStore } from "@kiorly/engines";

/** Known layered settings. A key must be registered here before it can be set; `locked` keys are fixed at the global level and cannot be overridden below it. */
export type KeyDef = configStore.KeyDef;
export const CONFIG_KEYS: readonly configStore.KeyDef[] = [
  { key: "pos.receipt_footer", type: "string", default: "", maxLength: 200, note: "Text under the receipt" },
  { key: "pos.discount_max_pct", type: "number", default: 20, min: 0, max: 100, note: "Highest discount a cashier may give without a manager" },
  { key: "inventory.expiry_warning_days", type: "number", default: 90, min: 1, max: 365, note: "Days before expiry that a lot is flagged" },
  { key: "dispensing.pharmacist_signoff_required", type: "boolean", default: true, locked: true, note: "Regulatory: locked globally, no tenant or branch can switch it off (ADR-025)" },
];
