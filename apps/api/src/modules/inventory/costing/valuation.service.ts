import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../../../prisma/prisma.service";
import { money } from "../../../common/money";
import { valuation } from "./costing.core";

/** Stock valuation (G01 S06 R033, R034): owned stock is an asset, consigned stock is held for the supplier; the weighted average is across what is on the shelf. Read only. */
@Injectable()
export class ValuationService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async valuation(orgId: string, filter: { branchId?: string; drugId?: string }) {
    const lots = await this.prisma.stockLot.findMany({ where: { orgId, qtyOnHand: { gt: 0 }, ...(filter.branchId ? { branchId: filter.branchId } : {}), ...(filter.drugId ? { drugId: filter.drugId } : {}) }, select: { id: true, qtyOnHand: true, unitCost: true, ownership: true }, orderBy: { id: "asc" } });
    const v = valuation(lots.map((l) => ({ id: l.id, qty: l.qtyOnHand, unitCost: l.unitCost, ownership: l.ownership })));
    return { ownedQty: v.ownedQty, ownedValue: money(v.ownedValue), consignedQty: v.consignedQty, consignedValue: money(v.consignedValue), weightedAverage: v.weightedAverage ? money(v.weightedAverage) : null, lots: lots.length };
  }
}
