import { Inject, Injectable } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { feedback } from "@kiorex/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { NotificationsService } from "../../platform/adapters/notifications.service";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import { DomainError, conflict, notFound } from "../../common/errors";
import type { AuthUser } from "../../auth/auth-user";

const SLA: feedback.TicketSla = { ackHours: 24, resolveHours: 72 };
const H = 3_600_000;
/** Generic service questions (no clinical or legal wording): NPS, satisfaction, optional comment. */
export const DEFAULT_QUESTIONS: feedback.SurveyQuestion[] = [
  { id: "nps", kind: "NPS", required: true, label: { en: "How likely are you to recommend our pharmacy to a friend or family member?", ar: "ما مدى احتمال أن توصي بصيدليتنا لصديق أو أحد أفراد العائلة؟" } },
  { id: "rating", kind: "RATING_5", required: true, label: { en: "How satisfied were you with today's service?", ar: "ما مدى رضاك عن الخدمة اليوم؟" } },
  { id: "comment", kind: "TEXT", required: false, label: { en: "Anything we should improve?", ar: "هل هناك ما يجب أن نحسنه؟" } },
];
const NEXT: Record<string, string[]> = { OPEN: ["ACKNOWLEDGED", "RESOLVED"], ACKNOWLEDGED: ["RESOLVED"], RESOLVED: ["CLOSED", "OPEN"], CLOSED: [] };

/**
 * S08 patient feedback on the shared engine: one invitation per visit (sale) with consent, a public survey page, NPS and satisfaction, and a complaint
 * desk (a low score opens one ticket per visit; acknowledgement 24 h, resolution 72 h; overdue list). Answers stay in the Pharmacy.
 */
