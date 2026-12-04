/**
 * Seam for @kiorly/commerce-kernel (E33 with E06 entitlements; PH-F09, ADR-027). Plans, entitlements, the credit wallet and order settlement are the
 * kernel's ports (0.1.0); `kernel/*` implements them over this product's tables. Market packs stay here: they are product-specific.
 * Prices and the order fee rate are DEFAULTS marked NEEDS_HUMAN (KX-12 pricing is a test point, not a decision).
 */
import type { CreditWalletPort as KernelCreditWalletPort, EntitlementsPort as KernelEntitlementsPort, PlanCatalog, PlanDefinition as KernelPlanDefinition, SettlementPort as KernelSettlementPort } from "@kiorly/commerce-kernel";

export type Capability = "purchasing" | "forecasting" | "transfers" | "central_price_book" | "insurer_claims" | "kiorex_orders";
export type PlanDefinition = KernelPlanDefinition<Capability>;
/** The Pharmacy's edition matrix as a kernel catalogue (ranks LITE 0 to ENTERPRISE 3). */
export type PlansPort = PlanCatalog<Capability>;
export type EntitlementsPort = KernelEntitlementsPort<Capability>;
export type CreditWalletPort = KernelCreditWalletPort;
export type SettlementPort = KernelSettlementPort;

export interface MarketPack {
  market: string;
  currency: string;
  locale: string;
  /** Label + default rate for VAT lines on receipts/exports. Presentation only (CLAUDE.md: no tax-authority reporting). */
  vat: { label: string; labelAr: string; defaultRate: string };
  /** Shift variance (cash) above which the owner is alerted (KPPOS04). */
  shiftVarianceThreshold: string;
  coldChainRangeC: { min: number; max: number };
  controlledQuantityLimit: number;
}
export interface MarketPackPort {
  get(market: string, overrides?: Partial<MarketPack> | null): MarketPack;
}

export const KERNEL = {
  plans: Symbol("KERNEL_PLANS"),
  entitlements: Symbol("KERNEL_ENTITLEMENTS"),
  wallet: Symbol("KERNEL_WALLET"),
  settlement: Symbol("KERNEL_SETTLEMENT"),
  marketPacks: Symbol("KERNEL_MARKET_PACKS"),
} as const;
