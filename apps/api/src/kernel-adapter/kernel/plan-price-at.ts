import { planPriceFor, toMinor, type BillingInterval, type PlanPrice } from "@kiorly/commerce-kernel";
import type { Edition, Prisma, PrismaClient } from "../../generated/prisma/client";

/**
 * The plan price in force at an instant, resolved by @kiorly/commerce-kernel planPriceFor (E24: latest validFrom wins; none = null, never zero, NEEDS_HUMAN).
 * One reader for the renewal charge, reminders and the plan screen. `amount` is the stored decimal for display.
 */
export async function planPriceAt(db: PrismaClient | Prisma.TransactionClient, edition: string, marketCode: string, interval: string, at: Date): Promise<(PlanPrice & { amount: string }) | null> {
  const rows = await db.planPrice.findMany({ where: { edition: edition as Edition, marketCode, interval, validFrom: { lte: at } } });
  const prices = rows.map((p) => ({ edition: p.edition, marketCode: p.marketCode, interval: p.interval as BillingInterval, amountMinor: toMinor(p.amount.toFixed(2), p.currency), currency: p.currency, validFrom: p.validFrom, validTo: p.validTo, amount: p.amount.toFixed(2) }));
  return (planPriceFor(prices, edition, marketCode, interval as BillingInterval, at) as (PlanPrice & { amount: string }) | null);
}