@Injectable()
export class FeedbackService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(NotificationsService) private readonly notify: NotificationsService, @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService) {}

  private async survey(orgId: string) {
    const s = await this.prisma.feedbackSurvey.findFirst({ where: { orgId, active: true }, orderBy: { version: "desc" } });
    if (s) return s;
    try { return await this.prisma.feedbackSurvey.create({ data: { orgId, version: 1, questions: DEFAULT_QUESTIONS as never } }); }
    catch { return this.prisma.feedbackSurvey.findFirstOrThrow({ where: { orgId, active: true }, orderBy: { version: "desc" } }); }
  }
  private engineSurvey(s: { id: string; version: number; orgId: string; questions: unknown; lowNps: number; lowRating: number }): feedback.Survey { return { surveyId: s.id, version: s.version, orgRef: s.orgId, questions: s.questions as feedback.SurveyQuestion[], lowScore: { nps: s.lowNps, rating: s.lowRating } }; }
  private base() { return (process.env.PHARMACY_PUBLIC_WEB_URL?.trim() || "http://localhost:5173").replace(/\/+$/, ""); }

  /** Invites the customers of recent sales (2 to 48 hours ago) who consented and have a phone: one invitation per sale, never twice. */
  async inviteRecent(orgId: string, now = new Date()) {
    const sales = await this.prisma.sale.findMany({ where: { orgId, patientId: { not: null }, status: { in: ["COMPLETED", "PARTIALLY_RETURNED"] }, soldAt: { gte: new Date(now.getTime() - 48 * H), lte: new Date(now.getTime() - 2 * H) } }, select: { id: true, patientId: true, soldAt: true }, take: 500 });
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId }, select: { name: true, settings: true } });
    let sent = 0;
    for (const s of sales) {
      const p = await this.prisma.patientRef.findUnique({ where: { id: s.patientId! }, select: { phone: true, consentMarketing: true, active: true } });
      const plan = feedback.planInvitation({ orgRef: orgId, visitRef: s.id, subjectRef: s.patientId!, visitEndedAt: s.soldAt.toISOString(), delayHours: 2, consent: !!p?.consentMarketing && !!p.phone && p.active, optedOut: false, templateKey: "feedback.invite", channels: ["WHATSAPP", "SMS"], locale: ((tenant.settings ?? {}) as { defaultLocale?: "ar" | "en" }).defaultLocale ?? "ar" });
      if (!plan) continue;
      const token = randomBytes(18).toString("base64url");
      try { await this.prisma.feedbackInvitation.create({ data: { orgId, saleId: s.id, patientId: s.patientId!, token } }); } catch { continue; }
      const n = await this.notify.send({ orgId, channel: "WHATSAPP", recipient: p!.phone!, template: "feedback.invite", locale: plan.locale ?? "ar", vars: { pharmacy: tenant.name, link: `${this.base()}/feedback/${token}` }, refType: "FeedbackInvitation", refId: token });
      await this.prisma.feedbackInvitation.update({ where: { token }, data: { sentAt: new Date() } });
      void n; sent++;
    }
    return { sales: sales.length, sent };
  }

  /** Public: the survey behind an invitation (pharmacy name and questions only). */
  async publicSurvey(token: string) {
    const inv = await this.prisma.feedbackInvitation.findUnique({ where: { token } });
    if (!inv) throw new DomainError("FEEDBACK_LINK_INVALID", "This feedback link is not valid", 404);
    if (inv.respondedAt) throw new DomainError("FEEDBACK_ALREADY_GIVEN", "Thank you, your answer was already received", 409);
    if (!this.flags.isEnabled("pharmacy.feedback", { orgId: inv.orgId })) throw new DomainError("FEATURE_DISABLED", "Feedback is not available", 403);
    const [s, t] = await Promise.all([this.survey(inv.orgId), this.prisma.tenant.findUniqueOrThrow({ where: { id: inv.orgId }, select: { name: true } })]);
    return { pharmacy: t.name, questions: s.questions };
  }

  async respond(token: string, answers: Record<string, feedback.Answer>) {
    const inv = await this.prisma.feedbackInvitation.findUnique({ where: { token } });
    if (!inv) throw new DomainError("FEEDBACK_LINK_INVALID", "This feedback link is not valid", 404);
    if (!this.flags.isEnabled("pharmacy.feedback", { orgId: inv.orgId })) throw new DomainError("FEATURE_DISABLED", "Feedback is not available", 403);
    const s = await this.survey(inv.orgId);
    const es = this.engineSurvey(s);
    const r: feedback.SurveyResponse = { responseId: inv.id, surveyId: s.id, surveyVersion: s.version, orgRef: inv.orgId, visitRef: inv.saleId, subjectRef: inv.patientId, answers, submittedAt: new Date().toISOString() };
    const problems = feedback.validateResponse(es, r);
    if (problems.length) throw new DomainError("FEEDBACK_INVALID", "Please answer every required question", 422, { problems });
    const low = feedback.isLowScore(es, r);
    try {
      await this.prisma.$transaction(async (tx) => {
        const n = await tx.feedbackInvitation.updateMany({ where: { id: inv.id, respondedAt: null }, data: { respondedAt: new Date() } });
        if (!n.count) throw new DomainError("FEEDBACK_ALREADY_GIVEN", "Thank you, your answer was already received", 409);
        await tx.feedbackResponse.create({ data: { orgId: inv.orgId, surveyId: s.id, surveyVersion: s.version, invitationId: inv.id, patientId: inv.patientId, answers: answers as never, npsScore: typeof answers.nps === "number" ? answers.nps : null, rating: typeof answers.rating === "number" ? answers.rating : null, lowScore: low } });
        if (low) {
          const now = new Date();
          await tx.complaintTicket.createMany({ data: [{ orgId: inv.orgId, visitRef: inv.saleId, patientId: inv.patientId, source: "LOW_SCORE", summary: typeof answers.comment === "string" ? answers.comment.slice(0, 500) : null, ackDueAt: new Date(now.getTime() + SLA.ackHours * H), resolveDueAt: new Date(now.getTime() + SLA.resolveHours * H), history: [{ state: "OPEN", at: now.toISOString(), byRef: "survey" }] as never }], skipDuplicates: true });
          await tx.alert.createMany({ data: [{ orgId: inv.orgId, kind: "COMPLAINT_OPENED", severity: "WARN", title: "Low score from a customer", link: "/feedback", refType: "Sale", refId: inv.saleId, dedupeKey: `complaint:${inv.saleId}` }], skipDuplicates: true });
        }
      });
    } catch (e) { if ((e as { code?: string }).code === "P2002") throw new DomainError("FEEDBACK_ALREADY_GIVEN", "Thank you, your answer was already received", 409); throw e; }
    return { ok: true };
  }

  async summary(u: AuthUser, days = 90) {
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.feedbackResponse.findMany({ where: { orgId: u.orgId, submittedAt: { gte: since } }, select: { npsScore: true, rating: true, answers: true, submittedAt: true, lowScore: true } });
    const invited = await this.prisma.feedbackInvitation.count({ where: { orgId: u.orgId, sentAt: { gte: since } } });
    const n = feedback.nps(rows.map((r) => r.npsScore).filter((x): x is number => x !== null));
    return { days, invited, responses: rows.length, nps: n, csatBps: feedback.csatBps(rows.map((r) => r.rating).filter((x): x is number => x !== null)), comments: rows.filter((r) => typeof (r.answers as { comment?: unknown }).comment === "string").slice(-20).map((r) => ({ at: r.submittedAt, text: String((r.answers as { comment: string }).comment), low: r.lowScore })) };
  }

  async direct(u: AuthUser, d: { patientId: string; summary: string; saleId?: string }) {
    if (!(await this.prisma.patientRef.findFirst({ where: { id: d.patientId, orgId: u.orgId }, select: { id: true } }))) throw notFound("Customer", d.patientId);
    const now = new Date();
    try {
      return await this.prisma.complaintTicket.create({ data: { orgId: u.orgId, visitRef: d.saleId ?? `direct:${now.getTime()}:${d.patientId}`, patientId: d.patientId, source: "DIRECT", summary: d.summary, ownerId: u.userId, ackDueAt: new Date(now.getTime() + SLA.ackHours * H), resolveDueAt: new Date(now.getTime() + SLA.resolveHours * H), history: [{ state: "OPEN", at: now.toISOString(), byRef: u.userId }] as never } });
    } catch (e) { if ((e as { code?: string }).code === "P2002") throw conflict("COMPLAINT_EXISTS", "A complaint for this sale is already open"); throw e; }
  }

  async tickets(u: AuthUser, state?: string) {
    const rows = await this.prisma.complaintTicket.findMany({ where: { orgId: u.orgId, ...(state ? { state } : { state: { in: ["OPEN", "ACKNOWLEDGED", "RESOLVED"] } }) }, orderBy: { openedAt: "asc" }, take: 300 });
    const names = new Map((await this.prisma.patientRef.findMany({ where: { id: { in: rows.map((r) => r.patientId) } }, select: { id: true, displayName: true, phone: true } })).map((p) => [p.id, p]));
    const now = Date.now();
    return rows.map((r) => ({ ...r, customer: names.get(r.patientId) ?? null, breach: r.state === "OPEN" && r.ackDueAt.getTime() < now ? "ACK" : ["OPEN", "ACKNOWLEDGED"].includes(r.state) && r.resolveDueAt.getTime() < now ? "RESOLVE" : null }));
  }

  /** Moves a ticket; resolving needs what was done; reopening restarts the resolve clock (engine ComplaintDesk rules). */
  async move(u: AuthUser, id: string, to: string, note?: string) {
    const t = await this.prisma.complaintTicket.findFirst({ where: { id, orgId: u.orgId } });
    if (!t) throw notFound("Complaint", id);
    if (!NEXT[t.state]?.includes(to)) throw new DomainError("BAD_TRANSITION", `${t.state} -> ${to} is not allowed`, 409);
    if (to === "RESOLVED" && !note?.trim()) throw new DomainError("RESOLUTION_NOTE_REQUIRED", "Write what was done", 422);
    const now = new Date(); const reopen = to === "OPEN";
    const n = await this.prisma.complaintTicket.updateMany({ where: { id, state: t.state }, data: { state: to, ownerId: t.ownerId ?? u.userId, history: [...(t.history as unknown[]), { state: to, at: now.toISOString(), byRef: u.userId, ...(note ? { note } : {}) }] as never, ...(reopen ? { reopenCount: { increment: 1 }, resolveDueAt: new Date(now.getTime() + SLA.resolveHours * H) } : {}) } });
    if (!n.count) throw conflict("COMPLAINT_CHANGED", "The complaint changed meanwhile; reload");
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "complaint.moved", entityType: "ComplaintTicket", entityId: id, meta: { from: t.state, to } } });
    return this.prisma.complaintTicket.findUniqueOrThrow({ where: { id } });
  }
}
