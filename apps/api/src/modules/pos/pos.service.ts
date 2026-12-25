import { marketToday } from "../../common/dates";
import { requireSecondPerson } from "../accounting/accounting.contract";
import { Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, badRequest, notFound } from "../../common/errors";
import { D, money, round2, sum } from "../../common/money";
import { StockLedger } from "../inventory/stock-ledger.service";
import { PriceService } from "../catalogue/price.service";
import { SalesService, type CartLine, type CheckoutInput } from "./sales.service";
import { ApprovalService, type ApprovalDto } from "../../auth/approval.service";
import { PspAdapter } from "../../platform/adapters/psp.adapter";
import type { PaymentMethod } from "../../generated/prisma/client";
import type { AuthUser } from "../../auth/auth-user";
import { KERNEL, type MarketPackPort } from "../../kernel-adapter/ports";
import { renderInvoiceA4Html, renderReceiptHtml, type ReceiptLang } from "./receipt-template";
import { TenantModeService } from "../../tenancy/tenant-mode.service";
import { adjustPoints, loyaltyConfig, pointsFor } from "../../common/loyalty";
import { SALE_LINE_ORDER } from "../../common/sale-line-order";

export interface SyncSaleInput extends Omit<CheckoutInput, "branchId" | "offline"> { clientCreatedAt: string }
export type SyncResult = { idempotencyKey: string; status: "APPLIED" | "DUPLICATE" | "CONFLICT"; saleId?: string; reason?: string; conflictId?: string; /** true: a manager already decided (the sale was discarded); the till keeps nothing to replay. */ resolved?: boolean };

