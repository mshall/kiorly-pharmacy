import type { PrismaService } from "../prisma/prisma.service";
import { DomainError } from "./errors";

/**
 * What an organisation's money and days are. Both follow its country, which is fixed for life (founder decision A); a currency stored in the
 * settings at creation wins. Sales, expenses and stock carry no currency of their own: this one currency is the product's invariant for them.
 * An unknown country is refused rather than given somebody else's currency or time zone.
 */
const MARKETS: Record<string, { currency: string; timeZone: string }> = {
  EG: { currency: "EGP", timeZone: "Africa/Cairo" },
  SA: { currency: "SAR", timeZone: "Asia/Riyadh" },
};

export async function orgMoney(prisma: PrismaService, orgId: string): Promise<{ currency: string; timeZone: string }> {
  const t = await prisma.tenant.findUniqueOrThrow({ where: { id: orgId }, select: { marketCode: true, settings: true } });
  const market = MARKETS[t.marketCode.toUpperCase()];
  if (!market) throw new DomainError("MARKET_UNSUPPORTED", `No currency and time zone are set up for country ${t.marketCode}`, 422);
  const own = (t.settings as { currency?: unknown } | null)?.currency;
  return { currency: typeof own === "string" && /^[A-Z]{3}$/.test(own) ? own : market.currency, timeZone: market.timeZone };
}
