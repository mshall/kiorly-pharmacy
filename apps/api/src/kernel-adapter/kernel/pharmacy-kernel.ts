import { Inject, Injectable } from "@nestjs/common";
import { KernelEntitlements, PlanCatalog, orderFee, toDecimal, toMinor, type CreditWalletPort, type EntitlementSubject, type SettlementPort, type WalletEntry } from "@kiorly/commerce-kernel";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import type { Capability, MarketPack, MarketPackPort } from "../ports";

/**
 * KX-06 §02 capability matrix as a kernel catalogue: Lite / Pro / Chain / Enterprise (ranks 0-3). Safety controls are in EVERY edition and are not
 * capabilities. Limits and add-ons are unchanged from the local kernel.
 */
export const PHARMACY_CATALOG = new PlanCatalog<Capability>([
  { edition: "LITE", rank: 0, maxUsers: 2, maxBranches: 1, capabilities: ["kiorly_orders"], addOns: [] },
  { edition: "PRO", rank: 1, maxUsers: 5, maxBranches: null, capabilities: ["kiorly_orders", "purchasing", "forecasting"], addOns: ["insurer_claims"] },
  { edition: "CHAIN", rank: 2, maxUsers: null, maxBranches: null, capabilities: ["kiorly_orders", "purchasing", "forecasting", "transfers", "central_price_book", "insurer_claims"], addOns: [] },
  { edition: "ENTERPRISE", rank: 3, maxUsers: null, maxBranches: null, capabilities: ["kiorly_orders", "purchasing", "forecasting", "transfers", "central_price_book", "insurer_claims"], addOns: [] },
]);

/** What the kernel's entitlement decision reads: the tenant's edition, admin status (SUSPENDED) and bought add-ons, plus the Lite read-only grace. */
export const entitlementSubject = (prisma: PrismaService) => async (orgId: string): Promise<EntitlementSubject | null> => {
  const t = await prisma.tenant.findUnique({ where: { id: orgId }, select: { edition: true, subscriptionStatus: true, settings: true } });
  if (!t) return null;
  const s = await prisma.orgSubscription.findUnique({ where: { orgId }, select: { previousEdition: true, liteReadOnlyGraceUntil: true } });
  const addOns = ((t.settings as { addOns?: unknown } | null)?.addOns ?? []) as unknown;
  return { edition: t.edition, status: t.subscriptionStatus, addOns: Array.isArray(addOns) ? addOns.filter((a): a is string => typeof a === "string") : [], previousEdition: s?.previousEdition ?? null, liteReadOnlyGraceUntil: s?.liteReadOnlyGraceUntil ?? null };
};

@Injectable()
export class PharmacyEntitlements extends KernelEntitlements<Capability> {
  constructor(@Inject(PrismaService) prisma: PrismaService) { super(PHARMACY_CATALOG, entitlementSubject(prisma)); }
}

const isUnique = (e: unknown) => (e as { code?: string }).code === "P2002";

/**
 * Kernel CreditWalletPort over WalletEntry (Decimal(14,2), one currency per pharmacy: its market's). Idempotent on (orgId, idempotencyKey); a debit may not
 * take the balance below zero (checked under a per-organisation transaction lock).
 */
@Injectable()
export class PrismaCreditWallet implements CreditWalletPort {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  private async currencyOf(orgId: string) {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId }, select: { marketCode: true } });
    return MARKET_PACKS.get(t.marketCode).currency;
  }
  async credit(e: Omit<WalletEntry, "at">) {
    const currency = await this.currencyOf(e.orgId);
    if (e.currency !== currency) throw new Error(`WALLET_CURRENCY: this wallet holds ${currency}`);
    if (!Number.isSafeInteger(e.amountMinor) || e.amountMinor === 0) throw new Error("WALLET_AMOUNT: a non-zero integer amount in minor units");
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wallet:${e.orgId}`}))`;
        if (await tx.walletEntry.findUnique({ where: { orgId_idempotencyKey: { orgId: e.orgId, idempotencyKey: e.idempotencyKey } }, select: { id: true } })) return { created: false };
        if (e.amountMinor < 0) {
          const bal = await tx.walletEntry.aggregate({ where: { orgId: e.orgId }, _sum: { amount: true } });
          if (toMinor((bal._sum.amount ?? 0).toFixed(2), currency) + e.amountMinor < 0) throw new Error("WALLET_INSUFFICIENT: a debit may not take the balance below zero");
        }
        await tx.walletEntry.create({ data: { orgId: e.orgId, amount: toDecimal(e.amountMinor, currency), kind: e.kind, idempotencyKey: e.idempotencyKey, refType: e.refType, refId: e.refId } });
        return { created: true };
      });
    } catch (err) {
      if (isUnique(err)) return { created: false };
      throw err;
    }
  }
  async balance(orgId: string, currency: string) {
    if (currency !== (await this.currencyOf(orgId))) return 0;
    const r = await this.prisma.walletEntry.aggregate({ where: { orgId }, _sum: { amount: true } });
    return toMinor((r._sum.amount ?? 0).toFixed(2), currency);
  }
}

