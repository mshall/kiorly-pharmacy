import { marketToday } from "../../common/dates";
import { LINE_ORDER } from "../../common/line-order";
import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, notFound } from "../../common/errors";
import { D, money, round2 } from "../../common/money";
import { StockLedger, lockLotKey } from "./stock-ledger.service";
import { KERNEL, type MarketPackPort } from "../../kernel-adapter/ports";
import type { AuthUser } from "../../auth/auth-user";
import { parseGs1 } from "./gs1";
import { UomService } from "./uom.service";
import { TenantModeService } from "../../tenancy/tenant-mode.service";
import { ApprovalService, type ApprovalDto } from "../../auth/approval.service";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import { allocateLanded, bonusLineCost, weightedAverageCost, type LandedCharge } from "./costing/costing.core";

/** G01 S06: goods receipt applies the costing rules behind this flag (ships ON). */
export const RECEIVING_COSTING_FLAG = "pharmacy.receiving_costing";

export interface ReceiptLineInput {
  drugId?: string;
  /** GS1 scan string or plain GTIN: prefills drug, lot and expiry; explicit fields win. */
  scan?: string;
  lotNumber?: string;
  expiryDate?: string;
  quantity: number;
  unitCost: string;
  /** Required for cold-chain drugs (KPINV06). */
  temperatureC?: number;
  /** Receive in a pack unit defined for the drug (box, carton ...): quantity and unitCost are then per that unit. */
  uom?: string;
  /** Shelf location to put the lot on. */
  locationId?: string;
  /** Costing: free units on top of `quantity` (paid), discount on the paid units, line weight, ownership. */
  bonusQty?: number;
  discountPct?: string;
  weightKg?: string;
  ownership?: "OWNED" | "CONSIGNED";
}
export interface ReceiptInput {
  branchId: string;
  supplierId?: string;
  purchaseOrderId?: string;
  invoiceNo?: string;
  invoiceTotal?: string;
  /** Why a supplier invoice number already posted is received again (split delivery); needs po.approve. */
  splitDeliveryReason?: string;
  approval?: ApprovalDto;
  idempotencyKey?: string;
  /** Freight, duty and handling on the delivery, added to the lot costs (never to the supplier invoice). */
  landedCharges?: Array<{ name: string; amount: string; basis: LandedCharge["basis"] }>;
  lines: ReceiptLineInput[];
}

const startOfTodayUtc = () => marketToday();

/** One priced receipt line (G01 S06): everything is in base units; `capitalised` is the exact total taken into stock, `unitCost` its per-unit rounding. */
interface Costed { paid: Prisma.Decimal; paidBase: number; bonusBase: number; received: number; rebate: Prisma.Decimal; landedExtra: Prisma.Decimal; capitalised: Prisma.Decimal; unitCost: Prisma.Decimal; settleUnitCost: Prisma.Decimal; ownership: "OWNED" | "CONSIGNED" }

