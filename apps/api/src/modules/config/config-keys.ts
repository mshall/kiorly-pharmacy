import type { configResolver } from "@kiorex/engines";

/** Known layered settings. A key must be registered here before it can be set; `locked` keys are fixed at the global level and cannot be overridden below it. */
export interface KeyDef { key: string; type: "boolean" | "number" | "string"; default: unknown; min?: number; max?: number; maxLength?: number; locked?: boolean; note: string }
export const CONFIG_KEYS: readonly KeyDef[] = [
  { key: "pos.receipt_footer", type: "string", default: "", maxLength: 200, note: "Text under the receipt" },
  { key: "pos.discount_max_pct", type: "number", default: 20, min: 0, max: 100, note: "Highest discount a cashier may give without a manager" },
  { key: "inventory.expiry_warning_days", type: "number", default: 90, min: 1, max: 365, note: "Days before expiry that a lot is flagged" },
  { key: "dispensing.pharmacist_signoff_required", type: "boolean", default: true, locked: true, note: "Regulatory: locked globally, no tenant or branch can switch it off (ADR-025)" },
];
export const keyDef = (k: string): KeyDef | undefined => CONFIG_KEYS.find((x) => x.key === k);
/** Global-level entries come from code; a locked key gets lock=true so the engine refuses to resolve any lower override. */
export const globalEntries = (): configResolver.Entry[] => CONFIG_KEYS.map((k) => ({ key: k.key, level: "global" as const, scope: "*", value: k.default, lock: k.locked === true }));
