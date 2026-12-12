import { Inject, Injectable } from "@nestjs/common";
import { feedback } from "@kiorly/engines";
import { open } from "../../common/secret-box";
import { shortSurveyRef, signSurveyLink } from "./survey-link";
import { PrismaService } from "../../prisma/prisma.service";
import { NotificationsService } from "../../platform/adapters/notifications.service";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import { DomainError, conflict, notFound } from "../../common/errors";
import type { AuthUser } from "../../auth/auth-user";
import { kiorlyEnv } from "../../common/env-compat";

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
 * S08 patient feedback on the shared engine: one invitation per visit (sale) with consent, answered on the ONE Kiorly review/survey page (contracts 1.63.0:
 * a signed sv1 survey token in REVIEW_INVITATION; Kiorly sends the 0-10 answer back, signed, to POST /vertical/v1/surveys/:surveyRef/responses). The Pharmacy
 * keeps NPS, satisfaction and the complaint desk internal (a low score opens one ticket per visit; acknowledgement 24 h, resolution 72 h; overdue list).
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
  /** Kiorly's survey page base (e.g. https://<kiorex marketplace>/survey/); without it the Pharmacy sender has no link to give, so nothing is sent. */
  private base() { const b = kiorlyEnv(process.env, "SURVEY_BASE_URL")?.trim(); return b ? (b.endsWith("/") ? b : `${b}/`) : null; }

  /**
   * Invites the customers of recent sales (2 to 48 hours ago) who consented and have a phone: one invitation per sale, never twice. The link is a signed
   * survey token for the shared Kiorly page; an organisation not connected to Kiorly (no integration client) is not invited.
   */
  async inviteRecent(orgId: string, now = new Date()) {
    const base = this.base();
    const client = await this.prisma.integrationClient.findFirst({ where: { orgId, active: true, webhookSecretEnc: { not: null } } });
    if (!client || !base) return { sales: 0, sent: 0, skipped: !client ? "NOT_CONNECTED_TO_KIOREX" : "KIOREX_SURVEY_BASE_URL_NOT_SET" };
    const sales = await this.prisma.sale.findMany({ where: { orgId, patientId: { not: null }, status: { in: ["COMPLETED", "PARTIALLY_RETURNED"] }, soldAt: { gte: new Date(now.getTime() - 48 * H), lte: new Date(now.getTime() - 2 * H) } }, select: { id: true, patientId: true, soldAt: true, branchId: true }, take: 500 });
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId }, select: { name: true, settings: true } });
    const locale = ((tenant.settings ?? {}) as { defaultLocale?: "ar" | "en" }).defaultLocale ?? "ar";
    const listed = new Set((await this.prisma.branchMarketplaceSetting.findMany({ where: { orgId, optedIn: true }, select: { branchId: true } })).map((b) => b.branchId));
    let sent = 0;
    for (const s of sales) {
      const p = await this.prisma.patientRef.findUnique({ where: { id: s.patientId! }, select: { phone: true, consentMarketing: true, active: true } });
      const plan = feedback.planInvitation({ orgRef: orgId, visitRef: s.id, subjectRef: s.patientId!, visitEndedAt: s.soldAt.toISOString(), delayHours: 2, consent: !!p?.consentMarketing && !!p.phone && p.active, optedOut: false, templateKey: "feedback.invite", channels: ["WHATSAPP", "SMS"], locale });
      if (!plan) continue;
      const id = shortSurveyRef();
      const signed = signSurveyLink(open(client.webhookSecretEnc!), { clientKey: client.key, orgRef: orgId, orgName: tenant.name, surveyRef: id, expiresAt: new Date(now.getTime() + 14 * 86_400_000), locale: plan.locale ?? locale, ...(listed.has(s.branchId) ? { providerRef: s.branchId } : {}) });
      if (!signed) continue; // nothing fits the token limit: skip this sale, never the run
      const token = signed.token;
      try { await this.prisma.feedbackInvitation.create({ data: { id, orgId, saleId: s.id, patientId: s.patientId!, token } }); } catch { continue; }
      await this.notify.send({ orgId, channel: "WHATSAPP", recipient: p!.phone!, template: "feedback.invite", locale: plan.locale ?? locale, vars: { pharmacy: tenant.name, link: `${base}${token}`, token }, refType: "FeedbackInvitation", refId: id });
      await this.prisma.feedbackInvitation.update({ where: { id }, data: { sentAt: new Date() } });
      sent++;
    }
    return { sales: sales.length, sent };
  }

  /**
   * The answer from the shared Kiorly survey page (verticals 0.3.0, contracts 1.63.0), already signed and tied to the organisation by the guard. Idempotent on
   * responseId; another response for the same survey is ALREADY_ANSWERED. Extra fields Kiorly may add later (star dimensions) are kept with the answer.
   */
  async receiveKiorlyResponse(orgId: string, surveyRef: string, b: Record<string, unknown>) {
    const responseId = typeof b.responseId === "string" ? b.responseId : "";
    const nps = b.nps;
    if (responseId.length < 8 || responseId.length > 64 || typeof nps !== "number" || !Number.isInteger(nps) || nps < 0 || nps > 10 || typeof b.answeredAt !== "string" || Number.isNaN(Date.parse(b.answeredAt)) || (b.comment !== undefined && (typeof b.comment !== "string" || b.comment.length > 1000))) throw new DomainError("VALIDATION_FAILED", "responseId, nps 0-10, answeredAt and an optional comment of at most 1000 characters are required", 400);
    const inv = await this.prisma.feedbackInvitation.findFirst({ where: { id: surveyRef, orgId } });
    if (!inv) throw new DomainError("NOT_FOUND", "Survey not found", 404);
    const prior = await this.prisma.feedbackResponse.findUnique({ where: { invitationId: inv.id } });
    if (prior) { if (prior.responseRef === responseId) return { recorded: true, replayed: true }; throw new DomainError("ALREADY_ANSWERED", "Another response was recorded for this survey", 409); }
    const extra = Object.fromEntries(Object.entries(b).filter(([k, v]) => !["responseId", "nps", "comment", "answeredAt"].includes(k) && JSON.stringify(v ?? null).length <= 2000).slice(0, 20));
    const answers: Record<string, unknown> = { nps, ...(typeof b.comment === "string" && b.comment.trim() ? { comment: b.comment } : {}), ...(Object.keys(extra).length ? { kiorex: extra } : {}) };
    const s = await this.survey(orgId);
    const low = feedback.isLowScore(this.engineSurvey(s), { responseId, surveyId: s.id, surveyVersion: s.version, orgRef: orgId, visitRef: inv.saleId, subjectRef: inv.patientId, answers: { nps }, submittedAt: b.answeredAt });
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.feedbackInvitation.updateMany({ where: { id: inv.id, respondedAt: null }, data: { respondedAt: new Date(b.answeredAt as string) } });
        await tx.feedbackResponse.create({ data: { orgId, surveyId: s.id, surveyVersion: s.version, invitationId: inv.id, responseRef: responseId, patientId: inv.patientId, answers: answers as never, npsScore: nps, lowScore: low, submittedAt: new Date(b.answeredAt as string) } });
        if (low) {
          const now = new Date();
          await tx.complaintTicket.createMany({ data: [{ orgId, visitRef: inv.saleId, patientId: inv.patientId, source: "LOW_SCORE", summary: typeof b.comment === "string" ? b.comment.slice(0, 500) : null, ackDueAt: new Date(now.getTime() + SLA.ackHours * H), resolveDueAt: new Date(now.getTime() + SLA.resolveHours * H), history: [{ state: "OPEN", at: now.toISOString(), byRef: "kiorex-survey" }] as never }], skipDuplicates: true });
          await tx.alert.createMany({ data: [{ orgId, kind: "COMPLAINT_OPENED", severity: "WARN", title: "Low score from a customer", link: "/feedback", refType: "Sale", refId: inv.saleId, dedupeKey: `complaint:${inv.saleId}` }], skipDuplicates: true });
        }
      });
    } catch (e) {
      if ((e as { code?: string }).code !== "P2002") throw e;
      const again = await this.prisma.feedbackResponse.findUnique({ where: { invitationId: inv.id } });
      if (again?.responseRef === responseId) return { recorded: true, replayed: true };
      throw new DomainError("ALREADY_ANSWERED", "Another response was recorded for this survey", 409);
    }
    return { recorded: true, replayed: false };
  }

  /**
   * ProviderRatingUpdated from Kiorly (contracts 1.67.0, POST /vertical/v1/ratings): the provider's public rating, ids and numbers only. Idempotent on eventId;
   * an older updatedAt than the stored one is acknowledged and ignored. A new 1-2 star review (lowScoreReviewRef) raises one internal alert.
   */
  async receiveRating(orgId: string, b: Record<string, unknown>) {
    const str = (v: unknown, max: number) => typeof v === "string" && v.length >= 1 && v.length <= max;
    const dist = b.distribution as Record<string, unknown> | undefined;
    const ok = str(b.eventId, 128) && str(b.ratingId, 160) && b.providerType === "PHARMACY" && str(b.providerRef, 128) && typeof b.average === "number" && b.average >= 0 && b.average <= 5 && Number.isInteger(b.count) && (b.count as number) >= 0
      && !!dist && ["1", "2", "3", "4", "5"].every((k) => Number.isInteger(dist[k]) && (dist[k] as number) >= 0) && typeof b.dimensions === "object" && b.dimensions !== null && !Array.isArray(b.dimensions)
      && Object.values(b.dimensions as object).every((v) => typeof v === "number" && v >= 1 && v <= 5) && str(b.updatedAt, 40) && !Number.isNaN(Date.parse(b.updatedAt as string)) && (b.lowScoreReviewRef === undefined || str(b.lowScoreReviewRef, 64));
    if (!ok) throw new DomainError("VALIDATION_FAILED", "Not a ProviderRatingUpdated body for a pharmacy", 400);
    const eventId = b.eventId as string, ratingId = b.ratingId as string, updatedAt = new Date(b.updatedAt as string);
    if (await this.prisma.providerRatingEvent.findUnique({ where: { orgId_eventId: { orgId, eventId } } })) return { recorded: true, replayed: true };
    const current = await this.prisma.providerRating.findUnique({ where: { orgId_ratingId: { orgId, ratingId } } });
    const stale = !!current && current.updatedAt >= updatedAt;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.providerRatingEvent.create({ data: { eventId, orgId, ratingId, outcome: stale ? "STALE" : "APPLIED" } });
        if (!stale) {
          const data = { providerRef: b.providerRef as string, average: (b.average as number).toFixed(2), count: b.count as number, distribution: dist as never, dimensions: b.dimensions as never, updatedAt, lastEventId: eventId };
          await tx.providerRating.upsert({ where: { orgId_ratingId: { orgId, ratingId } }, create: { orgId, ratingId, ...data }, update: data });
        }
        if (typeof b.lowScoreReviewRef === "string") await tx.alert.createMany({ data: [{ orgId, kind: "PUBLIC_LOW_RATING", severity: "WARN", title: "New 1 or 2 star review on Kiorly", link: "/feedback", refType: "KiorlyReview", refId: b.lowScoreReviewRef, dedupeKey: `kiorex-review:${b.lowScoreReviewRef}` }], skipDuplicates: true });
      });
    } catch (e) { if ((e as { code?: string }).code === "P2002") return { recorded: true, replayed: true }; throw e; }
    return { recorded: true, replayed: false, stale };
  }

  async publicRatings(u: AuthUser) {
    const rows = await this.prisma.providerRating.findMany({ where: { orgId: u.orgId }, orderBy: { providerRef: "asc" } });
    const branches = new Map((await this.prisma.branch.findMany({ where: { orgId: u.orgId }, select: { id: true, name: true } })).map((x) => [x.id, x.name]));
    return rows.map((r) => ({ ratingId: r.ratingId, providerRef: r.providerRef, branch: branches.get(r.providerRef) ?? null, average: Number(r.average), count: r.count, distribution: r.distribution, dimensions: r.dimensions, updatedAt: r.updatedAt }));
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