/** NEEDS_HUMAN default: 4% (400 bps) of the fulfilled order value (KX-06 §05 test point). KIORLY_ORDER_FEE_RATE keeps its decimal form ("0.04"). */
export const DEFAULT_ORDER_FEE_BPS = 400;
export function orderFeeBps(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.KIORLY_ORDER_FEE_RATE?.trim();
  if (!raw) return DEFAULT_ORDER_FEE_BPS;
  const m = /^0(?:\.(\d{1,4}))?$|^1(?:\.0{1,4})?$/.exec(raw);
  if (!m) throw new Error("KIORLY_ORDER_FEE_RATE must be a decimal between 0 and 1 with at most 4 places (for example 0.04)");
  return raw.startsWith("1") ? 10_000 : Number((m[1] ?? "").padEnd(4, "0"));
}

/** Kernel SettlementPort over SettlementEntry: one entry per fulfilled Kiorly order (idempotent on orderRef); the fee is the kernel's orderFee (bps, half up). */
@Injectable()
export class PrismaSettlement implements SettlementPort {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  async recordFulfilledOrder(i: { orgId: string; orderRef: string; orderValueMinor: number; currency: string }) {
    return this.recordFulfilledOrderIn(this.prisma, i);
  }
  /**
   * Same entry on the CALLER's client. The dispense hook runs inside the dispensing transaction: a write through the shared pool there needs a second connection while the
   * transaction holds one (W256: pool-wide stall at pool-size concurrency), and would commit even if the dispense rolls back. Duplicate-safe without aborting the caller's
   * transaction (`skipDuplicates` = ON CONFLICT DO NOTHING; a unique-violation error would poison it).
   */
  async recordFulfilledOrderIn(db: Pick<Prisma.TransactionClient, "settlementEntry">, i: { orgId: string; orderRef: string; orderValueMinor: number; currency: string }) {
    const bps = orderFeeBps();
    const feeMinor = orderFee(i.orderValueMinor, bps);
    const made = await db.settlementEntry.createMany({ data: [{ orgId: i.orgId, orderRef: i.orderRef, orderValue: toDecimal(i.orderValueMinor, i.currency), feeRate: (bps / 10_000).toFixed(4), feeAmount: toDecimal(feeMinor, i.currency), currency: i.currency }], skipDuplicates: true });
    if (made.count === 1) return { created: true, feeMinor, feeRateBps: bps };
    const ex = await db.settlementEntry.findUniqueOrThrow({ where: { orgId_orderRef: { orgId: i.orgId, orderRef: i.orderRef } } });
    return { created: false, feeMinor: toMinor(ex.feeAmount.toFixed(2), ex.currency), feeRateBps: Math.round(Number(ex.feeRate.toFixed(4)) * 10_000) };
  }
  async totals(orgId: string, currency: string) {
    const r = await this.prisma.settlementEntry.aggregate({ where: { orgId, currency }, _sum: { feeAmount: true, orderValue: true }, _count: true });
    return { orders: r._count, feesMinor: toMinor((r._sum.feeAmount ?? 0).toFixed(2), currency), valueMinor: toMinor((r._sum.orderValue ?? 0).toFixed(2), currency) };
  }
}

/** Egypt market pack (product-specific, stays in the Pharmacy). NEEDS_HUMAN: VAT default (medicines are often exempt/reduced), variance threshold, controlled quantity limit. */
const PACKS: Record<string, MarketPack> = {
  EG: {
    market: "EG", currency: "EGP", locale: "ar-EG",
    vat: { label: "VAT", labelAr: "ضريبة القيمة المضافة", defaultRate: "0.14" },
    shiftVarianceThreshold: "50.00",
    coldChainRangeC: { min: 2, max: 8 },
    controlledQuantityLimit: 3,
  },
};

@Injectable()
export class PharmacyMarketPacks implements MarketPackPort {
  get(market: string, overrides?: Partial<MarketPack> | null): MarketPack {
    const base = PACKS[market.toUpperCase()] ?? PACKS.EG!;
    return { ...base, ...(overrides ?? {}), vat: { ...base.vat, ...(overrides?.vat ?? {}) }, coldChainRangeC: { ...base.coldChainRangeC, ...(overrides?.coldChainRangeC ?? {}) } };
  }
}
const MARKET_PACKS = new PharmacyMarketPacks();
