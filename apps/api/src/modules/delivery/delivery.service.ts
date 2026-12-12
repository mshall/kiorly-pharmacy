import { Inject, Injectable } from "@nestjs/common";
import { randomInt } from "node:crypto";
import { roleHas } from "../../auth/permissions";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, conflict, notFound } from "../../common/errors";
import { resolveBranchId } from "../../common/branch-scope";
import { D, money, sum } from "../../common/money";
import { MARKET_TZ } from "../../common/dates";
import type { AuthUser } from "../../auth/auth-user";
import { CashService } from "../pos/cash.service";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import { DELIVERY_OPEN, DELIVERY_TERMINAL, codeDigest, codeMatches, localMinutes, newHandoverCode, sequenceRun } from "./delivery.core";
import { OTP_MAX_ATTEMPTS, OTP_TTL_MS, checkOtp, courierView, decideDelivery, newOtp, otpDigest } from "./delivery-gate.core";
import { policyFromEnv, wp5Flags } from "../../common/erx-policy.core";
import { randomBytes } from "node:crypto";

export interface NewDelivery { branchId?: string; patientId?: string; recipientName: string; phone: string; address: string; area?: string; lat?: number; lng?: number; notes?: string; saleId?: string; codAmount?: string; windowFrom?: number; windowTo?: number; priority?: number; requireCode?: boolean }

const out = <T extends { codAmount: unknown; codCollected: unknown; otpHash?: string | null }>(o: T) => { const { otpHash, otpSalt: _s, ...rest } = o as T & { otpSalt?: unknown }; return { ...rest, codAmount: money(o.codAmount as never), codCollected: o.codCollected == null ? null : money(o.codCollected as never), requiresCode: !!otpHash }; };

/**
 * P02 home delivery: orders, driver runs (S25 sequencing when pharmacy.route_planning is ON), proof of delivery (recipient name and, when asked,
 * the customer's 4-digit handover code) and cash-on-delivery reconciliation into the open shift. Delivery data stays in the Pharmacy.
 */
