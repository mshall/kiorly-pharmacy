import { PatientIdentityService } from "../customers/patient-identity";
import { kiorlyPeerBase } from "../../common/kiorly-peer";
import { listingPause } from "./kiorly-front-door.core";
import { PushService } from "../mobile/push.service";
import { Optional, Inject, Injectable, OnModuleInit } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, notFound } from "../../common/errors";
import { D, money, sum, type DecimalValue } from "../../common/money";
import type { AuthUser } from "../../auth/auth-user";
import { OutboxService } from "../../outbox/outbox.service";
import { InboxService } from "../../outbox/inbox.service";
import { DispenseHooks } from "../../common/dispense-hooks";
import { DispensingService } from "../dispensing/dispensing.service";
import { InventoryService } from "../inventory/inventory.service";
import { toMinor as kernelToMinor } from "@kiorly/commerce-kernel";
import { KERNEL, type MarketPackPort, type SettlementPort } from "../../kernel-adapter/ports";
import type { PrismaSettlement } from "../../kernel-adapter/kernel/pharmacy-kernel";
import { isMarketplaceExposable } from "../catalogue/kiorly-projection";
import { NotificationsService } from "../../platform/adapters/notifications.service";
import { directionsOf, mapPrescriber, mapQuantity, mapValidity, rxValidityDaysFor, skuCoveredBySignedLines, type ErxPrescriberIn, type SignedRxLine } from "../prescriptions/erx-intake.core";
import { PriceService } from "../catalogue/price.service";
import { dosageFormAr, projectDrugForMarketplace } from "../catalogue/kiorly-projection";
import { seal } from "../../common/secret-box";
import { MarketplaceRxRecheck } from "../dispensing/kiorly-rx-recheck.service";
import { acquisitionColumns, creditLinkOnce, parseAcquisitionBlock } from "../growth/acquisition-fact";
import { randomBytes } from "node:crypto";
import { UNNAMED_ORDER_PATIENT } from "../customers/patient-identity.contract";
import { guardedFetch } from "../../common/outbound-breaker";

/** E46 consumer name for the Kiorly order cancel callback (G-P1-05). */
export const ORDER_CANCEL_CONSUMER = "kiorly.order.cancel";
const toMinor = (v: DecimalValue) => Math.round(D(v).mul(100).toNumber());

export interface IngestOrderInput {
  orderId: string;
  branchId: string;
  customer?: { name?: string; phone?: string; address?: string };
  /** Kiorly patient subject (opaque). */
  patientRef?: string;
  prepaid?: boolean;
  lines: Array<{ sku: string; quantity: number; unitPrice: string }>;
  delivery?: { method: "PICKUP" | "DELIVERY"; address?: Record<string, unknown> };
  payment?: { reference?: string; totalMinor?: number; currency?: string };
  /** Either a Kiorly e-Rx (recordRef + verificationToken, verified with Kiorly) or an uploaded scan (prescriberName + scanRef). */
  prescription?: {
    patientRef?: string; recordRef?: string; verificationToken?: string; prescriberName?: string; prescriberLicenceNo?: string; issuedAt?: string; scanRef?: string;
    /** P0-6 (contracts 1.15.0): what the SIGNED prescription says; the Rx lines are built from `lines`, never from the ordered SKUs. */
    validUntil?: string; prescriber?: ErxPrescriberIn; source?: string; lines?: SignedRxLine[];
  };
  /** GRW-P4-B2 optional Kiorly acquisition block (contracts 1.12.0 `ProductAcquisitionBlock`); an invalid or foreign block is ignored, never an error. */
  acquisition?: unknown;
}