@Injectable()
export class ReceivingService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StockLedger) private readonly ledger: StockLedger,
    @Inject(KERNEL.marketPacks) private readonly packs: MarketPackPort,
    @Inject(UomService) private readonly uoms: UomService,
    @Inject(TenantModeService) private readonly modes: TenantModeService,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService,
  ) {}

  /** KPINV01 scan -> {drug, lot, expiry} prefill. Looks up by GTIN in the tenant's visible catalogue. */
  async resolveScan(orgId: string, code: string, db: Pick<Prisma.TransactionClient, "drug"> = this.prisma) {
    const g = parseGs1(code);
    const gtin = g.gtin ?? (/^\d{8,14}$/.test(code.trim()) ? code.trim() : undefined);
    const candidates = gtin ? [gtin, gtin.replace(/^0+/, ""), gtin.padStart(14, "0")] : [];
    const drug = gtin ? await db.drug.findFirst({ where: { gtin: { in: candidates }, OR: [{ orgId: null }, { orgId }] } }) : null;
    return { gtin: gtin ?? null, lotNumber: g.lot ?? null, expiryDate: g.expiry ?? null, drug };
  }

  async receive(user: AuthUser, input: ReceiptInput) {
    const { orgId } = user;
    if (input.idempotencyKey) {
      const prior = await this.prisma.goodsReceipt.findUnique({ where: { orgId_idempotencyKey: { orgId, idempotencyKey: input.idempotencyKey } }, include: { lines: { orderBy: LINE_ORDER } } });
      if (prior) return { ...prior, replayed: true };
    }
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId } });
    const pack = this.packs.get(tenant.marketCode);
    const supplierId = input.supplierId ?? undefined;
    const supplierRow = supplierId ? await this.prisma.supplier.findFirst({ where: { id: supplierId, orgId } }) : null;
    if (supplierId && !supplierRow) throw notFound("Supplier", supplierId);
    const po = input.purchaseOrderId ? await this.prisma.purchaseOrder.findFirst({ where: { id: input.purchaseOrderId, orgId, branchId: input.branchId }, include: { lines: { orderBy: LINE_ORDER } } }) : null;
    if (input.purchaseOrderId && !po) throw notFound("Purchase order", input.purchaseOrderId);
    if (po && (po.status === "CANCELLED" || po.status === "RECEIVED")) throw new DomainError("PO_CLOSED", `Purchase order is ${po.status}`, 409);
    if (!input.lines.length) throw new DomainError("NO_LINES", "A receipt needs at least one line", 400);

    // G01 S06 costing: inputs that change what a lot costs or who owns it need the flag; supplier rebate terms and weighted-average blending follow the same flag.
    const charges = input.landedCharges ?? [];
    const usesCosting = charges.length > 0 || input.lines.some((l) => (l.bonusQty ?? 0) > 0 || l.discountPct != null || l.weightKg != null || l.ownership === "CONSIGNED");
    const costingOn = this.flags.isEnabled(RECEIVING_COSTING_FLAG, { orgId, market: tenant.marketCode });
    if (usesCosting && !costingOn) throw new DomainError("FEATURE_DISABLED", "Receiving with bonus units, discounts, landed charges, weights or consignment is switched off for this organisation", 403, { key: RECEIVING_COSTING_FLAG });
    if (input.lines.some((l) => l.ownership === "CONSIGNED") && !(supplierId ?? po?.supplierId)) throw new DomainError("CONSIGNMENT_NEEDS_SUPPLIER", "Consigned stock must name the supplier that owns it", 400);
    const termsSupplier = supplierRow ?? (po?.supplierId ? await this.prisma.supplier.findFirst({ where: { id: po.supplierId, orgId } }) : null);
    const rebateFraction = costingOn && termsSupplier?.rebateInLotCost ? D(termsSupplier.rebatePct) : D(0);

    // A supplier invoice is posted to payables once. The same number with the same value again is a re-entry and needs a stated
    // split delivery approved by po.approve; the same number with a different value is a further delivery on that invoice.
    const valueOf = (total: unknown, lines: ReadonlyArray<{ quantity?: number; paidQty?: number | null; unitCost?: unknown }>) => (total ? D(total as string) : lines.reduce((sum, l) => sum.plus(D((l.unitCost ?? 0) as string).times(l.paidQty ?? l.quantity ?? 0)), D(0)));
    const invoiceNo = input.invoiceNo?.trim();
    const invoiceSupplier = supplierId ?? po?.supplierId ?? null;
    const guardInvoice = !!invoiceNo && !!invoiceSupplier && invoiceNo !== "OPENING-IMPORT";
    const splitReason = input.splitDeliveryReason?.trim();
    const splitApprovedBy = guardInvoice && splitReason && splitReason.length >= 5 ? await this.approvals.approver(user, "po.approve", input.approval) : null;

    return this.prisma.$transaction(async (tx) => {
      if (guardInvoice) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`invoice:${orgId}:${invoiceSupplier}:${invoiceNo.toLowerCase()}`}, 0))`;
        // the same request sent twice at once: the second waits here for the first to commit, then answers as a replay (never "duplicate invoice")
        if (input.idempotencyKey) {
          const raced = await tx.goodsReceipt.findUnique({ where: { orgId_idempotencyKey: { orgId, idempotencyKey: input.idempotencyKey } }, include: { lines: { orderBy: LINE_ORDER } } });
          if (raced) return { ...raced, replayed: true } as never;
        }
        const value = valueOf(input.invoiceTotal, input.lines);
        const same = await tx.goodsReceipt.findMany({ where: { orgId, supplierId: invoiceSupplier, invoiceNo: { equals: invoiceNo, mode: "insensitive" } }, include: { lines: true } });
        const posted = same.find((r) => valueOf(r.invoiceTotal, r.lines).equals(value));
        if (posted && !splitApprovedBy) throw new DomainError("DUPLICATE_SUPPLIER_INVOICE", `Invoice ${invoiceNo} from this supplier is already recorded; for a split delivery give a reason approved by someone allowed to approve purchases`, 409, { receiptId: posted.id });
        if (posted) await tx.auditLog.create({ data: { orgId, actorId: user.userId, action: "inventory.invoice_split_delivery", entityType: "GoodsReceipt", entityId: posted.id, meta: { invoiceNo, reason: splitReason, approvedBy: splitApprovedBy } } });
      }
      // Pass 1: resolve every line (scan, drug, pack factor) and, when costing applies, price the whole delivery: landed charges are shared over ALL lines, so no lot can be booked before every line is known.
      const prep: Array<{ scan: Awaited<ReturnType<ReceivingService["resolveScan"]>> | null; drugId: string; factor: number; costed: Costed | null }> = [];
      for (const rawLine of input.lines) {
        const scan = rawLine.scan ? await this.resolveScan(orgId, rawLine.scan, tx) : null;
        const drugId = rawLine.drugId ?? scan?.drug?.id;
        if (!drugId) throw new DomainError("DRUG_UNRESOLVED", "Line needs a drugId or a scan that matches the catalogue", 400);
        // pack conversion: 1 box = N base units; cost per base unit = box cost / N
        prep.push({ scan, drugId, factor: await this.uoms.factor(orgId, drugId, rawLine.uom, tx), costed: null });
      }
      const costedLines = usesCosting || rebateFraction.gt(0);
      let landedTotal = D(0);
      if (costedLines) {
        const priced = input.lines.map((l, i) => {
          if (!Number.isInteger(l.quantity) || l.quantity <= 0) throw new DomainError("INVALID_QUANTITY", "Quantity must be a positive integer", 400);
          try {
            const b = bonusLineCost({ paidQty: l.quantity, bonusQty: l.bonusQty ?? 0, unitPrice: l.unitCost, discountPct: l.discountPct });
            return { b, received: b.receivedQty * prep[i]!.factor, paidBase: l.quantity * prep[i]!.factor };
          } catch (e) { if (e instanceof RangeError) throw new DomainError("COSTING_INPUT_INVALID", e.message, 400); throw e; }
        });
        let landed;
        try {
          landed = allocateLanded(priced.map((p, i) => ({ id: String(i), qty: p.received, value: p.b.paid, weight: input.lines[i]!.weightKg })), charges.map((c) => ({ name: c.name, amount: c.amount, basis: c.basis })));
        } catch (e) { if (e instanceof RangeError) throw new DomainError("LANDED_BASIS_INVALID", e.message, 400); throw e; }
        priced.forEach((p, i) => {
          const rebate = round2(p.b.paid.mul(rebateFraction).div(100));
          const capitalised = landed[i]!.landedTotal.minus(rebate);
          const ownership = input.lines[i]!.ownership ?? "OWNED";
          prep[i]!.costed = { paid: p.b.paid, paidBase: p.paidBase, bonusBase: p.received - p.paidBase, received: p.received, rebate, landedExtra: landed[i]!.extra, capitalised, unitCost: round2(capitalised.div(p.received)), settleUnitCost: round2(p.b.paid.div(p.received)), ownership };
        });
        landedTotal = prep.reduce((a, p) => a.plus(p.costed!.landedExtra), D(0));
      }
      const receipt = await tx.goodsReceipt.create({
        data: { orgId, branchId: input.branchId, supplierId: supplierId ?? po?.supplierId ?? null, purchaseOrderId: po?.id, invoiceNo: invoiceNo || undefined, invoiceTotal: input.invoiceTotal, idempotencyKey: input.idempotencyKey, receivedBy: user.userId, landedTotal, costingApplied: costedLines, landedCharges: charges.length ? charges : undefined },
      });
      let total = D(0);
      let ownedTotal = D(0);
      const tolerance = D((await this.modes.settings(orgId, tx)).costVarianceTolerancePct ?? 5);
      const variances: Array<{ drugId: string; poUnitCost: string | null; prevUnitCost: string | null; unitCost: string; pctVsPo: number | null; pctVsPrev: number | null }> = [];
      const outLines: Array<{ lotId: string; drugId: string; quantity: number; status: string; unitCost?: string; bonusQty?: number; ownership?: string }> = [];
      for (const [lineNo, rawLine] of input.lines.entries()) {
        const { scan, drugId, factor, costed } = prep[lineNo]!;
        const baseLine = factor === 1 ? rawLine : { ...rawLine, quantity: rawLine.quantity * factor, unitCost: D(rawLine.unitCost).div(factor).toDecimalPlaces(2).toString() };
        // Costed line: `quantity` is everything that arrives (paid plus bonus); the lot is booked at the full cost per received unit, the invoice price stays on the receipt line.
        const line = costed ? { ...baseLine, quantity: costed.received } : baseLine;
        const lotUnitCost = costed ? costed.unitCost.toString() : line.unitCost;
        const ownership = costed?.ownership ?? "OWNED";
        const drug = await tx.drug.findFirst({ where: { id: drugId, OR: [{ orgId: null }, { orgId }] } });
        if (!drug) throw notFound("Drug", drugId);
        const lotNumber = (line.lotNumber ?? scan?.lotNumber ?? "").trim();
        const expiryStr = line.expiryDate ?? scan?.expiryDate;
        if (!lotNumber || !expiryStr) throw new DomainError("LOT_REQUIRED", "Lot number and expiry date are required", 400, { drugId });
        const expiryDate = new Date(`${expiryStr.slice(0, 10)}T00:00:00.000Z`);
        if (Number.isNaN(expiryDate.getTime())) throw new DomainError("INVALID_EXPIRY", "Invalid expiry date", 400);
        if (expiryDate < startOfTodayUtc()) throw new DomainError("EXPIRED_AT_RECEIPT", `Lot ${lotNumber} is already expired and cannot be received`, 409, { drugId, lotNumber });
        if (!Number.isInteger(line.quantity) || line.quantity <= 0) throw new DomainError("INVALID_QUANTITY", "Quantity must be a positive integer", 400);

        // KPINV06: cold-chain items need a temperature reading at receipt; an excursion quarantines the lot.
        let excursion = false;
        if (drug.coldChain) {
          if (line.temperatureC == null) throw new DomainError("TEMPERATURE_REQUIRED", "Cold-chain item: record the temperature at receipt", 400, { drugId });
          excursion = line.temperatureC < pack.coldChainRangeC.min || line.temperatureC > pack.coldChainRangeC.max;
        }
        // cost price variance: vs the PO line cost and vs the previous receipt cost (per base unit)
        const poLine = po?.lines.find((l) => l.drugId === drugId);
        const prev = await tx.stockLot.findFirst({ where: { orgId, drugId }, orderBy: { receivedAt: "desc" }, select: { unitCost: true } });
        const pct = (cmp: string, base: Prisma.Decimal | null | undefined) => (base && base.gt(0) ? Math.round(D(cmp).minus(base).div(base).mul(1000).toNumber()) / 10 : null);
        const pctVsPo = pct(line.unitCost, poLine?.unitCost), pctVsPrev = pct(lotUnitCost, prev?.unitCost);
        if ((pctVsPo != null && Math.abs(pctVsPo) > tolerance.toNumber()) || (pctVsPrev != null && Math.abs(pctVsPrev) > tolerance.toNumber())) variances.push({ drugId, poUnitCost: poLine ? money(poLine.unitCost) : null, prevUnitCost: prev ? money(prev.unitCost) : null, unitCost: money(line.unitCost), pctVsPo, pctVsPrev });
        // KPSUP03: a lot number under an ACTIVE recall for this drug is received as RECALLED.
        const recall = await tx.recallNotice.findFirst({ where: { orgId, status: "ACTIVE", drugId, lotNumbers: { has: lotNumber } } });

        // E26: serialise receipts of the same lot number (branch, drug, lot) so parallel receipts merge into one row instead of failing on the unique key
        await lockLotKey(tx, input.branchId, drugId, lotNumber);
        let lot = await tx.stockLot.findUnique({ where: { branchId_drugId_lotNumber: { branchId: input.branchId, drugId, lotNumber } } });
        if (lot) {
          if (lot.expiryDate.getTime() !== expiryDate.getTime()) throw new DomainError("LOT_EXPIRY_MISMATCH", `Lot ${lotNumber} already exists with a different expiry`, 409, { drugId, lotNumber });
          if (lot.ownership !== ownership) throw new DomainError("LOT_OWNERSHIP_MISMATCH", `Lot ${lotNumber} is ${lot.ownership.toLowerCase()} stock and cannot take ${ownership.toLowerCase()} units`, 409, { drugId, lotNumber });
          if (costingOn) {
            // R033 weighted average: the lot cost becomes the average of what is on the shelf and what arrives (read under the row lock, so a parallel sale cannot skew the weights).
            const cur = await this.ledger.lockLot(tx, lot.id, orgId);
            const blend = (old: unknown, add: string) => (cur.qtyOnHand > 0 ? weightedAverageCost([{ id: "shelf", qty: cur.qtyOnHand, unitCost: old as string }, { id: "new", qty: line.quantity, unitCost: add }])! : D(add));
            const nextCost = blend(cur.unitCost, lotUnitCost);
            const nextSettle = ownership === "CONSIGNED" && costed ? blend(cur.settleUnitCost ?? costed.settleUnitCost, costed.settleUnitCost.toString()) : null;
            if (!D(cur.unitCost).equals(nextCost) || (nextSettle && !D(cur.settleUnitCost ?? 0).equals(nextSettle))) {
              lot = await tx.stockLot.update({ where: { id: lot.id }, data: { unitCost: nextCost, ...(nextSettle ? { settleUnitCost: nextSettle } : {}) } });
            }
          }
        } else {
          lot = await tx.stockLot.create({
            data: {
              orgId, branchId: input.branchId, drugId, lotNumber, expiryDate, unitCost: lotUnitCost, supplierId: supplierId ?? po?.supplierId, purchaseOrderId: po?.id, supplierInvoiceNo: input.invoiceNo,
              ownership, settleUnitCost: ownership === "CONSIGNED" && costed ? costed.settleUnitCost : null,
              locationId: line.locationId,
              status: recall ? "RECALLED" : excursion ? "QUARANTINE" : "AVAILABLE",
              blockedReason: recall ? `Recall: ${recall.reason}` : excursion ? `Cold-chain excursion at receipt (${line.temperatureC}°C)` : null,
              blockedAt: recall || excursion ? new Date() : null, recallNoticeId: recall?.id, statusBeforeBlock: recall || excursion ? "AVAILABLE" : null,
            },
          });
        }
        await this.ledger.post(tx, { orgId, branchId: input.branchId, lotId: lot.id, type: "RECEIPT", quantity: line.quantity, performedBy: user.userId, refType: "GoodsReceipt", refId: receipt.id, reason: input.invoiceNo ? `Invoice ${input.invoiceNo}` : "Direct receipt" });
        if (drug.coldChain) await tx.coldChainReading.create({ data: { orgId, lotId: lot.id, temperatureC: line.temperatureC!, excursion, recordedBy: user.userId } });
        await tx.goodsReceiptLine.create({ data: { receiptId: receipt.id, lineNo, drugId, lotId: lot.id, quantity: line.quantity, unitCost: line.unitCost, poUnitCost: poLine?.unitCost, prevUnitCost: prev?.unitCost,
          ...(costed ? { paidQty: costed.paidBase, bonusQty: costed.bonusBase, discountPct: rawLine.discountPct, rebateAmount: costed.rebate, landedExtra: costed.landedExtra, capitalisedCost: costed.capitalised, weightKg: rawLine.weightKg, ownership } : {}) } });
        const lineValue = costed ? costed.paid : D(line.unitCost).mul(line.quantity);
        total = total.plus(lineValue);
        if (ownership === "OWNED") ownedTotal = ownedTotal.plus(lineValue);
        outLines.push({ lotId: lot.id, drugId, quantity: line.quantity, status: lot.status, ...(costed ? { unitCost: lotUnitCost, bonusQty: costed.bonusBase, ownership } : {}) });
        if (po) {
          const pl = po.lines.find((l) => l.drugId === drugId);
          // a PO line is ordered in paid units: bonus units never close it early
          if (pl) await tx.purchaseOrderLine.update({ where: { id: pl.id }, data: { qtyReceived: { increment: costed ? costed.paidBase : line.quantity } } });
        }
      }
      if (po) {
        const lines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
        const all = lines.every((l) => l.qtyReceived >= l.qtyOrdered);
        await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: all ? "RECEIVED" : "PARTIALLY_RECEIVED" } });
      }
      const sid = supplierId ?? po?.supplierId;
      const anyConsigned = prep.some((p) => p.costed?.ownership === "CONSIGNED");
      // consigned goods are not owned until sold: no payable for them at receipt (an invoice total, when the supplier gave one, is taken as written)
      if (sid && !(anyConsigned && !input.invoiceTotal && ownedTotal.isZero())) {
        const amount = input.invoiceTotal ? D(input.invoiceTotal) : round2(anyConsigned ? ownedTotal : total);
        await tx.supplierLedgerEntry.create({ data: { orgId, supplierId: sid, type: "INVOICE", amount, refType: "GoodsReceipt", refId: receipt.id, note: input.invoiceNo, createdBy: user.userId } });
        await tx.supplier.update({ where: { id: sid }, data: { balance: { increment: amount } } });
      }
      await tx.auditLog.create({ data: { orgId, actorId: user.userId, action: "inventory.receive", entityType: "GoodsReceipt", entityId: receipt.id, meta: { lines: outLines.length, total: money(total), poId: po?.id ?? null } } });
      if (costedLines) {
        const sumOf = (f: (c: Costed) => Prisma.Decimal) => prep.reduce((a, p) => a.plus(f(p.costed!)), D(0));
        await tx.auditLog.create({ data: { orgId, actorId: user.userId, action: "inventory.costing", entityType: "GoodsReceipt", entityId: receipt.id, meta: { lines: prep.length, bonusUnits: prep.reduce((a, p) => a + p.costed!.bonusBase, 0), rebate: money(sumOf((c) => c.rebate)), landed: money(landedTotal), consignedLines: prep.filter((p) => p.costed!.ownership === "CONSIGNED").length, capitalised: money(sumOf((c) => c.capitalised)) } } });
      }
      if (variances.length) await tx.auditLog.create({ data: { orgId, actorId: user.userId, action: "inventory.cost_variance", entityType: "GoodsReceipt", entityId: receipt.id, meta: { lines: variances.length, tolerancePct: tolerance.toNumber() } } });
      return { ...receipt, lines: outLines, total: money(total), variances, replayed: false } as never;
    }, { timeout: 30_000 }).catch((e) => {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && input.idempotencyKey) return this.prisma.goodsReceipt.findUniqueOrThrow({ where: { orgId_idempotencyKey: { orgId, idempotencyKey: input.idempotencyKey } } });
      throw e;
    });
  }
}
