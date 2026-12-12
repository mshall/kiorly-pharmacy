import { Inject, Injectable } from "@nestjs/common";
import { followupReminders } from "@kiorly/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { NotificationsService } from "../../platform/adapters/notifications.service";
import { DomainError, conflict, notFound } from "../../common/errors";
import { marketToday } from "../../common/dates";
import { resolveBranchId } from "../../common/branch-scope";
import type { AuthUser } from "../../auth/auth-user";
import { MEDSYNC_RULE, alignmentUnits, daysBetween, iso, pdc } from "./care.core";

const day = (x: Date) => x.toISOString().slice(0, 10);
const asDate = (s: string) => new Date(`${s}T00:00:00Z`);

/**
 * P03 medication synchronisation and adherence; S07 follow-up reminders on the shared engine (due list, consent-aware plan with idempotent keys, attempt
 * cap and spacing, outcomes). Reminders go through NotificationsService, so the MessagingHub route (pharmacy.comms_via_hub) applies unchanged.
 */
@Injectable()
export class CareService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(NotificationsService) private readonly notify: NotificationsService) {}

  async createPlan(u: AuthUser, d: { patientId: string; branchId?: string; cycleDays?: number; firstSyncOn: string; items: Array<{ drugId: string; dailyUnits: number }> }) {
    const branchId = await resolveBranchId(this.prisma, u, d.branchId);
    if (!(await this.prisma.patientRef.findFirst({ where: { id: d.patientId, orgId: u.orgId }, select: { id: true } }))) throw notFound("Customer", d.patientId);
    const today = day(marketToday());
    if (d.firstSyncOn < today) throw new DomainError("SYNC_DATE_PAST", "The first sync date cannot be in the past", 422);
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: d.items.map((i) => i.drugId) }, OR: [{ orgId: u.orgId }, { orgId: null }] }, select: { id: true, controlledSchedule: true } });
    if (drugs.length !== new Set(d.items.map((i) => i.drugId)).size) throw notFound("Drug");
    if (drugs.some((x) => x.controlledSchedule !== "NONE")) throw new DomainError("MEDSYNC_CONTROLLED", "Controlled medicines are never put on a sync plan", 409);
    try {
      const plan = await this.prisma.medSyncPlan.create({ data: { orgId: u.orgId, branchId, patientId: d.patientId, cycleDays: d.cycleDays ?? 30, nextSyncOn: asDate(d.firstSyncOn), createdBy: u.userId, items: { create: d.items.map((i) => ({ drugId: i.drugId, dailyUnits: i.dailyUnits })) } } });
      await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "medsync.plan_created", entityType: "MedSyncPlan", entityId: plan.id, meta: { items: d.items.length } } });
      return this.plan(u, plan.id);
    } catch (e) { if ((e as { code?: string }).code === "P2002") throw conflict("MEDSYNC_EXISTS", "This customer already has a sync plan"); throw e; }
  }

  /** Plan view: today's short-fill to the sync date, and each medicine's adherence (PDC over 180 days from what was dispensed or sold). */
  async plan(u: AuthUser, id: string) {
    const p = await this.prisma.medSyncPlan.findFirst({ where: { id, orgId: u.orgId }, include: { items: true } });
    if (!p) throw notFound("Sync plan", id);
    const today = day(marketToday()); const from = iso(asDate(today).getTime() - 179 * 86_400_000);
    const [drugs, patient] = await Promise.all([this.prisma.drug.findMany({ where: { id: { in: p.items.map((i) => i.drugId) } }, select: { id: true, brandName: true, brandNameAr: true, strength: true } }), this.prisma.patientRef.findUniqueOrThrow({ where: { id: p.patientId }, select: { id: true, displayName: true, phone: true } })]);
    const fills = await this.fills(u.orgId, p.patientId, p.items.map((i) => i.drugId), from);
    const align = alignmentUnits(p.items.map((i) => ({ drugId: i.drugId, dailyUnits: Number(i.dailyUnits) })), today, day(p.nextSyncOn));
    return { ...p, nextSyncOn: day(p.nextSyncOn), lastSyncOn: p.lastSyncOn ? day(p.lastSyncOn) : null, patient, daysToSync: daysBetween(today, day(p.nextSyncOn)),
      items: p.items.map((i) => ({ id: i.id, drugId: i.drugId, dailyUnits: Number(i.dailyUnits), drug: drugs.find((x) => x.id === i.drugId) ?? null, alignUnits: align.find((a) => a.drugId === i.drugId)!.units, cycleUnits: Math.ceil(Number(i.dailyUnits) * p.cycleDays), pdc: pdc(fills.filter((f) => f.drugId === i.drugId), Number(i.dailyUnits), from, today) })) };
  }

  private async fills(orgId: string, patientId: string, drugIds: string[], from: string) {
    const rows = await this.prisma.$queryRaw<Array<{ drugId: string; on: Date; units: number }>>`SELECT l."drugId", date(s."soldAt") AS on, SUM(l.quantity)::int AS units FROM "SaleLine" l JOIN "Sale" s ON s.id = l."saleId" WHERE s."orgId" = ${orgId} AND s."patientId" = ${patientId} AND s.status IN ('COMPLETED','PARTIALLY_RETURNED') AND l."drugId" = ANY(${drugIds}) AND s."soldAt" >= ${asDate(from)} GROUP BY l."drugId", date(s."soldAt")`;
    return rows.map((r) => ({ drugId: r.drugId, on: day(r.on), units: Number(r.units) }));
  }

  async plans(u: AuthUser) {
    const rows = await this.prisma.medSyncPlan.findMany({ where: { orgId: u.orgId, active: true, ...(u.branchId ? { branchId: u.branchId } : {}) }, include: { items: true }, orderBy: { nextSyncOn: "asc" }, take: 500 });
    const names = new Map((await this.prisma.patientRef.findMany({ where: { id: { in: rows.map((r) => r.patientId) } }, select: { id: true, displayName: true } })).map((x) => [x.id, x.displayName]));
    const today = day(marketToday());
    return rows.map((r) => ({ id: r.id, patientId: r.patientId, customer: names.get(r.patientId) ?? null, items: r.items.length, nextSyncOn: day(r.nextSyncOn), daysToSync: daysBetween(today, day(r.nextSyncOn)), late: daysBetween(day(r.nextSyncOn), today) > MEDSYNC_RULE.graceDays }));
  }

  /** The synced collection happened: next date moves by one cycle; an open reminder is closed as BOOKED (collected). */
  async collected(u: AuthUser, id: string) {
    const p = await this.prisma.medSyncPlan.findFirst({ where: { id, orgId: u.orgId } });
    if (!p) throw notFound("Sync plan", id);
    const today = day(marketToday());
    const next = iso(Math.max(asDate(today).getTime(), p.nextSyncOn.getTime()) + p.cycleDays * 86_400_000);
    const n = await this.prisma.medSyncPlan.updateMany({ where: { id, nextSyncOn: p.nextSyncOn }, data: { lastSyncOn: asDate(today), nextSyncOn: asDate(next) } });
    if (!n.count) throw conflict("MEDSYNC_CHANGED", "The plan changed meanwhile; reload");
    await this.prisma.followupOutcome.createMany({ data: [{ orgId: u.orgId, ruleId: MEDSYNC_RULE.id, subjectRef: p.patientId, dueOn: p.nextSyncOn, outcome: "BOOKED", recordedBy: u.userId }], skipDuplicates: true });
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "medsync.collected", entityType: "MedSyncPlan", entityId: id, meta: { next } } });
    return { nextSyncOn: next };
  }

  async stop(u: AuthUser, id: string) {
    const n = await this.prisma.medSyncPlan.updateMany({ where: { id, orgId: u.orgId, active: true }, data: { active: false } });
    if (!n.count) throw notFound("Sync plan", id);
    return { ok: true };
  }

  /** Adherence list: plan medicines below 80% PDC over 180 days (the late-refill list is plans past their sync date plus grace). */
  async adherence(u: AuthUser) {
    const plans = await this.prisma.medSyncPlan.findMany({ where: { orgId: u.orgId, active: true }, select: { id: true }, take: 300 });
    const out: Array<{ planId: string; patient: { id: string; displayName: string }; drug: unknown; pdc: number | null }> = [];
    for (const p of plans) { const v = await this.plan(u, p.id); for (const i of v.items) if (i.pdc !== null && i.pdc < 80) out.push({ planId: p.id, patient: v.patient, drug: i.drug, pdc: i.pdc }); }
    return out.sort((a, b) => (a.pdc ?? 0) - (b.pdc ?? 0));
  }

  // ---------- S07
  private async subjects(orgId: string) {
    const plans = await this.prisma.medSyncPlan.findMany({ where: { orgId, active: true } });
    const pts = new Map((await this.prisma.patientRef.findMany({ where: { id: { in: plans.map((p) => p.patientId) } }, select: { id: true, phone: true, consentMarketing: true, active: true } })).map((x) => [x.id, x]));
    const settings = (await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId }, select: { settings: true } })).settings as { defaultLocale?: "ar" | "en" } | null;
    return plans.map((p) => { const pt = pts.get(p.patientId); const ok = !!pt?.phone && !!pt.consentMarketing && pt.active;
      return { subjectRef: p.patientId, orgRef: orgId, locale: settings?.defaultLocale ?? "ar", anchors: { lastDispensedOn: iso(p.nextSyncOn.getTime() - p.cycleDays * 86_400_000), daysSupply: p.cycleDays }, channels: { WHATSAPP: { consent: ok, optedOut: false }, SMS: { consent: ok, optedOut: false } } } satisfies followupReminders.FollowupSubject; });
  }

  async dueList(u: AuthUser) {
    const subjects = await this.subjects(u.orgId);
    const items = followupReminders.dueList([MEDSYNC_RULE], subjects, u.orgId, day(marketToday()));
    const names = new Map((await this.prisma.patientRef.findMany({ where: { id: { in: items.map((i) => i.subjectRef) } }, select: { id: true, displayName: true } })).map((x) => [x.id, x.displayName]));
    const attempts = await this.prisma.followupAttempt.groupBy({ by: ["subjectRef"], where: { orgId: u.orgId, subjectRef: { in: items.map((i) => i.subjectRef) } }, _count: true });
    return items.map((i) => ({ ...i, customer: names.get(i.subjectRef) ?? null, attempts: attempts.find((a) => a.subjectRef === i.subjectRef)?._count ?? 0 }));
  }

  /** Sends due reminders once (engine plan + unique idempotency key); returns sent and skipped with reasons. */
  async runReminders(orgId: string, actorId: string | null = null) {
    const today = day(marketToday());
    const subjects = await this.subjects(orgId);
    const items = followupReminders.dueList([MEDSYNC_RULE], subjects, orgId, today);
    const done = await this.prisma.followupOutcome.findMany({ where: { orgId, ruleId: MEDSYNC_RULE.id } });
    const open = items.filter((i) => !done.some((o) => o.subjectRef === i.subjectRef && day(o.dueOn) === i.dueOn));
    const attempts = (await this.prisma.followupAttempt.findMany({ where: { orgId, ruleId: MEDSYNC_RULE.id } })).map((a) => ({ ruleId: a.ruleId, subjectRef: a.subjectRef, dueOn: day(a.dueOn), sentOn: day(a.sentOn) }));
    const plan = followupReminders.planReminders([MEDSYNC_RULE], subjects, open, attempts, today);
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId }, select: { name: true } });
    let sent = 0;
    for (const r of plan.send) {
      const item = open.find((i) => i.subjectRef === r.recipient.ref)!;
      try { await this.prisma.followupAttempt.create({ data: { orgId, ruleId: MEDSYNC_RULE.id, subjectRef: r.recipient.ref, dueOn: asDate(item.dueOn), sentOn: asDate(today), idempotencyKey: r.idempotencyKey } }); } catch { continue; }
      const pt = await this.prisma.patientRef.findUniqueOrThrow({ where: { id: r.recipient.ref }, select: { phone: true } });
      const n = await this.notify.send({ orgId, channel: "WHATSAPP", recipient: pt.phone!, template: "followup.medsync", locale: r.locale ?? "ar", vars: { pharmacy: tenant.name, date: item.dueOn }, refType: "MedSyncPlan", refId: r.recipient.ref });
      await this.prisma.followupAttempt.update({ where: { idempotencyKey: r.idempotencyKey }, data: { notificationId: n.id } });
      sent++;
    }
    await this.prisma.auditLog.create({ data: { orgId, actorId, action: "followup.run", entityType: "FollowupAttempt", entityId: "batch", meta: { sent, skipped: plan.skipped.length } } });
    return { due: items.length, sent, skipped: plan.skipped };
  }

  async outcome(u: AuthUser, d: { subjectRef: string; dueOn: string; outcome: "BOOKED" | "DECLINED" | "NO_RESPONSE" | "UNREACHABLE" }) {
    if (!(await this.prisma.patientRef.findFirst({ where: { id: d.subjectRef, orgId: u.orgId }, select: { id: true } }))) throw notFound("Customer", d.subjectRef);
    await this.prisma.followupOutcome.upsert({ where: { orgId_ruleId_subjectRef_dueOn: { orgId: u.orgId, ruleId: MEDSYNC_RULE.id, subjectRef: d.subjectRef, dueOn: asDate(d.dueOn) } }, create: { orgId: u.orgId, ruleId: MEDSYNC_RULE.id, subjectRef: d.subjectRef, dueOn: asDate(d.dueOn), outcome: d.outcome, recordedBy: u.userId }, update: { outcome: d.outcome, recordedBy: u.userId } });
    return { ok: true };
  }

  async stats(u: AuthUser) {
    const [a, o] = await Promise.all([this.prisma.followupAttempt.findMany({ where: { orgId: u.orgId } }), this.prisma.followupOutcome.findMany({ where: { orgId: u.orgId } })]);
    return followupReminders.outcomeStats(a.map((x) => ({ ruleId: x.ruleId, subjectRef: x.subjectRef, dueOn: day(x.dueOn), sentOn: day(x.sentOn) })), o.map((x) => ({ ruleId: x.ruleId, subjectRef: x.subjectRef, dueOn: day(x.dueOn), outcome: x.outcome as followupReminders.FollowupOutcome, at: x.at.toISOString() })));
  }
}