@Injectable()
export class MarketplaceService implements OnModuleInit {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(DispenseHooks) private readonly hooks: DispenseHooks,
    @Inject(DispensingService) private readonly dispensing: DispensingService,
    @Inject(InventoryService) private readonly inv: InventoryService,
    @Inject(KERNEL.settlement) private readonly settlement: SettlementPort,
    @Inject(KERNEL.marketPacks) private readonly packs: MarketPackPort,
    @Inject(NotificationsService) private readonly notify: NotificationsService,
    @Inject(PriceService) private readonly prices: PriceService,
    @Inject(PatientIdentityService) private readonly identity: PatientIdentityService,
    @Inject(MarketplaceRxRecheck) private readonly recheck: MarketplaceRxRecheck,
    @Inject(InboxService) private readonly inboxSvc: InboxService,
    @Optional() @Inject(PushService) private readonly push?: PushService,
  ) {}

  /** KPMKT05: DispenseCompleted fires from the dispensing transaction hook (outbox row commits atomically with the dispense). */
  onModuleInit() {
    this.inboxSvc.register("kiorly.order", (orgId, payload) => this.ingest(orgId, payload as IngestOrderInput));
    this.inboxSvc.register(ORDER_CANCEL_CONSUMER, (orgId, payload) => this.cancelByKiorly(orgId, (payload as { orderId: string }).orderId)); // G-P1-05: replay of a dead-lettered Kiorly cancel (idempotent on the order state) // E46 operator replay re-applies a dead-lettered order (ingest is idempotent on externalOrderId)
    this.hooks.register(async (tx, c) => {
      if (!c.kiorlyOrderRef) return;
      const order = await tx.kiorlyOrder.findFirst({ where: { id: c.kiorlyOrderRef, orgId: c.orgId }, include: { lines: true } });
      if (!order) return;
      await tx.kiorlyOrder.update({ where: { id: order.id }, data: { status: "DISPENSED", dispensingId: c.dispensingId } });
      await creditLinkOnce(tx, c.orgId, order.id, "completed", c.dispensedAt);
      const pharmacyId = await this.pharmacyId(tx, c.orgId);
      await this.outbox.enqueue({
        orgId: c.orgId, type: "DispenseCompleted", aggregateId: order.externalOrderId, dedupeKey: `DispenseCompleted:${order.id}`,
        data: { orderId: order.externalOrderId, pharmacyId, branchId: c.branchId, dispensedAt: c.dispensedAt.toISOString(), pharmacistSignoff: { userId: c.pharmacistId, signedAt: c.signedOffAt.toISOString() }, partial: order.lines.some((l) => l.qtyAccepted < l.qtyRequested), lines: order.lines.map((l) => ({ sku: l.drugId, quantityRequested: l.qtyRequested, quantityDispensed: Math.min(l.qtyAccepted, l.qtyRequested) })) }, // NOT order.status: markReady already moved PARTIALLY_ACCEPTED -> READY
      }, tx);
      // money path: idempotent settlement entry per fulfilled order (kernel seam)
      const { currency } = this.packs.get((await tx.tenant.findUniqueOrThrow({ where: { id: c.orgId }, select: { marketCode: true } })).marketCode);
      const entry = { orgId: c.orgId, orderRef: order.externalOrderId, orderValueMinor: kernelToMinor(c.saleTotal, currency), currency };
      // inside the dispensing transaction: write on its client when the settlement adapter can (the Pharmacy one can), never through the shared pool
      if ("recordFulfilledOrderIn" in this.settlement && typeof this.settlement.recordFulfilledOrderIn === "function") await (this.settlement as unknown as PrismaSettlement).recordFulfilledOrderIn(tx, entry);
      else await this.settlement.recordFulfilledOrder(entry);
    });
  }

  private async pharmacyId(db: Prisma.TransactionClient | PrismaService, orgId: string) {
    const t = await db.tenant.findUniqueOrThrow({ where: { id: orgId } });
    return t.externalOrgId ?? t.id;
  }

  // ------------------------------------------------------------------------------------------------ KPMKT01 opt-in
  async getSetting(orgId: string, branchId: string) {
    return (await this.prisma.branchMarketplaceSetting.findUnique({ where: { branchId } })) ?? { orgId, branchId, optedIn: false, deliveryRadiusKm: D(5), openingHours: null, prepMinutes: 30, slaMinutes: 10, latitude: null, longitude: null };
  }
  async listSettings(orgId: string) { return this.prisma.branchMarketplaceSetting.findMany({ where: { orgId } }); }
  async putSetting(user: AuthUser, branchId: string, d: { optedIn: boolean; deliveryRadiusKm?: string; openingHours?: Record<string, string[]>; prepMinutes?: number; slaMinutes?: number; latitude?: string; longitude?: string }) {
    const branch = await this.prisma.branch.findFirst({ where: { id: branchId, orgId: user.orgId } });
    if (!branch) throw notFound("Branch", branchId);
    const data = { optedIn: d.optedIn, deliveryRadiusKm: d.deliveryRadiusKm, openingHours: d.openingHours as Prisma.InputJsonValue | undefined, prepMinutes: d.prepMinutes, slaMinutes: d.slaMinutes, latitude: d.latitude, longitude: d.longitude, updatedAt: new Date() };
    const r = await this.prisma.branchMarketplaceSetting.upsert({ where: { branchId }, create: { orgId: user.orgId, branchId, ...data }, update: data });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "marketplace.settings", entityType: "Branch", entityId: branchId, meta: { optedIn: d.optedIn } } });
    return r;
  }

  // ------------------------------------------------------------------------------------------------ KPINV07 stock exposure (never controlled)
  async availability(orgId: string) {
    const { settings } = await this.optedInBranches(orgId);
    const branches = [];
    for (const s of settings) {
      const atp = await this.inv.atp(orgId, s.branchId);
      const drugs = await this.prisma.drug.findMany({ where: { id: { in: [...atp.keys()] } } });
      const items = drugs.filter((d) => isMarketplaceExposable(d)).map((d) => ({ sku: d.id, gtin: d.gtin, name: d.brandName, availableQty: atp.get(d.id) ?? 0, requiresPrescription: d.rxOnly }));
      branches.push({ branchId: s.branchId, deliveryRadiusKm: s.deliveryRadiusKm.toString(), prepMinutes: s.prepMinutes, openingHours: s.openingHours, items });
    }
    return { generatedAt: new Date().toISOString(), branches };
  }

  // ------------------------------------------------------------------------------------------------ KPMKT02 ingest + inbox
  async ingest(orgId: string, input: IngestOrderInput) {
    const dup = await this.prisma.kiorlyOrder.findUnique({ where: { orgId_externalOrderId: { orgId, externalOrderId: input.orderId } }, include: { lines: true } });
    if (dup) return { order: dup, replayed: true };
    if (listingPause((await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId }, select: { settings: true } })).settings)) throw new DomainError("LISTING_PAUSED", "This pharmacy paused its Kiorly listing and is not taking new orders", 409);
    const setting = await this.prisma.branchMarketplaceSetting.findFirst({ where: { orgId, branchId: input.branchId, optedIn: true } });
    if (!setting) throw new DomainError("BRANCH_NOT_OPTED_IN", "Branch is not accepting Kiorly orders", 409);
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: input.lines.map((l) => l.sku) }, OR: [{ orgId: null }, { orgId }] } });
    const dm = new Map(drugs.map((d) => [d.id, d]));
    for (const l of input.lines) {
      const d = dm.get(l.sku);
      if (!d) throw new DomainError("UNKNOWN_SKU", `Unknown sku ${l.sku}`, 422, { sku: l.sku });
      if (!isMarketplaceExposable(d)) throw new DomainError("CONTROLLED_NOT_ORDERABLE", "Controlled medicines can never be ordered through Kiorly", 422, { sku: l.sku });
    }
    // price authority is the pharmacy's own price book (KPCAT03): a stale Kiorly cart is refused, never silently re-priced
    const priced = await this.prices.pricesAt(orgId, input.branchId, input.lines.map((l) => l.sku));
    for (const l of input.lines) {
      const p = priced.get(l.sku);
      if (!p) throw new DomainError("NO_PRICE", `No price in force for ${l.sku}`, 422, { sku: l.sku });
      if (!p.equals(D(l.unitPrice))) throw new DomainError("PRICE_CHANGED", "The pharmacy price changed; re-quote the cart", 409, { sku: l.sku, unitPrice: money(p) });
    }
    const hasRx = input.lines.some((l) => dm.get(l.sku)!.rxOnly);
    const erx = input.prescription?.verificationToken && input.prescription.recordRef;
    if (hasRx && !input.prescription?.prescriberName && !erx) throw new DomainError("PRESCRIPTION_REQUIRED", "Rx items need a Kiorly prescription (recordRef + verificationToken) or prescription details", 422);
    // P0-6: when the order intent carries the lines of the signed prescription, every ordered Rx-only product must be covered by one of them
    const signedLines = (input.prescription?.lines ?? []).filter((l) => l && typeof l.name === "string");
    if (hasRx && signedLines.length) {
      for (const l of input.lines) {
        const d = dm.get(l.sku)!;
        if (d.rxOnly && !skuCoveredBySignedLines(d, signedLines)) throw new DomainError("SKU_NOT_ON_PRESCRIPTION", `${d.brandName} is not on the signed prescription`, 422, { sku: l.sku });
      }
    }
    const orderValue = sum(input.lines.map((l) => D(l.unitPrice).mul(l.quantity)));
    const created = await this.prisma.$transaction(async (tx) => {
      let prescriptionId: string | undefined;
      if (hasRx) {
        const p = input.prescription!;
        const orgSettings = (await tx.tenant.findUnique({ where: { id: orgId }, select: { settings: true } }))?.settings;
        const ext = p.patientRef ?? input.patientRef;
        const resolved = await this.identity.resolveExisting(tx, orgId, { externalId: ext, phone: input.customer?.phone, name: input.customer?.name });
        const patient = resolved.patient ?? await tx.patientRef.create({ data: { orgId, externalId: ext, displayName: input.customer?.name?.trim() || UNNAMED_ORDER_PATIENT, phone: input.customer?.phone } });
        if (!resolved.patient) await this.identity.auditSharedPhone(tx, orgId, null, patient.id, resolved.sharedPhoneWith, "kiorly_order");
        const issued = p.issuedAt ? new Date(p.issuedAt) : new Date();
        // P0-5/P0-6: a prescription block from contracts 1.15.0 (lines, validUntil or prescriber) is the signed copy: header and lines come from it.
        // An older intent keeps the previous behaviour (header placeholders, lines from the ordered SKUs).
        const signed = signedLines.length > 0 || !!p.prescriber || !!p.validUntil;
        const header = signed
          ? { ...mapPrescriber(p.prescriber ?? (p.prescriberName || p.prescriberLicenceNo ? { name: p.prescriberName, licenceNo: p.prescriberLicenceNo } : undefined), { name: "Kiorly e-Rx (clinic prescriber)", licenceNo: null, badge: false }), ...mapValidity({ validUntil: p.validUntil }, issued, rxValidityDaysFor(orgSettings)) }
          : { prescriberName: p.prescriberName ?? "Kiorly e-Rx (clinic prescriber)", prescriberLicenceNo: p.prescriberLicenceNo ?? (erx ? "KIORLY-ERX" : undefined), validUntil: new Date(issued.getTime() + rxValidityDaysFor(orgSettings) * 86_400_000) };
        const { prescriberMeta, ...headerRest } = header as typeof header & { prescriberMeta?: Record<string, unknown> | null };
        const rx = await tx.prescription.create({
          data: {
            orgId, branchId: input.branchId, source: "KIORLY_UPLOAD", patientId: patient.id,
            ...headerRest, ...(prescriberMeta ? { prescriberMeta: prescriberMeta as Prisma.InputJsonValue } : {}),
            issuedAt: issued, sourceRxRef: p.recordRef ?? p.scanRef, kiorlyOrderId: input.orderId,
          },
        });
        if (signedLines.length) {
          for (const l of signedLines) {
            const q = mapQuantity(l.quantity, l.quantitySource ?? "PRESCRIBER");
            const byName = l.activeIngredient ? null : await tx.drug.findFirst({ where: { OR: [{ orgId: null }, { orgId }], brandName: { equals: l.name, mode: "insensitive" }, active: true } });
            await tx.prescriptionLine.create({ data: { prescriptionId: rx.id, drugId: byName?.id ?? null, activeIngredient: l.activeIngredient ?? byName?.activeIngredient, strength: l.strength ?? byName?.strength, dosageForm: l.form ?? byName?.dosageForm, drugName: l.name, ...q, directions: directionsOf(l), controlled: false } });
          }
        } else {
          for (const l of input.lines.filter((x) => dm.get(x.sku)!.rxOnly)) {
            const d = dm.get(l.sku)!;
            await tx.prescriptionLine.create({ data: { prescriptionId: rx.id, drugId: d.id, activeIngredient: d.activeIngredient, strength: d.strength, dosageForm: d.dosageForm, drugName: d.brandName, quantity: l.quantity, controlled: false } });
          }
        }
        await this.recheck.remember(tx, orgId, rx.id, p.verificationToken); // P3-2: kept sealed so sign-off and completion can ask Kiorly again
        prescriptionId = rx.id;
      }
      const block = parseAcquisitionBlock(input.acquisition, "PHARMACY");
      const acq = block ? await acquisitionColumns(tx, orgId, block) : {};
      const o = await tx.kiorlyOrder.create({
        data: {
          ...acq,
          orgId, branchId: input.branchId, externalOrderId: input.orderId, hasRx, prescriptionId, customerName: input.customer?.name, customerPhone: input.customer?.phone, deliveryAddress: input.customer?.address ?? (input.delivery?.address ? JSON.stringify(input.delivery.address) : undefined), prepaid: input.prepaid ?? true,
          patientRef: input.patientRef, deliveryMethod: input.delivery?.method, paymentRef: input.payment?.reference,
          orderValue, slaDueAt: new Date(Date.now() + setting.slaMinutes * 60_000), lines: { create: input.lines.map((l) => ({ drugId: l.sku, qtyRequested: l.quantity, unitPrice: l.unitPrice })) },
        },
        include: { lines: true },
      });
      await tx.auditLog.create({ data: { orgId, action: "order.received", entityType: "KiorlyOrder", entityId: o.id, meta: { externalOrderId: input.orderId, hasRx, lines: input.lines.length, ...(block ? { acquisitionOrigin: block.origin } : {}) } } });
      await creditLinkOnce(tx, orgId, o.id, "orders");
      return o;
    });
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId } });
    const s = (tenant.settings ?? {}) as { ownerPhone?: string; defaultLocale?: "ar" | "en" };
    if (s.ownerPhone) await this.notify.send({ orgId, channel: "WHATSAPP", recipient: s.ownerPhone, template: "order.inbox", locale: s.defaultLocale ?? "ar", vars: { order: input.orderId, minutes: setting.slaMinutes }, refType: "KiorlyOrder", refId: created.id });
    void this.push?.sendTemplate(orgId, "order.received", { order: input.orderId, minutes: setting.slaMinutes }, { roles: ["PHARMACIST", "OWNER", "BRANCH_MANAGER"], branchId: created.branchId }, { orderId: created.id });
    return { order: created, replayed: false };
  }

  async inbox(orgId: string, q: { branchId?: string; status?: string }) {
    const orders = await this.prisma.kiorlyOrder.findMany({ where: { orgId, ...(q.branchId ? { branchId: q.branchId } : {}), ...(q.status ? { status: q.status as never } : {}) }, include: { lines: true }, orderBy: { createdAt: "desc" }, take: 100 });
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: orders.flatMap((o) => o.lines.map((l) => l.drugId)) } }, select: { id: true, brandName: true, brandNameAr: true, rxOnly: true } });
    const dm = new Map(drugs.map((d) => [d.id, d]));
    const now = Date.now();
    return orders.map((o) => ({ ...o, orderValue: money(o.orderValue), slaRemainingSeconds: o.status === "RECEIVED" ? Math.floor((o.slaDueAt.getTime() - now) / 1000) : null, slaBreached: o.status === "RECEIVED" && o.slaDueAt.getTime() < now, lines: o.lines.map((l) => ({ ...l, unitPrice: money(l.unitPrice), drug: dm.get(l.drugId) })) }));
  }

  async get(orgId: string, id: string) {
    const order = await this.prisma.kiorlyOrder.findFirst({ where: { id, orgId }, include: { lines: true } });
    if (!order) throw notFound("Order", id);
    return order;
  }

  // ------------------------------------------------------------------------------------------------ KPMKT02-04 accept / partial / reject
  async accept(user: AuthUser, id: string, lineAcceptances?: Array<{ lineId: string; qtyAccepted: number }>) {
    const order = await this.prisma.kiorlyOrder.findFirst({ where: { id, orgId: user.orgId }, include: { lines: true } });
    if (!order) throw notFound("Order", id);
    if (order.status !== "RECEIVED") throw new DomainError("BAD_STATE", `Order is ${order.status}`, 409);
    // KPMKT04 (safety): Rx orders need pharmacist validation BEFORE acceptance
    if (order.hasRx) {
      const rx = order.prescriptionId ? await this.prisma.prescription.findFirst({ where: { id: order.prescriptionId, orgId: user.orgId } }) : null;
      if (!rx || rx.status !== "VALIDATED" || !rx.validatedBy) throw new DomainError("RX_VALIDATION_REQUIRED", "A pharmacist must validate the prescription before the order can be accepted", 409, { prescriptionId: order.prescriptionId });
    }
    const want = order.lines.map((l) => ({ line: l, qty: Math.min(lineAcceptances?.find((a) => a.lineId === l.id)?.qtyAccepted ?? l.qtyRequested, l.qtyRequested) })).filter((x) => x.qty > 0);
    if (!want.length) throw new DomainError("NOTHING_ACCEPTED", "Accept at least one line or reject the order", 400);
    const atp = await this.inv.atp(user.orgId, order.branchId);
    const accepted = want.map((x) => ({ ...x, qty: Math.min(x.qty, atp.get(x.line.drugId) ?? 0) })).filter((x) => x.qty > 0);
    if (!accepted.length) throw new DomainError("NO_STOCK", "None of the requested items can be reserved; reject the order", 409);
    // lots are reserved through a Dispensing (FEFO + Rx safety checks + pharmacist sign-off still apply to marketplace orders)
    const disp = await this.dispensing.create(user, {
      branchId: order.branchId, prescriptionId: order.prescriptionId ?? undefined, kiorlyOrderId: order.id,
      items: accepted.map((a) => ({ drugId: a.line.drugId, quantity: a.qty })),
    });
    const full = accepted.length === order.lines.length && accepted.every((a) => a.qty === a.line.qtyRequested);
    // Compare-and-set RECEIVED -> ACCEPTED: Kiorly may have cancelled (or the SLA sweep expired / a colleague rejected) the order while the dispensing was being built.
    // An unconditional update here used to flip a CANCELLED order back to ACCEPTED (patient refunded, pharmacy preparing it). The loser releases its reservation.
    try {
      await this.prisma.$transaction(async (tx) => {
        const won = await tx.kiorlyOrder.updateMany({ where: { id, status: "RECEIVED" }, data: { status: full ? "ACCEPTED" : "PARTIALLY_ACCEPTED", respondedAt: new Date(), respondedBy: user.userId, dispensingId: disp.id } });
        if (!won.count) throw new DomainError("BAD_STATE", "Order is no longer open (cancelled, rejected or expired while it was being accepted)", 409);
        for (const a of accepted) await tx.kiorlyOrderLine.update({ where: { id: a.line.id }, data: { qtyAccepted: a.qty } });
        await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "order.accept", entityType: "KiorlyOrder", entityId: id, meta: { partial: !full, dispensingId: disp.id } } });
      });
    } catch (e) {
      await this.dispensing.cancel(user, disp.id, "Order no longer open when accepted").catch(() => undefined); // release the FEFO reservations
      throw e;
    }
    return { order: await this.get(user.orgId, id), dispensing: disp };
  }

  async reject(user: AuthUser, id: string, reason: string, reasonCode?: string) {
    const order = await this.prisma.kiorlyOrder.findFirst({ where: { id, orgId: user.orgId } });
    if (!order) throw notFound("Order", id);
    if (!["RECEIVED", "ACCEPTED", "PARTIALLY_ACCEPTED", "READY", "OUT_FOR_DELIVERY"].includes(order.status)) throw new DomainError("BAD_STATE", `Order is ${order.status}`, 409);
    if (order.dispensingId) await this.dispensing.cancel(user, order.dispensingId, `Order rejected: ${reason}`);
    await this.prisma.$transaction(async (tx) => {
      const won = await tx.kiorlyOrder.updateMany({ where: { id, status: order.status }, data: { status: "REJECTED", rejectionReason: reason, rejectionCode: reasonCode, respondedAt: new Date(), respondedBy: user.userId } }); // compare-and-set: never overwrite a concurrent cancel
      if (!won.count) throw new DomainError("BAD_STATE", "Order changed while it was being rejected; reload", 409);
      await this.outbox.enqueue({ orgId: user.orgId, type: "OrderRejected", aggregateId: order.externalOrderId, dedupeKey: `OrderRejected:${order.id}`, data: { orderId: order.externalOrderId, pharmacyId: await this.pharmacyId(tx, user.orgId), rejectedAt: new Date().toISOString(), reason, ...(reasonCode ? { reasonCode } : {}) } }, tx);
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "order.reject", entityType: "KiorlyOrder", entityId: id, meta: { reasonCode: reasonCode ?? null } } });
    });
    return this.get(user.orgId, id);
  }

  /** OrderReady: requires the pharmacist sign-off on the linked dispensing (contract field pharmacistSignoff is mandatory). */
  async markReady(user: AuthUser, id: string) {
    const order = await this.prisma.kiorlyOrder.findFirst({ where: { id, orgId: user.orgId } });
    if (!order) throw notFound("Order", id);
    if (!["ACCEPTED", "PARTIALLY_ACCEPTED"].includes(order.status) || !order.dispensingId) throw new DomainError("BAD_STATE", `Order is ${order.status}`, 409);
    const d = await this.prisma.dispensing.findUniqueOrThrow({ where: { id: order.dispensingId } });
    if (d.status !== "SIGNED_OFF" || !d.pharmacistId || !d.signedOffAt) throw new DomainError("SIGNOFF_REQUIRED", "A pharmacist must sign off the dispensing before the order is ready", 409);
    await this.prisma.$transaction(async (tx) => {
      // compare-and-set (E16 closure): a Kiorly cancel or a reject that committed after the read above wins; READY never overwrites CANCELLED and no OrderReady follows it
      const [disp] = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM "Dispensing" WHERE id = ${order.dispensingId} FOR UPDATE`;
      const moved = disp?.status === "SIGNED_OFF" ? await tx.kiorlyOrder.updateMany({ where: { id, orgId: user.orgId, status: { in: ["ACCEPTED", "PARTIALLY_ACCEPTED"] }, dispensingId: order.dispensingId }, data: { status: "READY", readyAt: new Date() } }) : { count: 0 };
      if (!moved.count) throw new DomainError("BAD_STATE", "The order changed while it was being marked ready (cancelled, rejected or re-picked); reload", 409);
      await this.outbox.enqueue({
        orgId: user.orgId, type: "OrderReady", aggregateId: order.externalOrderId, dedupeKey: `OrderReady:${order.id}`,
        data: { orderId: order.externalOrderId, pharmacyId: await this.pharmacyId(tx, user.orgId), branchId: order.branchId, readyAt: new Date().toISOString(), pharmacistSignoff: { userId: d.pharmacistId!, signedAt: d.signedOffAt!.toISOString() } },
      }, tx);
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "order.ready", entityType: "KiorlyOrder", entityId: id } });
    });
    // Tell the customer (WhatsApp; no clinical detail). A provider failure is recorded on the notification and never fails the order.
    if (order.customerPhone) {
      const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: user.orgId } });
      const locale = ((tenant.settings ?? {}) as { defaultLocale?: "ar" | "en" }).defaultLocale ?? "ar";
      const method = order.deliveryMethod === "DELIVERY" ? (locale === "ar" ? "التوصيل" : "delivery") : locale === "ar" ? "الاستلام" : "pickup";
      await this.notify.send({ orgId: user.orgId, channel: "WHATSAPP", recipient: order.customerPhone, template: "order.ready", locale, vars: { pharmacy: tenant.name, order: order.externalOrderId, method }, refType: "KiorlyOrder", refId: order.id }).catch(() => undefined);
    }
    return this.get(user.orgId, id);
  }

  /**
   * OUT_FOR_DELIVERY (1.8.0): a READY order with deliveryMethod DELIVERY is handed to the courier. Emits OrderOutForDelivery (Kiorly mirrors the state
   * and notifies the patient); the dispense (DispenseCompleted) still completes the order on hand-over. Pickup orders can never take this step.
   */
  async markOutForDelivery(user: AuthUser, id: string, d: { estimatedMinutes?: number } = {}) {
    const order = await this.prisma.kiorlyOrder.findFirst({ where: { id, orgId: user.orgId } });
    if (!order) throw notFound("Order", id);
    if (order.deliveryMethod !== "DELIVERY") throw new DomainError("NOT_A_DELIVERY_ORDER", "Only delivery orders can be sent out for delivery", 409);
    if (order.status === "OUT_FOR_DELIVERY") return this.get(user.orgId, id); // idempotent
    if (order.status !== "READY") throw new DomainError("BAD_STATE", `Order is ${order.status}; it must be READY first`, 409);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.kiorlyOrder.updateMany({ where: { id, orgId: user.orgId, status: "READY" }, data: { status: "OUT_FOR_DELIVERY", outForDeliveryAt: now } });
      if (!moved.count) return;
      await this.outbox.enqueue({
        orgId: user.orgId, type: "OrderOutForDelivery", aggregateId: order.externalOrderId, dedupeKey: `OrderOutForDelivery:${order.id}`,
        data: { orderId: order.externalOrderId, pharmacyId: await this.pharmacyId(tx, user.orgId), branchId: order.branchId, outForDeliveryAt: now.toISOString(), ...(d.estimatedMinutes ? { estimatedDeliveryMinutes: d.estimatedMinutes } : {}), dispatchedBy: { userId: user.userId } },
      }, tx);
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "order.out_for_delivery", entityType: "KiorlyOrder", entityId: id } });
    });
    if (order.customerPhone) {
      const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: user.orgId } });
      const locale = ((tenant.settings ?? {}) as { defaultLocale?: "ar" | "en" }).defaultLocale ?? "ar";
      await this.notify.send({ orgId: user.orgId, channel: "WHATSAPP", recipient: order.customerPhone, template: "order.out_for_delivery", locale, vars: { pharmacy: tenant.name, order: order.externalOrderId }, refType: "KiorlyOrder", refId: order.id }).catch(() => undefined);
    }
    return this.get(user.orgId, id);
  }

  /** Kiorly cancels an order (HMAC). Releases the reservations. */
  async cancelByKiorly(orgId: string, externalOrderId: string) {
    // Compare-and-set against the state that was read: if the pharmacist accepted (or rejected) the order between the read and the write, re-read and cancel the
    // dispensing that appeared, instead of overwriting ACCEPTED with CANCELLED and leaving its lot reservations behind.
    for (let attempt = 0; attempt < 4; attempt++) {
      const order = await this.prisma.kiorlyOrder.findUnique({ where: { orgId_externalOrderId: { orgId, externalOrderId } } });
      if (!order) throw notFound("Order", externalOrderId);
      if (order.status === "DISPENSED") throw new DomainError("ALREADY_DISPENSED", "Order already dispensed", 409);
      // idempotent: an order that already ended (rejected by us, expired, or cancelled before) is not flipped to CANCELLED
      if (["REJECTED", "EXPIRED", "CANCELLED"].includes(order.status)) return { status: order.status };
      if (order.dispensingId && ["ACCEPTED", "PARTIALLY_ACCEPTED", "READY", "OUT_FOR_DELIVERY"].includes(order.status)) {
        const sys = await this.prisma.staffUser.findFirst({ where: { orgId, role: "OWNER" } });
        if (sys) await this.dispensing.cancel({ userId: sys.id, orgId, role: sys.role, displayName: sys.displayName, branchId: null, market: "EG", edition: "LITE", pharmacistLicenceNo: null, mfa: false }, order.dispensingId, "Cancelled by Kiorly").catch((e) => { if (e?.code !== "BAD_STATE" && e?.status !== 409) throw e; });
      }
      const won = await this.prisma.kiorlyOrder.updateMany({ where: { id: order.id, status: order.status, dispensingId: order.dispensingId }, data: { status: "CANCELLED" } });
      if (!won.count) continue; // the order moved while we were cancelling: look again
      await this.prisma.auditLog.create({ data: { orgId, action: "order.cancel_by_kiorly", entityType: "KiorlyOrder", entityId: order.id } });
      return { status: "CANCELLED" };
    }
    throw new DomainError("ORDER_BUSY", "The order is being changed; try again", 409);
  }

  /** SLA sweep: unanswered orders past their SLA are rejected with SLA_EXPIRED (event to Kiorly). */
  async expireOverdue(orgId?: string): Promise<{ expired: number }> {
    const overdue = await this.prisma.kiorlyOrder.findMany({ where: { ...(orgId ? { orgId } : {}), status: "RECEIVED", slaDueAt: { lt: new Date() } } });
    for (const o of overdue) {
      await this.prisma.$transaction(async (tx) => {
        const won = await tx.kiorlyOrder.updateMany({ where: { id: o.id, status: "RECEIVED" }, data: { status: "EXPIRED", rejectionCode: "SLA_EXPIRED", rejectionReason: "No response within SLA" } });
        if (!won.count) return; // accepted, rejected or cancelled meanwhile: not expired
        await this.outbox.enqueue({ orgId: o.orgId, type: "OrderRejected", aggregateId: o.externalOrderId, dedupeKey: `OrderRejected:${o.id}`, data: { orderId: o.externalOrderId, pharmacyId: await this.pharmacyId(tx, o.orgId), rejectedAt: new Date().toISOString(), reason: "No response within SLA", reasonCode: "SLA_EXPIRED" } }, tx);
      });
    }
    return { expired: overdue.length };
  }

  // ------------------------------------------------------------------------------------------------ Kiorly catalogue / quote / Rx validation (1.4.0)
  private async optedInBranches(orgId: string, branchId?: string) {
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId } });
    // the owner paused the whole Kiorly listing: nothing is offered (the per-branch settings are untouched and come back on resume)
    const settings = listingPause(tenant.settings) ? [] : await this.prisma.branchMarketplaceSetting.findMany({ where: { orgId, optedIn: true, ...(branchId ? { branchId } : {}) } });
    const branches = await this.prisma.branch.findMany({ where: { orgId, id: { in: settings.map((x) => x.branchId) }, active: true } });
    return { settings, branches, tenant };
  }

  /** GET /pharmacies: opted-in branches. `id` is the branch id (= Kiorly pharmacyId). Delivery fee is tenant config (NEEDS_HUMAN #22). */
  async pharmacies(orgId: string) {
    const { settings, branches, tenant } = await this.optedInBranches(orgId);
    const fee = Number(((tenant.settings ?? {}) as { kiorlyDeliveryFeeMinor?: number }).kiorlyDeliveryFeeMinor ?? 0);
    return {
      items: settings.flatMap((s) => {
        const b = branches.find((x) => x.id === s.branchId);
        if (!b) return [];
        const radius = Number(s.deliveryRadiusKm.toString());
        return [{ id: b.id, name: `${tenant.name} - ${b.name}`, delivery: { enabled: radius > 0, feeMinor: fee, radiusKm: radius }, pickup: true, prepMinutes: s.prepMinutes }];
      }),
    };
  }

  /** GET /catalogue: sellable ATP items with prices (minor units); controlled medicines are never returned (KPRX05). */
  async catalogue(orgId: string, q: { q?: string; branchId?: string }) {
    const { settings } = await this.optedInBranches(orgId, q.branchId);
    const items: Array<Record<string, unknown>> = [];
    for (const s of settings) {
      const atp = await this.inv.atp(orgId, s.branchId);
      const needle = q.q?.trim();
      const drugs = await this.prisma.drug.findMany({
        where: { id: { in: [...atp.keys()] }, active: true, controlledSchedule: "NONE", ...(needle ? { OR: [{ brandName: { contains: needle, mode: "insensitive" } }, { activeIngredient: { contains: needle, mode: "insensitive" } }, { brandNameAr: { contains: needle } }] } : {}) },
        take: 100, orderBy: { brandName: "asc" },
      });
      const priced = await this.prices.pricesAt(orgId, s.branchId, drugs.map((d) => d.id));
      for (const d of drugs) {
        const p = priced.get(d.id);
        const proj = projectDrugForMarketplace(d);
        if (!p || !proj) continue; // unpriced items cannot be promised
        items.push({ pharmacyId: s.branchId, sku: d.id, name: d.brandName, ...(d.brandNameAr ? { nameAr: d.brandNameAr } : {}), activeIngredient: d.activeIngredient, strength: d.strength, form: d.dosageForm, ...(dosageFormAr(d.dosageForm) ? { formAr: dosageFormAr(d.dosageForm) } : {}), priceMinor: toMinor(p), rxRequired: d.rxOnly, controlled: false, available: (atp.get(d.id) ?? 0) > 0, availableQty: atp.get(d.id) ?? 0 });
      }
    }
    return { items };
  }

  /** POST /catalogue/quote: authoritative prices + availability (ATP) for a cart. Controlled lines are flagged, never promised. */
  async quote(orgId: string, b: { pharmacyId: string; items: Array<{ sku: string; qty: number }>; delivery?: { method?: string } }) {
    const { settings, branches, tenant } = await this.optedInBranches(orgId, b.pharmacyId);
    if (!settings.length || !branches.length) throw new DomainError("BRANCH_NOT_OPTED_IN", "Branch is not accepting Kiorly orders", 409);
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: b.items.map((i) => i.sku) }, OR: [{ orgId: null }, { orgId }] } });
    const dm = new Map(drugs.map((d) => [d.id, d]));
    const atp = await this.inv.atp(orgId, b.pharmacyId);
    const priced = await this.prices.pricesAt(orgId, b.pharmacyId, drugs.map((d) => d.id));
    const items = b.items.map((i) => {
      const d = dm.get(i.sku);
      if (!d) throw new DomainError("UNKNOWN_SKU", `Unknown sku ${i.sku}`, 422, { sku: i.sku });
      const controlled = d.controlledSchedule !== "NONE";
      const p = priced.get(d.id);
      return { sku: d.id, name: d.brandName, ...(d.brandNameAr ? { nameAr: d.brandNameAr } : {}), strength: d.strength, form: d.dosageForm, ...(dosageFormAr(d.dosageForm) ? { formAr: dosageFormAr(d.dosageForm) } : {}), qty: i.qty, unitPriceMinor: p ? toMinor(p) : 0, rxRequired: d.rxOnly, controlled, available: !controlled && !!p && d.active && (atp.get(d.id) ?? 0) >= i.qty };
    });
    const fee = Number(((tenant.settings ?? {}) as { kiorlyDeliveryFeeMinor?: number }).kiorlyDeliveryFeeMinor ?? 0);
    return { items, ...(b.delivery?.method === "DELIVERY" ? { delivery: { feeMinor: fee } } : {}) };
  }

  /** Where Kiorly lives for this tenant (Rx token verification). */
  private async kiorlyBase(orgId: string): Promise<string | null> {
    const c = await this.prisma.integrationClient.findFirst({ where: { orgId, active: true }, orderBy: { createdAt: "asc" } });
    return kiorlyPeerBase("rx-verify", c?.kiorlyBaseUrl); // W484: null in production with no host configured
  }

  private async verifyWithKiorly(orgId: string, token: string): Promise<{ valid: boolean; status?: string; clinicId?: string; signedAt?: string } | null> {
    try {
      const base = await this.kiorlyBase(orgId);
      if (!base) return null; // W484: no Kiorly host configured: stay PENDING for manual verification, nothing is sent
      // P0-6: kxrx2 order tokens may be bound to one pharmacy; present our own id (the one Kiorly knows us by) as p
      const pharmacyId = await this.pharmacyId(this.prisma, orgId);
      const res = await guardedFetch("marketplace.rx-verify", `${base}/api/v1/rx/verify?t=${encodeURIComponent(token)}&p=${encodeURIComponent(pharmacyId)}`, { signal: AbortSignal.timeout(5000) });
      return res.ok ? ((await res.json()) as { valid: boolean; status?: string; clinicId?: string; signedAt?: string }) : null;
    } catch {
      return null; // Kiorly unreachable: stay PENDING, the pharmacist can verify manually
    }
  }

  /**
   * eRx hand-off state for Kiorly (patient changes pharmacy): READ ONLY. Per prescription id (the id the Clinic put on PrescriptionIssued): whether this pharmacy holds it, whether anything was
   * dispensed (a quantity above zero or a DISPENSED dispensing: the hand-off can no longer be withdrawn) and whether a dispensing is in progress (reserved or signed off). Ids and flags only.
   */
  async erxHandoffState(orgId: string, ids: string[]): Promise<{ items: Array<{ prescriptionId: string; found: boolean; status?: string; dispensed: boolean; inProgress: boolean }> }> {
    const want = [...new Set(ids.filter((x) => typeof x === "string" && x.length > 0 && x.length <= 200))].slice(0, 20);
    const rows = want.length ? await this.prisma.prescription.findMany({ where: { orgId, source: "KIORLY_E_RX", sourceRxRef: { in: want } }, select: { sourceRxRef: true, status: true, lines: { select: { qtyDispensed: true } }, dispensings: { select: { status: true } } } }) : [];
    return {
      items: want.map((prescriptionId) => {
        const r = rows.filter((x) => x.sourceRxRef === prescriptionId);
        if (!r.length) return { prescriptionId, found: false, dispensed: false, inProgress: false };
        const dispensed = r.some((x) => x.lines.some((l) => l.qtyDispensed > 0) || x.dispensings.some((d) => d.status === "DISPENSED"));
        const inProgress = r.some((x) => x.dispensings.some((d) => ["DRAFT", "VALIDATED", "RESERVED", "SIGNED_OFF"].includes(d.status)));
        return { prescriptionId, found: true, status: r[0]!.status, dispensed, inProgress };
      }),
    };
  }

  /**
   * POST /prescriptions/validate (KPMKT04). The pharmacy checks the opaque token with Kiorly (GET /api/v1/rx/verify): an unknown or
   * revoked token => INVALID and the order is rejected (OrderRejected => Kiorly full refund). A valid token still needs the
   * pharmacist's validation (safety control, never auto): answer PENDING until a pharmacist validated, VALID afterwards.
   */
  async validatePrescription(orgId: string, b: { orderId: string; prescriptionRef: string; verificationToken: string; patientRef?: string }): Promise<{ status: "VALID" | "INVALID" | "PENDING"; reason?: string }> {
    const order = await this.prisma.kiorlyOrder.findUnique({ where: { orgId_externalOrderId: { orgId, externalOrderId: b.orderId } } });
    if (!order) throw notFound("Order", b.orderId);
    if (!order.hasRx || !order.prescriptionId) return { status: "INVALID", reason: "ORDER_HAS_NO_PRESCRIPTION" };
    const verdict = await this.verifyWithKiorly(orgId, b.verificationToken);
    if (!verdict) return { status: "PENDING", reason: "KIORLY_UNREACHABLE" };
    if (!verdict.valid) {
      await this.prisma.prescription.update({ where: { id: order.prescriptionId }, data: { status: "REJECTED", rejectionReason: `Kiorly token ${verdict.status ?? "INVALID"}` } });
      if (["RECEIVED", "ACCEPTED", "PARTIALLY_ACCEPTED"].includes(order.status)) {
        await this.prisma.$transaction(async (tx) => {
          await tx.kiorlyOrder.update({ where: { id: order.id }, data: { status: "REJECTED", rejectionReason: "Prescription token invalid", rejectionCode: "RX_INVALID", respondedAt: new Date() } });
          await this.outbox.enqueue({ orgId, type: "OrderRejected", aggregateId: order.externalOrderId, dedupeKey: `OrderRejected:${order.id}`, data: { orderId: order.externalOrderId, pharmacyId: await this.pharmacyId(tx, orgId), rejectedAt: new Date().toISOString(), reason: "Prescription token invalid", reasonCode: "RX_INVALID" } }, tx);
          await tx.auditLog.create({ data: { orgId, action: "order.rx_invalid", entityType: "KiorlyOrder", entityId: order.id } });
        });
      }
      return { status: "INVALID", reason: `RX_${verdict.status ?? "INVALID"}` };
    }
    await this.recheck.remember(this.prisma, orgId, order.prescriptionId, b.verificationToken); // P3-2: an order taken before this release gets its token kept now
    const rx = await this.prisma.prescription.update({ where: { id: order.prescriptionId }, data: { clinicRef: verdict.clinicId ?? undefined, ...(verdict.signedAt ? { issuedAt: new Date(verdict.signedAt) } : {}) } });
    return rx.status === "VALIDATED" && rx.validatedBy ? { status: "VALID" } : { status: "PENDING", reason: "PHARMACIST_VALIDATION_REQUIRED" };
  }

  /** Integration client management (owner): the secret is returned ONCE. */
  async createClient(user: AuthUser, d: { kiorlyBaseUrl?: string; webhookSecret?: string; key?: string; secret?: string }) {
    const key = d.key ?? `kp_${randomBytes(9).toString("hex")}`;
    const secret = d.secret ?? randomBytes(32).toString("base64url");
    const webhookSecret = d.webhookSecret ?? randomBytes(32).toString("base64url");
    const c = await this.prisma.integrationClient.create({ data: { orgId: user.orgId, key, secretEnc: seal(secret), webhookSecretEnc: seal(webhookSecret), kiorlyBaseUrl: d.kiorlyBaseUrl } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "integration_client.create", entityType: "IntegrationClient", entityId: c.id } });
    return { id: c.id, key, secret, webhookSecret, kiorlyBaseUrl: c.kiorlyBaseUrl };
  }
  listClients(orgId: string) { return this.prisma.integrationClient.findMany({ where: { orgId }, select: { id: true, key: true, source: true, kiorlyBaseUrl: true, active: true, createdAt: true } }); }
}
