import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { MARKET_TZ, addDays, marketToday } from "../../common/dates";
import { evaluate, forecastSpread, predict, type DemandDay } from "./forecast.core";

/** Builds the stockout-adjusted daily history from the stock ledger and evaluates the forecast methods on it. Unit counts only, no PHI. */
@Injectable()
export class ForecastEvaluationService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Completed market days only (today is excluded). A drug's history starts at its first stock movement in the branch. */
  async series(orgId: string, branchId: string, days: number): Promise<Map<string, DemandDay[]>> {
    const today = marketToday();
    const start = addDays(today, -days);
    const rows = await this.prisma.$queryRaw<Array<{ drugId: string; day: Date; demand: bigint; inflow: bigint; net: bigint }>>`
      SELECT l."drugId", ((m."occurredAt" AT TIME ZONE 'UTC') AT TIME ZONE ${MARKET_TZ})::date AS day,
             GREATEST(COALESCE(-SUM(m."qtyDelta") FILTER (WHERE m.type IN ('SALE','DISPENSE','RETURN_FROM_CUSTOMER')),0), 0) AS demand,
             COALESCE(SUM(m."qtyDelta") FILTER (WHERE m."qtyDelta" > 0),0) AS inflow,
             COALESCE(SUM(m."qtyDelta"),0) AS net
      FROM "StockMovement" m JOIN "StockLot" l ON l.id = m."lotId"
      WHERE m."orgId" = ${orgId} AND m."branchId" = ${branchId} AND m.type NOT IN ('RESERVE','RELEASE_RESERVATION')
      GROUP BY 1, 2 ORDER BY 1, 2`;
    const byDrug = new Map<string, typeof rows>();
    for (const r of rows) (byDrug.get(r.drugId) ?? byDrug.set(r.drugId, []).get(r.drugId)!).push(r);
    const out = new Map<string, DemandDay[]>();
    for (const [drugId, moves] of byDrug) {
      const byDay = new Map(moves.map((m) => [m.day.toISOString().slice(0, 10), m]));
      let onHand = 0;
      const series: DemandDay[] = [];
      for (let d = moves[0]!.day; d < today; d = addDays(d, 1)) {
        const key = d.toISOString().slice(0, 10), m = byDay.get(key);
        const demand = Number(m?.demand ?? 0);
        if (d >= start) series.push({ date: key, units: demand, available: onHand > 0 || Number(m?.inflow ?? 0) > 0 || demand > 0 });
        onHand += Number(m?.net ?? 0);
      }
      out.set(drugId, series);
    }
    return out;
  }

  async evaluation(orgId: string, branchId: string, days: number, horizonDays: number) {
    const series = await this.series(orgId, branchId, days);
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: [...series.keys()] } }, select: { id: true, brandName: true, brandNameAr: true, strength: true } });
    const names = new Map(drugs.map((d) => [d.id, d]));
    const tomorrow = marketToday().toISOString().slice(0, 10);
    const items = [...series].map(([drugId, s]) => {
      const e = evaluate(s);
      const perDay = e.selected ? predict(e.selected, s, tomorrow) : null;
      const spread = forecastSpread(e, horizonDays), units = perDay === null ? null : Math.ceil(perDay * horizonDays);
      return { forecastRange: units === null || spread === null ? null : { low: Math.max(0, units - spread), high: units + spread }, drugId, brandName: names.get(drugId)?.brandName ?? drugId, brandNameAr: names.get(drugId)?.brandNameAr ?? null, strength: names.get(drugId)?.strength ?? "", ...e, forecastPerDay: perDay === null ? null : Math.round(perDay * 100) / 100, forecastUnits: perDay === null ? null : Math.ceil(perDay * horizonDays) };
    }).sort((a, b) => b.rawDailyMean - a.rawDailyMean);
    return { windowDays: days, horizonDays, basis: "Rolling-origin backtest on completed market days; days with no stock are excluded and customer returns are taken off the day they come back. Forecast values are estimates; the range is the typical error of the chosen method over the horizon.", kind: "ESTIMATE" as const, items };
  }
}