@Injectable()
export class DeliveryService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CashService) private readonly cash: CashService,
    @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService,
  ) {}

  async create(user: AuthUser, d: NewDelivery) {
    const branchId = await resolveBranchId(this.prisma, user, d.branchId);
    if ((d.windowFrom == null) !== (d.windowTo == null) || (d.windowFrom != null && d.windowFrom >= d.windowTo!)) throw new DomainError("DELIVERY_WINDOW_INVALID", "Give both window times, the start before the end", 422);
    if (d.saleId && !(await this.prisma.sale.findFirst({ where: { id: d.saleId, orgId: user.orgId }, select: { id: true } }))) throw notFound("Sale", d.saleId);
    if (d.patientId && !(await this.prisma.patientRef.findFirst({ where: { id: d.patientId, orgId: user.orgId }, select: { id: true } }))) throw notFound("Customer", d.patientId);
    // WP5 (ERX_DELIVERY_POLICY on): a delivery that carries prescription medicine needs the country policy to list its class, and always hands over by OTP (scenario 29)
    const rx = wp5Flags().deliveryPolicy && d.saleId ? await this.rxContext(user.orgId, d.saleId) : null;
    if (rx) {
      const dec = decideDelivery(policyFromEnv(user.market), rx.classes);
      if (!dec.allow) throw new DomainError(dec.code, "Home delivery of this prescription medicine is not permitted here; offer pickup at the pharmacy", 409);
    }
    const code = rx ? newOtp() : d.requireCode ? newHandoverCode() : null;
    const salt = rx ? randomBytes(12).toString("hex") : null;
    const order = await this.prisma.$transaction(async (tx) => {
      const b = await tx.branch.findUniqueOrThrow({ where: { id: branchId }, select: { code: true } });
      const o = await tx.deliveryOrder.create({ data: { orgId: user.orgId, branchId, number: deliveryNumber(b.code), patientId: d.patientId, recipientName: d.recipientName.trim(), phone: d.phone.trim(), address: d.address.trim(), area: d.area, lat: d.lat, lng: d.lng, notes: d.notes, saleId: d.saleId, codAmount: d.codAmount ?? "0", windowFrom: d.windowFrom, windowTo: d.windowTo, priority: d.priority ?? 0, createdBy: user.userId } });
      const withCode = code ? await tx.deliveryOrder.update({ where: { id: o.id }, data: rx ? { otpHash: otpDigest(o.id, code, salt!), otpSalt: salt, otpExpiresAt: new Date(Date.now() + OTP_TTL_MS), rxDelivery: true, custody: [custodyEntry("CREATED", user.userId)] } : { otpHash: codeDigest(o.id, code) } }) : o;
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "delivery.created", entityType: "DeliveryOrder", entityId: o.id, meta: { cod: money(o.codAmount), code: !!code } } });
      return withCode;
    });
    return { order: out(order), handoverCode: code };
  }

  async list(user: AuthUser, q: { status?: string; branchId?: string; runId?: string }) {
    const items = await this.prisma.deliveryOrder.findMany({ where: { orgId: user.orgId, ...(user.branchId ? { branchId: user.branchId } : q.branchId ? { branchId: q.branchId } : {}), ...(q.status ? { status: q.status as never } : {}), ...(q.runId ? { runId: q.runId } : {}) }, orderBy: [{ status: "asc" }, { createdAt: "desc" }], take: 300 });
    return items.map(out);
  }

  private async order(user: AuthUser, id: string) {
    const o = await this.prisma.deliveryOrder.findFirst({ where: { id, orgId: user.orgId } });
    if (!o) throw notFound("Delivery", id);
    if (user.branchId && o.branchId !== user.branchId) throw new DomainError("BRANCH_FORBIDDEN", "You can only act on your own branch", 403);
    return o;
  }

  /** Builds a run for one driver from NEW orders; sequenced by the route planner when pharmacy.route_planning is ON and locations exist. */
  async createRun(user: AuthUser, d: { driverId: string; orderIds: string[]; branchId?: string }) {
    const branchId = await resolveBranchId(this.prisma, user, d.branchId);
    const driver = await this.prisma.staffUser.findFirst({ where: { id: d.driverId, orgId: user.orgId, active: true }, select: { id: true, branchId: true } });
    if (!driver) throw notFound("Driver", d.driverId);
    if (driver.branchId && driver.branchId !== branchId) throw new DomainError("DRIVER_OTHER_BRANCH", "This driver belongs to another branch", 422);
    if (await this.prisma.deliveryRun.findFirst({ where: { orgId: user.orgId, driverId: driver.id, status: { in: ["OPEN", "OUT"] } }, select: { id: true } })) throw conflict("DRIVER_BUSY", "This driver already has a run that is not finished");
    const ids = [...new Set(d.orderIds)];
    const orders = await this.prisma.deliveryOrder.findMany({ where: { id: { in: ids }, orgId: user.orgId, branchId } });
    if (orders.length !== ids.length) throw new DomainError("DELIVERY_NOT_FOUND", "Some orders are not in this branch", 422, { missing: ids.filter((i) => !orders.some((o) => o.id === i)) });
    const notNew = orders.filter((o) => o.status !== "NEW");
    if (notNew.length) throw conflict("DELIVERY_NOT_NEW", "Only new orders can be put on a run", { orders: notNew.map((o) => ({ id: o.id, status: o.status })) });
    const plan = await this.plan(user, branchId, ids.map((id) => orders.find((o) => o.id === id)!));
    return this.prisma.$transaction(async (tx) => {
      const run = await tx.deliveryRun.create({ data: { orgId: user.orgId, branchId, driverId: driver.id, planBasis: plan.basis, plannedMinutes: plan.plannedMinutes ?? null, codExpected: sum(orders.map((o) => o.codAmount)), createdBy: user.userId } });
      for (const [i, id] of plan.order.entries()) {
        const n = await tx.deliveryOrder.updateMany({ where: { id, orgId: user.orgId, status: "NEW" }, data: { status: "ASSIGNED", runId: run.id, sequence: i + 1 } });
        if (n.count !== 1) throw conflict("DELIVERY_NOT_NEW", "An order was assigned meanwhile; reload");
      }
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "delivery.run_created", entityType: "DeliveryRun", entityId: run.id, meta: { orders: ids.length, basis: plan.basis } } });
      return { run: { ...run, codExpected: money(run.codExpected) }, sequence: plan.order, unplanned: plan.unplanned };
    });
  }

  private async plan(user: AuthUser, branchId: string, orders: Array<{ id: string; lat: number | null; lng: number | null; windowFrom: number | null; windowTo: number | null; priority: number }>) {
    if (!this.flags.isEnabled("pharmacy.route_planning", { orgId: user.orgId, market: user.market })) return { order: orders.map((o) => o.id), basis: "MANUAL" as const, plannedMinutes: null, unplanned: [] as Array<{ id: string; reason: string }> };
    const b = await this.prisma.branch.findUniqueOrThrow({ where: { id: branchId }, select: { lat: true, lng: true } });
    return sequenceRun(b, orders, localMinutes(new Date(), MARKET_TZ));
  }

  /** Re-plans an OPEN run (orders added or a location fixed). */
  async replan(user: AuthUser, runId: string) {
    const run = await this.run(user, runId);
    if (run.status !== "OPEN") throw conflict("RUN_NOT_OPEN", "Only a run that has not left can be re-planned");
    const orders = await this.prisma.deliveryOrder.findMany({ where: { runId, orgId: user.orgId }, orderBy: { sequence: "asc" } });
    const plan = await this.plan(user, run.branchId, orders);
    await this.prisma.$transaction([...plan.order.map((id, i) => this.prisma.deliveryOrder.update({ where: { id }, data: { sequence: i + 1 } })), this.prisma.deliveryRun.update({ where: { id: runId }, data: { planBasis: plan.basis, plannedMinutes: plan.plannedMinutes ?? null } })]);
    return { sequence: plan.order, basis: plan.basis, unplanned: plan.unplanned };
  }

  private async run(user: AuthUser, id: string) {
    const r = await this.prisma.deliveryRun.findFirst({ where: { id, orgId: user.orgId } });
    if (!r) throw notFound("Run", id);
    if (user.branchId && r.branchId !== user.branchId && r.driverId !== user.userId) throw new DomainError("BRANCH_FORBIDDEN", "You can only act on your own branch", 403);
    return r;
  }

  async start(user: AuthUser, runId: string) {
    const run = await this.run(user, runId);
    if (run.driverId !== user.userId && !hasManage(user)) throw new DomainError("NOT_YOUR_RUN", "Only the driver or a manager can start this run", 403);
    const n = await this.prisma.deliveryRun.updateMany({ where: { id: runId, status: "OPEN" }, data: { status: "OUT", startedAt: new Date() } });
    if (n.count !== 1) throw conflict("RUN_NOT_OPEN", "This run already left");
    await this.prisma.deliveryOrder.updateMany({ where: { runId, status: "ASSIGNED" }, data: { status: "OUT_FOR_DELIVERY" } });
    for (const o of await this.prisma.deliveryOrder.findMany({ where: { runId, rxDelivery: true }, select: { id: true, custody: true } })) await this.prisma.deliveryOrder.update({ where: { id: o.id }, data: { custody: custodyAppend(o.custody, "OUT_FOR_DELIVERY", user.userId) } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "delivery.run_started", entityType: "DeliveryRun", entityId: runId } });
    return this.runView(user, runId);
  }

  /** The driver's (or a manager's) handover: recipient name, the 4-digit code when the order asked for one, and the cash collected. */
  async deliver(user: AuthUser, id: string, d: { receivedBy: string; code?: string; codCollected?: string }) {
    const o = await this.order(user, id);
    const run = o.runId ? await this.prisma.deliveryRun.findUnique({ where: { id: o.runId } }) : null;
    if (run && run.driverId !== user.userId && !hasManage(user)) throw new DomainError("NOT_YOUR_RUN", "Only the driver of this run or a manager can record the handover", 403);
    if (o.status !== "OUT_FOR_DELIVERY") throw conflict("DELIVERY_NOT_OUT", `This order is ${o.status}; it must be out for delivery`);
    if (o.rxDelivery) {
      // WP5: 6-digit OTP, expiry, at most OTP_MAX_ATTEMPTS wrong tries (counted atomically, so parallel guessing cannot exceed it)
      if (!o.otpHash || !o.otpSalt || !o.otpExpiresAt) throw new DomainError("HANDOVER_CODE_INVALID", "This delivery has no valid handover code; do not hand over", 422);
      const bump = await this.prisma.deliveryOrder.updateMany({ where: { id, otpAttempts: { lt: OTP_MAX_ATTEMPTS } }, data: { otpAttempts: { increment: 1 } } });
      const verdict = bump.count === 1 ? checkOtp({ orderId: o.id, otp: d.code ?? "", salt: o.otpSalt, digest: o.otpHash, expiresAt: o.otpExpiresAt, attempts: 0, now: new Date() }) : "LOCKED";
      if (verdict !== "OK") throw new DomainError(verdict === "LOCKED" ? "HANDOVER_CODE_LOCKED" : verdict === "EXPIRED" ? "HANDOVER_CODE_EXPIRED" : "HANDOVER_CODE_INVALID", verdict === "LOCKED" ? "Too many wrong codes: bring the medicine back to the pharmacy" : "The handover code does not match. Ask the patient for the code sent to them", 422);
    } else if (o.otpHash && !(d.code && /^\d{4}$/.test(d.code) && codeMatches(o.id, d.code, o.otpHash))) throw new DomainError("HANDOVER_CODE_INVALID", "The handover code does not match. Ask the customer for the code sent to them", 422);
    const collected = D(d.codCollected ?? "0");
    if (collected.lt(0)) throw new DomainError("VALIDATION_FAILED", "Cash collected cannot be negative", 400);
    if (D(o.codAmount).gt(0) && !collected.eq(o.codAmount)) throw new DomainError("COD_AMOUNT_MISMATCH", `Collect exactly ${money(o.codAmount)} or mark the delivery as failed`, 422, { expected: money(o.codAmount) });
    const n = await this.prisma.deliveryOrder.updateMany({ where: { id, status: "OUT_FOR_DELIVERY" }, data: { status: "DELIVERED", deliveredAt: new Date(), podKind: o.otpHash ? "CODE" : "NAME", podName: d.receivedBy.trim(), codCollected: collected, ...(o.rxDelivery ? { custody: custodyAppend(o.custody, "HANDED_OVER_WITH_OTP", user.userId) } : {}) } });
    if (n.count !== 1) throw conflict("DELIVERY_NOT_OUT", "This order changed meanwhile");
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "delivery.delivered", entityType: "DeliveryOrder", entityId: id, meta: { cod: money(collected), pod: o.otpHash ? "CODE" : "NAME" } } });
    return out(await this.prisma.deliveryOrder.findUniqueOrThrow({ where: { id } }));
  }

  async fail(user: AuthUser, id: string, reason: string) {
    const o = await this.order(user, id);
    const run = o.runId ? await this.prisma.deliveryRun.findUnique({ where: { id: o.runId } }) : null;
    if (run && run.driverId !== user.userId && !hasManage(user)) throw new DomainError("NOT_YOUR_RUN", "Only the driver of this run or a manager can record a failed delivery", 403);
    if (o.status !== "OUT_FOR_DELIVERY") throw conflict("DELIVERY_NOT_OUT", `This order is ${o.status}; it must be out for delivery`);
    await this.prisma.deliveryOrder.update({ where: { id }, data: { status: "FAILED", failedReason: reason, ...(o.rxDelivery ? { custody: custodyAppend(o.custody, "FAILED_RETURN_TO_PHARMACY", user.userId) } : {}) } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "delivery.failed", entityType: "DeliveryOrder", entityId: id, meta: { reason } } });
    return out(await this.prisma.deliveryOrder.findUniqueOrThrow({ where: { id } }));
  }

  /** NEW or ASSIGNED (not left yet) orders can be cancelled; a FAILED order can be put back to NEW for another run. */
  async cancel(user: AuthUser, id: string, reason: string) {
    const o = await this.order(user, id);
    const n = await this.prisma.deliveryOrder.updateMany({ where: { id, status: { in: ["NEW", "ASSIGNED"] } }, data: { status: "CANCELLED", failedReason: reason } });
    if (n.count !== 1) throw conflict("DELIVERY_NOT_CANCELLABLE", `A ${o.status} order cannot be cancelled`);
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "delivery.cancelled", entityType: "DeliveryOrder", entityId: id, meta: { reason } } });
    return { ok: true };
  }
  async retry(user: AuthUser, id: string) {
    const o = await this.order(user, id);
    if (o.status !== "FAILED") throw conflict("DELIVERY_NOT_FAILED", "Only a failed delivery can be retried");
    const run = o.runId ? await this.prisma.deliveryRun.findUnique({ where: { id: o.runId } }) : null;
    if (run && run.status !== "RECONCILED") throw conflict("RUN_NOT_RECONCILED", "Reconcile the run this order was on before retrying it");
    await this.prisma.deliveryOrder.update({ where: { id }, data: { status: "NEW", runId: null, sequence: null, failedReason: null } });
    return { ok: true };
  }

  /** Closes the run: every order must be closed; counted cash vs collected cash; the counted cash goes into the open shift (DELIVERY_COD). */
  async reconcile(user: AuthUser, runId: string, d: { countedCash: string; note?: string }) {
    const run = await this.run(user, runId);
    if (!["OUT", "RETURNED"].includes(run.status)) throw conflict("RUN_NOT_OUT", `A ${run.status} run cannot be reconciled`);
    const orders = await this.prisma.deliveryOrder.findMany({ where: { runId } });
    const open = orders.filter((o) => (DELIVERY_OPEN as readonly string[]).includes(o.status));
    if (open.length) throw conflict("RUN_HAS_OPEN_ORDERS", "Record every order as delivered or failed first", { open: open.map((o) => o.id) });
    const expected = sum(orders.filter((o) => o.status === "DELIVERED").map((o) => o.codCollected ?? 0));
    const counted = D(d.countedCash);
    if (counted.lt(0)) throw new DomainError("VALIDATION_FAILED", "Counted cash cannot be negative", 400);
    const variance = counted.minus(expected);
    return this.prisma.$transaction(async (tx) => {
      const n = await tx.deliveryRun.updateMany({ where: { id: runId, status: run.status }, data: { status: "RECONCILED", codExpected: expected, codCounted: counted, variance, reconciledBy: user.userId, reconciledAt: new Date() } });
      if (n.count !== 1) throw conflict("RUN_NOT_OUT", "This run was reconciled meanwhile");
      let movementId: string | null = null;
      if (counted.gt(0)) {
        const m = await this.cash.record(user, run.branchId, { kind: "IN", category: "DELIVERY_COD", amount: money(counted), reason: `Delivery run ${runId.slice(-6)} cash on delivery${d.note ? `: ${d.note}` : ""}`, refType: "DeliveryRun", refId: runId }, tx as never);
        movementId = m.id;
        await tx.deliveryRun.update({ where: { id: runId }, data: { cashMovementId: m.id } });
      }
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "delivery.run_reconciled", entityType: "DeliveryRun", entityId: runId, meta: { expected: money(expected), counted: money(counted), variance: money(variance) } } });
      return { runId, expected: money(expected), counted: money(counted), variance: money(variance), cashMovementId: movementId, delivered: orders.filter((o) => o.status === "DELIVERED").length, failed: orders.filter((o) => o.status === "FAILED").length };
    });
  }

  async runs(user: AuthUser, q: { status?: string; branchId?: string; mine?: boolean }) {
    const rows = await this.prisma.deliveryRun.findMany({ where: { orgId: user.orgId, ...(q.mine ? { driverId: user.userId } : user.branchId ? { branchId: user.branchId } : q.branchId ? { branchId: q.branchId } : {}), ...(q.status ? { status: q.status } : {}) }, orderBy: { createdAt: "desc" }, take: 100 });
    const drivers = await this.prisma.staffUser.findMany({ where: { id: { in: rows.map((r) => r.driverId) } }, select: { id: true, displayName: true } });
    const counts = await this.prisma.deliveryOrder.groupBy({ by: ["runId", "status"], where: { runId: { in: rows.map((r) => r.id) } }, _count: true });
    return rows.map((r) => ({ ...r, codExpected: r.codExpected == null ? null : money(r.codExpected), codCounted: r.codCounted == null ? null : money(r.codCounted), variance: r.variance == null ? null : money(r.variance), driver: drivers.find((x) => x.id === r.driverId)?.displayName ?? null, counts: Object.fromEntries(counts.filter((c) => c.runId === r.id).map((c) => [c.status, c._count])) }));
  }

  async runView(user: AuthUser, runId: string) {
    const run = await this.run(user, runId);
    const orders = await this.prisma.deliveryOrder.findMany({ where: { runId }, orderBy: { sequence: "asc" } });
    // WP5: a driver who is not a manager sees prescription deliveries as the minimal courier view only (no clinical content, no patient link)
    return { run: { ...run, codExpected: run.codExpected == null ? null : money(run.codExpected) }, orders: orders.map((o) => (o.rxDelivery && !hasManage(user) ? { id: o.id, status: o.status, sequence: o.sequence, codAmount: money(o.codAmount), ...courierView(o, 1, false) } : out(o))) };
  }

  /** The signed-in driver's current run (OPEN or OUT), for the phone screen. */
  async myRun(user: AuthUser) {
    const run = await this.prisma.deliveryRun.findFirst({ where: { orgId: user.orgId, driverId: user.userId, status: { in: ["OPEN", "OUT"] } }, orderBy: { createdAt: "desc" } });
    return run ? this.runView(user, run.id) : null;
  }

  async drivers(user: AuthUser, branchId?: string) {
    return this.prisma.staffUser.findMany({ where: { orgId: user.orgId, active: true, role: { not: "CHAIN_OPS" }, ...(user.branchId ? { OR: [{ branchId: user.branchId }, { branchId: null }] } : branchId ? { OR: [{ branchId }, { branchId: null }] } : {}) }, select: { id: true, displayName: true, role: true, branchId: true }, orderBy: { displayName: "asc" } });
  }

  /** Medication classes behind a sale: the signed lines of the prescription its dispensing came from. Unknown class = null (the gate denies). No dispensing from a prescription = not a prescription delivery. */
  private async rxContext(orgId: string, saleId: string): Promise<{ classes: Array<string | null> } | null> {
    const d = await this.prisma.dispensing.findFirst({ where: { orgId, saleId, prescriptionId: { not: null } }, select: { lines: { select: { prescriptionLineId: true } } } });
    if (!d) return null;
    const ids = d.lines.map((l) => l.prescriptionLineId).filter((x): x is string => !!x);
    const lines = ids.length ? await this.prisma.prescriptionLine.findMany({ where: { id: { in: ids } }, select: { medicationClass: true, controlled: true } }) : [];
    return { classes: lines.length ? lines.map((l) => (l.controlled ? "CONTROLLED" : l.medicationClass)) : [null] };
  }

  async setBranchLocation(user: AuthUser, branchId: string, d: { lat: number; lng: number }) {
    const b = await resolveBranchId(this.prisma, user, branchId);
    await this.prisma.branch.update({ where: { id: b }, data: { lat: d.lat, lng: d.lng } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "branch.location_set", entityType: "Branch", entityId: b } });
    return { ok: true };
  }
}

const hasManage = (u: AuthUser) => roleHas(u.role, "delivery.manage");
/** DLV-<branch code>-<6 base-36 time><3 random>: readable on the phone, unique without a counter row lock. */
const deliveryNumber = (code: string | null) => `DLV-${code ?? "B"}-${Date.now().toString(36).slice(-6).toUpperCase()}${randomInt(0, 46_656).toString(36).padStart(3, "0").toUpperCase()}`;
export { DELIVERY_TERMINAL };

/** Chain of custody: who did what, when. No clinical content. */
const custodyEntry = (step: string, by: string) => ({ step, by, at: new Date().toISOString() });
const custodyAppend = (current: unknown, step: string, by: string) => [...(Array.isArray(current) ? current : []), custodyEntry(step, by)];
