import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { assemblePharmacyAdoptionSnapshot, type OrgWorkflowAgg } from "./adoption-signals.core";

@Injectable()
export class AdoptionSignalsService {
  constructor(private readonly prisma: PrismaService) {}

  async snapshotForMarket(market: string, windowDays: number, asOf = new Date()) {
    const marketCode = market.trim().toUpperCase() || "EG";
    const w = Math.min(90, Math.max(1, Math.trunc(windowDays)));
    const windowStart = new Date(asOf.getTime() - w * 86_400_000);

    const orgs = await this.prisma.tenant.findMany({
      where: { marketCode },
      select: { id: true },
    });
    const orgIds = orgs.map((o) => o.id);
    if (!orgIds.length) return assemblePharmacyAdoptionSnapshot({ market: marketCode, windowDays: w, rows: [], asOf });

    const [sales, disp] = await Promise.all([
      this.prisma.sale.groupBy({
        by: ["orgId"],
        where: { orgId: { in: orgIds }, status: "COMPLETED", soldAt: { gte: windowStart } },
        _count: { _all: true },
        _min: { soldAt: true },
        _max: { soldAt: true },
      }),
      this.prisma.dispensing.groupBy({
        by: ["orgId"],
        where: { orgId: { in: orgIds }, status: "DISPENSED", signedOffAt: { gte: windowStart } },
        _count: { _all: true },
        _min: { signedOffAt: true },
        _max: { signedOffAt: true },
      }),
    ]);

    const map = new Map<string, OrgWorkflowAgg>();
    const merge = (orgId: string, cnt: number, first: Date | null, last: Date | null) => {
      const cur = map.get(orgId);
      if (!cur) {
        map.set(orgId, { orgId, workflowsInWindow: cnt, firstAt: first, lastAt: last });
        return;
      }
      cur.workflowsInWindow += cnt;
      if (first && (!cur.firstAt || first < cur.firstAt)) cur.firstAt = first;
      if (last && (!cur.lastAt || last > cur.lastAt)) cur.lastAt = last;
    };
    for (const s of sales) merge(s.orgId, s._count._all, s._min.soldAt, s._max.soldAt);
    for (const d of disp) merge(d.orgId, d._count._all, d._min.signedOffAt, d._max.signedOffAt);

    return assemblePharmacyAdoptionSnapshot({ market: marketCode, windowDays: w, rows: [...map.values()], asOf });
  }
}