@Injectable()
export class PosService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StockLedger) private readonly ledger: StockLedger,
    @Inject(PriceService) private readonly prices: PriceService,
    @Inject(SalesService) private readonly sales: SalesService,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(PspAdapter) private readonly psp: PspAdapter,
    @Inject(KERNEL.marketPacks) private readonly packs: MarketPackPort,
    @Inject(TenantModeService) private readonly modes: TenantModeService,
  ) {}

  /** KPPOS01 lookup by barcode / name: drug + price + FEFO lot + availability + substitutes when short. */
  async lookup(user: AuthUser, branchId: string, code: string) {
    if (typeof code !== "string" || !code.trim()) throw badRequest("LOOKUP_CODE_REQUIRED", "code is required"); // a missing code was a 500 (found by the E03 route sweep)
    const c = code.trim();
    const drug = await this.prisma.drug.findFirst({ where: { active: true, OR: [{ orgId: null }, { orgId: user.orgId }], AND: [{ OR: [{ gtin: c }, { gtin: c.padStart(14, "0") }, { gtin: c.replace(/^0+/, "") }] }] } });
    if (!drug) return { found: false as const };
    const price = await this.prices.priceAt(user.orgId, branchId, drug.id);
    const plan = await this.ledger.fefoPlan(this.prisma, user.orgId, branchId, drug.id, 1);
    const atp = await this.prisma.stockLot.aggregate({ where: { orgId: user.orgId, branchId, drugId: drug.id, status: { in: ["AVAILABLE", "RESERVED"] }, expiryDate: { gte: marketToday() } }, _sum: { qtyOnHand: true, qtyReserved: true } });
    const available = (atp._sum.qtyOnHand ?? 0) - (atp._sum.qtyReserved ?? 0);
    return { found: true as const, drug: { id: drug.id, brandName: drug.brandName, brandNameAr: drug.brandNameAr, strength: drug.strength, dosageForm: drug.dosageForm, rxOnly: drug.rxOnly, controlled: drug.controlledSchedule !== "NONE" }, price: price?.toFixed(2) ?? null, available, suggestedLot: plan.picks[0] ?? null, requiresPrescription: drug.rxOnly || drug.controlledSchedule !== "NONE" };
  }

  /** Cart preview: FEFO lots, prices, manual + promotion discounts (auto promos and coupons), VAT lines and totals. */
  async quote(user: AuthUser, branchId: string, lines: CartLine[], couponCodes: string[] = []) {
    let priced = await this.sales.priceCart(this.prisma, user, branchId, lines, new Date(), false);
    const pr = await this.sales.applyPromos(this.prisma, user, branchId, priced, couponCodes, new Date());
    priced = pr.lines;
    const t = this.sales.totals(priced);
    return {
      lines: priced.map((l) => ({ drugId: l.drugId, lotId: l.lotId, quantity: l.quantity, unitPrice: money(l.unitPrice), discount: money(l.discount), vatAmount: money(l.vatAmount) })),
      subtotal: money(t.subtotal), discountTotal: money(t.discountTotal), vatTotal: money(t.vatTotal), total: money(t.total),
      promotions: pr.applied.map((a) => ({ promoId: a.promoId, name: a.name, amount: money(a.amount), couponCode: a.couponCode ?? null })), invalidCoupons: pr.unusedCoupons,
    };
  }

  /** Offline bundle for the PWA cache: sellable (non-Rx, non-controlled) stocked items with current price + barcode. */
  async offlineBundle(user: AuthUser, branchId: string) {
    const rows = await this.prisma.$queryRaw<Array<{ id: string; brandName: string; brandNameAr: string | null; gtin: string | null; strength: string; dosageForm: string; available: bigint }>>`
      SELECT d.id, d."brandName", d."brandNameAr", d.gtin, d.strength, d."dosageForm", SUM(l."qtyOnHand" - l."qtyReserved") AS available
      FROM "StockLot" l JOIN "Drug" d ON d.id = l."drugId"
      WHERE l."orgId" = ${user.orgId} AND l."branchId" = ${branchId} AND l.status IN ('AVAILABLE','RESERVED') AND l."expiryDate" >= kx_today()
        AND l."qtyOnHand" - l."qtyReserved" > 0 AND d."rxOnly" = false AND d."controlledSchedule" = 'NONE'
      GROUP BY d.id ORDER BY d."brandName" LIMIT 5000`;
    const prices = await this.prices.pricesAt(user.orgId, branchId, rows.map((r) => r.id));
    return { generatedAt: new Date().toISOString(), items: rows.filter((r) => prices.has(r.id)).map((r) => ({ id: r.id, brandName: r.brandName, brandNameAr: r.brandNameAr, gtin: r.gtin, strength: r.strength, dosageForm: r.dosageForm, available: Number(r.available), price: prices.get(r.id)!.toFixed(2) })) };
  }

  // ---------------------------------------------------------------- returns & voids (KPPOS03)
  async returnItems(user: AuthUser, saleId: string, input: { lines: Array<{ saleLineId: string; quantity: number }>; reason: string; refundMethod: "CASH" | "CARD" | "INSTAPAY" | "FAWRY" | "WALLET" | "CUSTOMER_CREDIT"; approval?: ApprovalDto; idempotencyKey?: string }) {
    const approvedBy = await this.approvals.approver(user, "pos.refund_approve", input.approval);
    await requireSecondPerson(this.prisma, user.orgId, user.userId, approvedBy);
    const sale = await this.prisma.sale.findFirst({ where: { id: saleId, orgId: user.orgId }, include: { lines: { orderBy: SALE_LINE_ORDER }, returns: true, payments: true } });
    if (!sale) throw notFound("Sale", saleId);
    const requestKey = input.idempotencyKey?.trim() || null;
    if (requestKey && sale.returns.some((r) => r.requestKey === requestKey)) return this.replayReturn(user, sale, requestKey, approvedBy);
    if (sale.status === "VOIDED" || sale.status === "RETURNED") throw new DomainError("SALE_NOT_RETURNABLE", `Sale is ${sale.status}`, 409);
    // P07: the insurer paid part of this sale; a return needs the claim corrected first (NEEDS_HUMAN: the payer's rule for returned insured medicines)
    if (sale.payments.some((p) => p.method === "INSURANCE")) throw new DomainError("INSURED_SALE_RETURN", "This sale was partly paid by an insurer. Cancel or correct its claim before taking the return", 409);
    if (!input.lines.length) throw new DomainError("NO_LINES", "Select at least one line", 400);
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: sale.lines.map((l) => l.drugId) } } });
    const dm = new Map(drugs.map((d) => [d.id, d]));
    const result = await this.prisma.$transaction(async (tx) => {
      // E31: serialise returns of one sale; the pre-transaction snapshot above can be stale when two returns race (found by the ledger invariants suite)
      await tx.$queryRaw`SELECT id FROM "Sale" WHERE id = ${saleId} AND "orgId" = ${user.orgId} FOR UPDATE`;
      const locked = await tx.sale.findFirstOrThrow({ where: { id: saleId, orgId: user.orgId }, select: { status: true, returns: true } });
      if (locked.status === "VOIDED" || locked.status === "RETURNED") throw new DomainError("SALE_NOT_RETURNABLE", `Sale is ${locked.status}`, 409);
      sale.returns = locked.returns;
      // E30: a parallel retry with the same key that committed first wins; this one replays it
      if (requestKey && locked.returns.some((r) => r.requestKey === requestKey)) return null;
      let refundTotal = D(0);
      for (const rl of input.lines) {
        const line = sale.lines.find((l) => l.id === rl.saleLineId);
        if (!line) throw new DomainError("LINE_NOT_IN_SALE", "Line does not belong to this sale", 409);
        const drug = dm.get(line.drugId)!;
        if (drug.rxOnly || drug.controlledSchedule !== "NONE" || drug.coldChain) throw new DomainError("NOT_RESTOCKABLE", `${drug.brandName} cannot be returned to stock (Rx-only / controlled / cold-chain); use a manager adjustment`, 409);
        const already = sale.returns.filter((r) => r.saleLineId === line.id).reduce((a, r) => a + r.quantity, 0);
        if (!Number.isInteger(rl.quantity) || rl.quantity <= 0 || rl.quantity + already > line.quantity) throw new DomainError("RETURN_QUANTITY", `Cannot return ${rl.quantity}; ${line.quantity - already} returnable`, 409);
        const perUnit = line.unitPrice.minus(line.discount.div(line.quantity));
        const refund = round2(perUnit.mul(rl.quantity));
        refundTotal = refundTotal.plus(refund);
        // restock to the SAME lot (traceability). If that lot is blocked now it simply stays blocked.
        await this.ledger.post(tx, { orgId: user.orgId, branchId: sale.branchId, lotId: line.lotId, type: "RETURN_FROM_CUSTOMER", quantity: rl.quantity, performedBy: user.userId, reason: input.reason, refType: "SaleReturn", refId: sale.id });
        await tx.saleReturn.create({ data: { saleId, saleLineId: line.id, lotId: line.lotId, quantity: rl.quantity, refund, reason: input.reason, requestedBy: user.userId, approvedBy, refundMethod: input.refundMethod, requestKey } });
      }
      const all = await tx.saleReturn.findMany({ where: { saleId } });
      const fullyReturned = sale.lines.every((l) => all.filter((r) => r.saleLineId === l.id).reduce((a, r) => a + r.quantity, 0) >= l.quantity);
      await tx.sale.update({ where: { id: saleId }, data: { status: fullyReturned ? "RETURNED" : "PARTIALLY_RETURNED" } });
      if (input.refundMethod === "CUSTOMER_CREDIT") {
        if (!sale.customerAccountId) throw new DomainError("CUSTOMER_REQUIRED", "Sale has no customer account", 409);
        // Gate D (D2): a credit refund only reduces what the customer still owes; lock the account so two returns cannot both pass the check
        const [acct] = await tx.$queryRaw<Array<{ balance: Prisma.Decimal }>>`SELECT balance FROM "CustomerAccount" WHERE id = ${sale.customerAccountId} AND "orgId" = ${user.orgId} FOR UPDATE`;
        if (!acct || D(acct.balance).lt(refundTotal)) throw new DomainError("CREDIT_REFUND_EXCEEDS_BALANCE", `Only ${money(acct?.balance ?? 0)} is still owed on this account; refund the rest in cash or to the card`, 409, { balance: money(acct?.balance ?? 0), refund: money(refundTotal) });
        await tx.customerCreditEntry.create({ data: { orgId: user.orgId, accountId: sale.customerAccountId, kind: "PAYMENT", amount: refundTotal.neg(), saleId, note: "return", createdBy: user.userId } });
        await tx.customerAccount.update({ where: { id: sale.customerAccountId }, data: { balance: { decrement: refundTotal } } });
      }
      if (sale.patientId) {
        // loyalty: take back the points earned on the refunded value (never below zero)
        const cfg = loyaltyConfig(await this.modes.settings(user.orgId, tx));
        const cust = await tx.patientRef.findUnique({ where: { id: sale.patientId }, select: { loyaltyPoints: true, loyaltyTier: true } });
        const pts = cust ? Math.min(pointsFor(refundTotal, cust.loyaltyTier, cfg), cust.loyaltyPoints) : 0;
        if (pts > 0) await adjustPoints(tx, { orgId: user.orgId, patientId: sale.patientId, points: -pts, note: `Return on ${sale.receiptNo ?? saleId}`, by: user.userId, kind: "RETURN" }, cfg);
      }
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "sale.return", entityType: "Sale", entityId: saleId, meta: { refund: money(refundTotal), approvedBy, reason: input.reason } } });
      return refundTotal;
    });
    if (result === null) return this.replayReturn(user, (await this.prisma.sale.findFirstOrThrow({ where: { id: saleId }, include: { lines: { orderBy: SALE_LINE_ORDER }, returns: true, payments: true } })), requestKey!, approvedBy);
    await this.refundAtPsp(user, sale.payments, input.refundMethod, saleId, requestKey, result);
    return { refund: money(result), approvedBy, sale: await this.sales.getSale(user.orgId, saleId), replayed: false };
  }

  /**
   * E30: refund the PSP leg of a return with a DETERMINISTIC idempotency key (the request key, else the newest return row of this sale), so a retry never asks the
   * provider for a second refund. Mock PSP by default; the real adapter is unchanged and stays behind its own mode switch.
   */
  private async refundAtPsp(user: AuthUser, payments: Array<{ method: string; reference: string | null }>, method: string, saleId: string, requestKey: string | null, amount: Prisma.Decimal) {
    const original = payments.find((p) => p.method === method && p.reference);
    if (!original?.reference) return;
    const anchor = requestKey ?? (await this.prisma.saleReturn.findFirst({ where: { saleId }, orderBy: { createdAt: "desc" }, select: { id: true } }))?.id ?? "none";
    await this.psp.refund({ orgId: user.orgId, reference: original.reference, amount: money(amount), idempotencyKey: `return:${saleId}:${anchor}` });
  }

  /** E30: the same return request again: nothing is restocked or refunded twice; the PSP is asked again with the SAME key (idempotent there) in case the first answer was lost. */
  private async replayReturn(user: AuthUser, sale: { id: string; returns: Array<{ requestKey: string | null; refund: Prisma.Decimal; refundMethod: string }>; payments: Array<{ method: string; reference: string | null }> }, requestKey: string, approvedBy: string) {
    const mine = sale.returns.filter((r) => r.requestKey === requestKey);
    const total = mine.reduce((a, r) => a.plus(r.refund), D(0));
    await this.refundAtPsp(user, sale.payments, mine[0]!.refundMethod, sale.id, requestKey, total);
    return { refund: money(total), approvedBy, sale: await this.sales.getSale(user.orgId, sale.id), replayed: true };
  }

  async voidSale(user: AuthUser, saleId: string, reason: string, approval?: ApprovalDto) {
    const approvedBy = await this.approvals.approver(user, "pos.refund_approve", approval);
    await requireSecondPerson(this.prisma, user.orgId, user.userId, approvedBy);
    const sale = await this.prisma.sale.findFirst({ where: { id: saleId, orgId: user.orgId }, include: { lines: { orderBy: SALE_LINE_ORDER }, payments: true, returns: true } });
    if (!sale) throw notFound("Sale", saleId);
    if (sale.status !== "COMPLETED") throw new DomainError("SALE_NOT_VOIDABLE", `Sale is ${sale.status}`, 409);
    if (sale.dispensingId) throw new DomainError("DISPENSED_SALE", "A dispensed Rx sale cannot be voided; dispensing is a regulated record", 409);
    await this.prisma.$transaction(async (tx) => {
      // E31: only one void may win; the status read above is outside the transaction (found by the ledger invariants suite)
      await tx.$queryRaw`SELECT id FROM "Sale" WHERE id = ${saleId} AND "orgId" = ${user.orgId} FOR UPDATE`;
      const cur = await tx.sale.findFirstOrThrow({ where: { id: saleId, orgId: user.orgId }, select: { status: true } });
      if (cur.status !== "COMPLETED") throw new DomainError("SALE_NOT_VOIDABLE", `Sale is ${cur.status}`, 409);
      for (const l of sale.lines) await this.ledger.post(tx, { orgId: user.orgId, branchId: sale.branchId, lotId: l.lotId, type: "RETURN_FROM_CUSTOMER", quantity: l.quantity, performedBy: user.userId, reason: `Void: ${reason}`, refType: "SaleVoid", refId: sale.id });
      await tx.sale.update({ where: { id: saleId }, data: { status: "VOIDED", voidedBy: approvedBy, voidReason: reason, voidedAt: new Date() } });
      const credit = sum(sale.payments.filter((p) => p.method === "CUSTOMER_CREDIT").map((p) => p.amount));
      if (credit.gt(0) && sale.customerAccountId) {
        await tx.customerCreditEntry.create({ data: { orgId: user.orgId, accountId: sale.customerAccountId, kind: "PAYMENT", amount: credit.neg(), saleId, note: "void", createdBy: user.userId } });
        await tx.customerAccount.update({ where: { id: sale.customerAccountId }, data: { balance: { decrement: credit } } });
      }
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "sale.void", entityType: "Sale", entityId: saleId, meta: { approvedBy, reason, total: money(sale.total) } } });
    });
    for (const p of sale.payments) if (p.reference && p.method !== "CASH") await this.psp.refund({ orgId: user.orgId, reference: p.reference, amount: money(p.amount), idempotencyKey: `void:${saleId}` });
    return this.sales.getSale(user.orgId, saleId);
  }

  // ---------------------------------------------------------------- offline sync (KPPOS01, PH-SS03)
  /**
   * Applies a queue of offline sales IN ORDER. Idempotent per idempotencyKey. A sale that cannot be applied as queued (lot blocked since,
   * no stock, no price...) is NEVER dropped or silently forced: it becomes an unresolved SyncConflict for a manager to resolve.
   */
  async sync(user: AuthUser, branchId: string, queue: SyncSaleInput[]): Promise<SyncResult[]> {
    const results: SyncResult[] = [];
    for (const q of [...queue].sort((a, b) => a.clientCreatedAt.localeCompare(b.clientCreatedAt))) {
      const dup = await this.prisma.sale.findUnique({ where: { orgId_idempotencyKey: { orgId: user.orgId, idempotencyKey: q.idempotencyKey } } });
      if (dup) { results.push({ idempotencyKey: q.idempotencyKey, status: "DUPLICATE", saleId: dup.id }); continue; }
      const prior = await this.prisma.syncConflict.findUnique({ where: { orgId_idempotencyKey: { orgId: user.orgId, idempotencyKey: q.idempotencyKey } } });
      if (prior && !prior.resolved) { results.push({ idempotencyKey: q.idempotencyKey, status: "CONFLICT", reason: prior.reason, conflictId: prior.id }); continue; }
      // KUXF-05b POLICY-01: a resolved conflict without a sale is a manager DISCARD (FORCE creates the sale, caught as DUPLICATE above). It is final: never re-applied by a later replay.
      if (prior && prior.resolved) { results.push({ idempotencyKey: q.idempotencyKey, status: "CONFLICT", reason: "DISCARDED: a manager discarded this sale", conflictId: prior.id, resolved: true }); continue; }
      try {
        const r = await this.sales.checkout(user, { ...q, branchId, lines: q.lines.map((l) => ({ drugId: l.drugId, quantity: l.quantity, discount: l.discount })), offline: { clientCreatedAt: q.clientCreatedAt } });
        results.push({ idempotencyKey: q.idempotencyKey, status: r.replayed ? "DUPLICATE" : "APPLIED", saleId: r.sale.id });
      } catch (e) {
        const code = e instanceof DomainError ? e.code : "ERROR";
        const reason = `${code}: ${(e as Error).message}`;
        const c = await this.prisma.syncConflict.upsert({
          where: { orgId_idempotencyKey: { orgId: user.orgId, idempotencyKey: q.idempotencyKey } }, create: { orgId: user.orgId, branchId, idempotencyKey: q.idempotencyKey, reason, payload: q as unknown as Prisma.InputJsonValue }, update: { reason, payload: q as unknown as Prisma.InputJsonValue },
        });
        await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "pos.sync_conflict", entityType: "SyncConflict", entityId: c.id, meta: { code } } });
        results.push({ idempotencyKey: q.idempotencyKey, status: "CONFLICT", reason, conflictId: c.id });
      }
    }
    return results;
  }

  /**
   * W424: a manager-approved, final discard of an offline sale the device could not get accepted (the request itself was refused, 4xx). It is recorded as a resolved
   * SyncConflict without a sale, which the sync above already treats as final (a replay is never applied). A sale the server already applied is never discarded.
   */
  async discardFailedSale(user: AuthUser, branchId: string, idempotencyKey: string, reason: string, approval?: ApprovalDto) {
    const approvedBy = await this.approvals.approver(user, "pos.refund_approve", approval);
    return this.prisma.$transaction(async (tx) => {
      if (await tx.sale.findUnique({ where: { orgId_idempotencyKey: { orgId: user.orgId, idempotencyKey } } })) throw new DomainError("SALE_ALREADY_APPLIED", "The server already applied this sale; it cannot be discarded", 409);
      const prior = await tx.syncConflict.findUnique({ where: { orgId_idempotencyKey: { orgId: user.orgId, idempotencyKey } } });
      if (prior?.resolved) return { discarded: true, conflictId: prior.id, idempotencyKey };
      const c = prior
        ? await tx.syncConflict.update({ where: { id: prior.id }, data: { resolved: true, resolvedBy: approvedBy } })
        : await tx.syncConflict.create({ data: { orgId: user.orgId, branchId, idempotencyKey, reason: `DISCARDED_FAILED: ${reason.slice(0, 300)}`, payload: {} as Prisma.InputJsonValue, resolved: true, resolvedBy: approvedBy } });
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "pos.sync_failed_discard", entityType: "SyncConflict", entityId: c.id, meta: { approvedBy, reason: reason.slice(0, 300), hadConflict: !!prior } } });
      return { discarded: true, conflictId: c.id, idempotencyKey };
    });
  }

  /** W424: per key, does the server hold a final discard (resolved conflict, no sale) in this tenant? The device drops its tombstone only on `true`. */
  async acknowledgeDiscards(orgId: string, keys: string[]) {
    const uniq = [...new Set(keys)];
    const [conflicts, sales] = await Promise.all([
      this.prisma.syncConflict.findMany({ where: { orgId, idempotencyKey: { in: uniq }, resolved: true }, select: { idempotencyKey: true } }),
      this.prisma.sale.findMany({ where: { orgId, idempotencyKey: { in: uniq } }, select: { idempotencyKey: true } }),
    ]);
    const decided = new Set(conflicts.map((c) => c.idempotencyKey)); const applied = new Set(sales.map((s) => s.idempotencyKey));
    return uniq.map((idempotencyKey) => ({ idempotencyKey, acknowledged: decided.has(idempotencyKey) && !applied.has(idempotencyKey) }));
  }

  conflicts(orgId: string, includeResolved = false) {
    return this.prisma.syncConflict.findMany({ where: { orgId, ...(includeResolved ? {} : { resolved: false }) }, orderBy: { createdAt: "desc" }, take: 100 });
  }

  /** Manager resolution: FORCE re-applies the queued sale allowing negative stock (needs approval creds / perm); DISCARD records the decision. */
  async resolveConflict(user: AuthUser, id: string, action: "FORCE" | "DISCARD", approval?: ApprovalDto) {
    const c = await this.prisma.syncConflict.findFirst({ where: { id, orgId: user.orgId } });
    if (!c) throw notFound("Sync conflict", id);
    if (c.resolved) throw new DomainError("ALREADY_RESOLVED", "Conflict already resolved", 409);
    let saleId: string | undefined;
    if (action === "FORCE") {
      const q = c.payload as unknown as SyncSaleInput;
      const approver = await this.approvals.approver(user, "inventory.negative_stock", approval);
      const r = await this.sales.checkout(user, { ...q, branchId: c.branchId, approvedByOverride: approver, offline: { clientCreatedAt: q.clientCreatedAt } });
      saleId = r.sale.id;
    }
    await this.prisma.syncConflict.update({ where: { id }, data: { resolved: true, resolvedBy: user.userId } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "pos.sync_conflict_resolve", entityType: "SyncConflict", entityId: id, meta: { action, saleId: saleId ?? null } } });
    return { resolved: true, action, saleId };
  }

  // ---------------------------------------------------------------- receipts (KPPOS06)
  async receipt(orgId: string, saleId: string) {
    const sale = await this.sales.getSale(orgId, saleId);
    const [branch, tenant] = await Promise.all([this.prisma.branch.findUniqueOrThrow({ where: { id: sale.branchId } }), this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId } })]);
    const pack = this.packs.get(tenant.marketCode);
    const s = (tenant.settings ?? {}) as { receiptFooter?: string; receipt?: { header?: string; footer?: string; showVat?: boolean; showLicence?: boolean; logoText?: string } };
    const [customer, redemptions, earn] = await Promise.all([
      sale.patientId ? this.prisma.patientRef.findUnique({ where: { id: sale.patientId }, select: { displayName: true, customerNo: true, phone: true, loyaltyPoints: true, loyaltyTier: true } }) : null,
      this.prisma.promotionRedemption.findMany({ where: { saleId }, select: { promotionId: true, discountAmount: true } }),
      this.prisma.loyaltyEntry.findFirst({ where: { saleId, kind: "EARN" } }),
    ]);
    const promoNames = redemptions.length ? new Map((await this.prisma.promotion.findMany({ where: { id: { in: redemptions.map((r) => r.promotionId) } }, select: { id: true, name: true } })).map((p) => [p.id, p.name])) : new Map<string, string>();
    const byRate = new Map<string, { net: Prisma.Decimal; vat: Prisma.Decimal; gross: Prisma.Decimal }>();
    for (const l of sale.lines) { const k = l.vatRate.toString(); const gross = l.unitPrice.mul(l.quantity).minus(l.discount); const cur = byRate.get(k) ?? { net: D(0), vat: D(0), gross: D(0) }; byRate.set(k, { net: cur.net.plus(gross.minus(l.vatAmount)), vat: cur.vat.plus(l.vatAmount), gross: cur.gross.plus(gross) }); }
    return {
      template: { header: s.receipt?.header, showVat: s.receipt?.showVat, showLicence: s.receipt?.showLicence, logoText: s.receipt?.logoText }, customer: customer ? { name: customer.displayName, customerNo: customer.customerNo, phone: customer.phone } : null,
      loyalty: customer && earn ? { earned: earn.points, balance: customer.loyaltyPoints, tier: customer.loyaltyTier } : null, paper: s.receipt ? (s.receipt as { paper?: string }).paper ?? "80mm" : "80mm",
      discounts: redemptions.map((r) => ({ name: promoNames.get(r.promotionId) ?? "Promotion", amount: money(r.discountAmount) })),
      vatBreakdown: [...byRate].map(([rate, v]) => ({ rate, net: money(v.net), vat: money(v.vat), gross: money(v.gross) })),
      receiptNo: sale.receiptNo, soldAt: sale.soldAt, pharmacy: tenant.name, branch: branch.name, branchAddress: branch.address, licenceNo: branch.licenceNo, currency: pack.currency, vatLabel: pack.vat.label, vatLabelAr: pack.vat.labelAr,
      lines: sale.lines.map((l) => ({ name: l.drug?.brandName ?? l.drugId, nameAr: l.drug?.brandNameAr ?? null, strength: l.drug?.strength ?? null, lotNumber: l.lot.lotNumber, quantity: l.quantity, unitPrice: money(l.unitPrice), discount: money(l.discount), lineTotal: money(l.unitPrice.mul(l.quantity).minus(l.discount)), vatRate: l.vatRate.toString(), vatAmount: money(l.vatAmount) })),
      subtotal: money(sale.subtotal), discountTotal: money(sale.discountTotal), vatTotal: money(sale.vatTotal), total: money(sale.total),
      payments: sale.payments.map((p) => ({ method: p.method, amount: money(p.amount), reference: p.reference })), status: sale.status, footer: s.receipt?.footer ?? s.receiptFooter ?? null,
      /** Printed payment record only — the pharmacy issues its own fiscal documents; Kiorly submits nothing to any tax authority. */
      notice: { en: "Payment record. Not a tax invoice.", ar: "إيصال دفع. ليس فاتورة ضريبية." },
    };
  }

  /** `format`: thermal (80 mm) | a4 | default (tenant setting Settings > Receipt > paper). */
  async receiptHtml(orgId: string, saleId: string, lang: ReceiptLang, format?: "thermal" | "a4") {
    const r = await this.receipt(orgId, saleId);
    return (format ?? (r.paper === "a4" ? "a4" : "thermal")) === "a4" ? renderInvoiceA4Html(r as never, lang) : renderReceiptHtml(r as never, lang);
  }

  /** Exchange = approved return of some lines + a replacement sale, linked (Sale.exchangeOfSaleId). The replacement is validated (stock, price) BEFORE the return is posted. */
  async exchange(user: AuthUser, saleId: string, input: { returnLines: Array<{ saleLineId: string; quantity: number }>; reason: string; refundMethod: "CASH" | "CARD" | "INSTAPAY" | "FAWRY" | "WALLET" | "CUSTOMER_CREDIT"; approval?: ApprovalDto; newLines: CartLine[]; payments: Array<{ method: PaymentMethod; amount: string; walletRef?: string }>; idempotencyKey: string; couponCodes?: string[] }) {
    const original = await this.prisma.sale.findFirst({ where: { id: saleId, orgId: user.orgId } });
    if (!original) throw notFound("Sale", saleId);
    const dup = await this.prisma.sale.findUnique({ where: { orgId_idempotencyKey: { orgId: user.orgId, idempotencyKey: input.idempotencyKey } } });
    if (dup) return { replayed: true, replacement: await this.sales.getSale(user.orgId, dup.id), refund: null as string | null };
    await this.sales.priceCart(this.prisma, user, original.branchId, input.newLines, new Date(), false); // fails fast on stock / price / Rx-only problems
    const ret = await this.returnItems(user, saleId, { lines: input.returnLines, reason: `Exchange: ${input.reason}`, refundMethod: input.refundMethod, approval: input.approval });
    try {
      const r = await this.sales.checkout(user, { branchId: original.branchId, idempotencyKey: input.idempotencyKey, lines: input.newLines, payments: input.payments, customerAccountId: original.customerAccountId ?? undefined, patientId: original.patientId ?? undefined, exchangeOfSaleId: saleId, couponCodes: input.couponCodes });
      return { replayed: false, refund: ret.refund, replacement: r.sale, change: r.change };
    } catch (e) {
      const code = e instanceof DomainError ? e.code : "ERROR";
      throw new DomainError("EXCHANGE_REPLACEMENT_FAILED", `The return (${ret.refund}) was posted but the replacement sale failed (${code}). Retry the replacement as a normal sale.`, 409, { refund: ret.refund, cause: code });
    }
  }

  async getSale(orgId: string, id: string) { return this.sales.getSale(orgId, id); }

  async listSales(orgId: string, q: { branchId?: string; shiftId?: string; skip: number; take: number }) {
    const where: Prisma.SaleWhereInput = { orgId, ...(q.branchId ? { branchId: q.branchId } : {}), ...(q.shiftId ? { shiftId: q.shiftId } : {}) };
    const [items, total] = await Promise.all([this.prisma.sale.findMany({ where, include: { payments: true }, orderBy: { soldAt: "desc" }, skip: q.skip, take: q.take }), this.prisma.sale.count({ where })]);
    return { items, total };
  }
}
