import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import * as kvf from "@kiorly/vertical-framework";
import { PrismaService } from "../../prisma/prisma.service";
import { OutboxService } from "../../outbox/outbox.service";
import { DomainError, conflict, notFound } from "../../common/errors";
import { emitVerticalEvents } from "../../common/vertical-events";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import type { AuthUser } from "../../auth/auth-user";

type Row = { id: string; orgId: string; templateRef: string; version: number; kind: string; title: unknown; fields: unknown; signRequired: boolean; status: string; approvedBy: string | null; legalReviewRef: string | null; publishedAt: Date | null };
const STATUS: Record<string, number> = { INVALID_INPUT: 422, ANSWER_REQUIRED: 422, LEGAL_REVIEW_REQUIRED: 422, SIGNATURE_REQUIRED: 422, GUARDIAN_REQUIRED: 422, TEMPLATE_NOT_PUBLISHED: 409, INVALID_TRANSITION: 409 };
/** KVF errors carry a stable code; they become the Pharmacy's uniform API error. */
const k = <T>(fn: () => T): T => { try { return fn(); } catch (e) { if (e instanceof kvf.DomainError) throw new DomainError(e.code === "INVALID_INPUT" ? "FORM_INVALID" : e.code === "INVALID_TRANSITION" ? "FORM_STATE_INVALID" : e.code, e.message, STATUS[e.code] ?? 422, e.details); throw e; } };
const tpl = (r: Row): kvf.FormTemplate => ({ templateRef: r.templateRef, version: r.version, product: "PHARMACY", orgRef: r.orgId, kind: r.kind as kvf.FormKind, title: r.title as kvf.FormTemplate["title"], fields: r.fields as kvf.FormField[], requiresSignature: r.signRequired, status: r.status as kvf.FormTemplate["status"], authoredBy: "PROVIDER", ...(r.approvedBy ? { approvedBy: r.approvedBy } : {}), ...(r.legalReviewRef ? { legalReviewRef: r.legalReviewRef } : {}), ...(r.publishedAt ? { publishedAt: r.publishedAt.toISOString() } : {}) });

/**
 * S03 digital forms on the shared KVF `forms` engine: the pharmacy authors bilingual intake, consent and questionnaire forms (never Kiorly-written
 * clinical or legal wording), publishes a version (a signed form only with the legal-review reference: counsel stays a human gate), and staff or the
 * customer on the counter tablet fill it. Answers stay in the Pharmacy; FormSubmitted carries ids and the answers digest only.
 */
/** API shape keeps the KVF names (requiresSignature, signature); the columns are signRequired and attestation. */
const tview = <T extends { signRequired: boolean }>(r: T) => { const { signRequired, ...rest } = r; return { ...rest, requiresSignature: signRequired }; };
const view = <T extends { attestation: unknown }>(r: T) => { const { attestation, ...rest } = r; return { ...rest, signature: attestation }; };

@Injectable()
export class FormsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(OutboxService) private readonly outbox: OutboxService, @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService) {}

  async templates(u: AuthUser, status?: string) {
    return (await this.prisma.formTemplate.findMany({ where: { orgId: u.orgId, ...(status ? { status } : {}) }, orderBy: [{ templateRef: "asc" }, { version: "desc" }] })).map(tview);
  }

  async create(u: AuthUser, d: { templateRef: string; kind: string; title: { en: string; ar: string }; fields: kvf.FormField[]; requiresSignature?: boolean }) {
    const t: kvf.FormTemplate = { templateRef: d.templateRef, version: 1, product: "PHARMACY", orgRef: u.orgId, kind: d.kind as kvf.FormKind, title: d.title, fields: d.fields, requiresSignature: !!d.requiresSignature, status: "DRAFT", authoredBy: "PROVIDER" };
    k(() => kvf.checkTemplate(t));
    try {
      const r = await this.prisma.formTemplate.create({ data: { orgId: u.orgId, templateRef: t.templateRef, version: 1, kind: t.kind, title: t.title as never, fields: t.fields as never, signRequired: !!t.requiresSignature, createdBy: u.userId } });
      await this.audit(u, "form.template_created", r.id, { templateRef: t.templateRef });
      return tview(r);
    } catch (e) { if ((e as { code?: string }).code === "P2002") throw conflict("FORM_EXISTS", "A form with this reference already exists; make a new version instead"); throw e; }
  }

  private async row(u: AuthUser, id: string) {
    const r = await this.prisma.formTemplate.findFirst({ where: { id, orgId: u.orgId } });
    if (!r) throw notFound("Form", id);
    return r;
  }

  /** Publishing retires the earlier published version of the same form (one fillable version at a time). */
  async publish(u: AuthUser, id: string, legalReviewRef?: string) {
    const r = await this.row(u, id);
    const p = k(() => kvf.publishTemplate(tpl(r), { by: u.userId, at: new Date().toISOString(), legalReviewRef }));
    return this.prisma.$transaction(async (tx) => {
      await tx.formTemplate.updateMany({ where: { orgId: u.orgId, templateRef: r.templateRef, status: "PUBLISHED", id: { not: id } }, data: { status: "RETIRED" } });
      const n = await tx.formTemplate.updateMany({ where: { id, status: "DRAFT" }, data: { status: "PUBLISHED", approvedBy: p.approvedBy, legalReviewRef: p.legalReviewRef ?? null, publishedAt: new Date(p.publishedAt!) } });
      if (!n.count) throw conflict("FORM_STATE_INVALID", "This version changed meanwhile");
      await tx.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "form.published", entityType: "FormTemplate", entityId: id, meta: { version: r.version, legalReviewRef: p.legalReviewRef ?? null } } });
      return tview(await tx.formTemplate.findUniqueOrThrow({ where: { id } }));
    });
  }

  async retire(u: AuthUser, id: string) {
    const r = await this.row(u, id);
    k(() => kvf.retireTemplate(tpl(r)));
    await this.prisma.formTemplate.update({ where: { id }, data: { status: "RETIRED" } });
    await this.audit(u, "form.retired", id);
    return { ok: true };
  }

  /** A wording or field change is a new DRAFT version; the published version stays fillable until the new one is published. */
  async nextVersion(u: AuthUser, id: string, d: { title?: { en: string; ar: string }; fields?: kvf.FormField[]; requiresSignature?: boolean }) {
    const r = await this.row(u, id);
    const latest = await this.prisma.formTemplate.findFirstOrThrow({ where: { orgId: u.orgId, templateRef: r.templateRef }, orderBy: { version: "desc" } });
    if (latest.status === "DRAFT") throw conflict("FORM_DRAFT_EXISTS", "This form already has a draft version; edit or publish it first", { id: latest.id });
    const n = k(() => kvf.nextVersion({ ...tpl(r), version: latest.version }, { ...(d.title ? { title: d.title } : {}), ...(d.fields ? { fields: d.fields } : {}), ...(d.requiresSignature !== undefined ? { requiresSignature: d.requiresSignature } : {}) }));
    k(() => kvf.checkTemplate(n));
    const row = await this.prisma.formTemplate.create({ data: { orgId: u.orgId, templateRef: n.templateRef, version: n.version, kind: n.kind, title: n.title as never, fields: n.fields as never, signRequired: !!n.requiresSignature, createdBy: u.userId } });
    await this.audit(u, "form.version_created", row.id, { version: n.version });
    return tview(row);
  }

  /** Fills the published form for a customer (staff or counter tablet). The previous submission of the same form is linked (versioned history). */
  async submit(u: AuthUser, d: { templateId: string; patientId: string; channel: "STAFF" | "KIOSK"; answers: kvf.Answers; patientIsMinor?: boolean; signature?: { by: "PATIENT" | "GUARDIAN"; signerName: string; guardianRef?: string; data: string } }) {
    const r = await this.row(u, d.templateId);
    if (!(await this.prisma.patientRef.findFirst({ where: { id: d.patientId, orgId: u.orgId }, select: { id: true } }))) throw notFound("Customer", d.patientId);
    const prevRow = await this.prisma.formSubmission.findFirst({ where: { orgId: u.orgId, patientId: d.patientId, templateRef: r.templateRef }, orderBy: { submittedAt: "desc" } });
    const previous = prevRow ? { submissionId: prevRow.id, templateRef: prevRow.templateRef, templateVersion: prevRow.templateVersion, orgRef: u.orgId, patientRef: prevRow.patientId, channel: prevRow.channel as kvf.FormChannel, answers: prevRow.answers as kvf.Answers, answersSha256: prevRow.answersSha256, submittedAt: prevRow.submittedAt.toISOString() } : undefined;
    const id = `fs_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
    const s = k(() => kvf.submitForm(tpl(r), { submissionId: id, patientRef: d.patientId, channel: d.channel, answers: d.answers, at: new Date().toISOString(), patientIsMinor: d.patientIsMinor, previous, signature: d.signature }));
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.formSubmission.create({ data: { id, orgId: u.orgId, templateId: r.id, templateRef: r.templateRef, templateVersion: r.version, patientId: d.patientId, channel: d.channel, answers: s.answers as never, answersSha256: s.answersSha256, attestation: (s.signature ?? null) as never, supersedes: s.supersedes ?? null, submittedBy: u.userId, submittedAt: new Date(s.submittedAt) } });
      await tx.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "form.submitted", entityType: "FormSubmission", entityId: id, meta: { templateRef: r.templateRef, version: r.version, signed: !!s.signature } } });
      if (emitVerticalEvents(this.flags, { orgId: u.orgId, market: u.market })) await this.outbox.enqueue({ orgId: u.orgId, type: "FormSubmitted", aggregateType: "FormSubmission", aggregateId: id, dedupeKey: `form:${id}`, data: kvf.formSubmittedData(tpl(r), s) }, tx);
      return { ...view(row), changed: kvf.diffAnswers(previous?.answers, s.answers) };
    });
  }

  /** A customer's submissions, newest first, each with what changed since the one before (highlighted for staff). */
  async submissions(u: AuthUser, q: { patientId?: string; templateRef?: string; unreviewed?: boolean }) {
    const rows = await this.prisma.formSubmission.findMany({ where: { orgId: u.orgId, ...(q.patientId ? { patientId: q.patientId } : {}), ...(q.templateRef ? { templateRef: q.templateRef } : {}), ...(q.unreviewed ? { reviewedAt: null } : {}) }, orderBy: { submittedAt: "desc" }, take: 200 });
    const prev = new Map((rows.length ? await this.prisma.formSubmission.findMany({ where: { id: { in: rows.map((r) => r.supersedes).filter(Boolean) as string[] } } }) : []).map((r) => [r.id, r]));
    const patients = new Map((await this.prisma.patientRef.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.patientId))] } }, select: { id: true, displayName: true } })).map((p) => [p.id, p.displayName]));
    return rows.map((r) => ({ ...view(r), patientName: patients.get(r.patientId) ?? null, changed: kvf.diffAnswers(r.supersedes ? (prev.get(r.supersedes)?.answers as kvf.Answers | undefined) : undefined, r.answers as kvf.Answers) }));
  }

  async review(u: AuthUser, id: string) {
    const n = await this.prisma.formSubmission.updateMany({ where: { id, orgId: u.orgId, reviewedAt: null }, data: { reviewedBy: u.userId, reviewedAt: new Date() } });
    if (!n.count) throw notFound("Submission", id);
    await this.audit(u, "form.reviewed", id);
    return { ok: true };
  }

  private async audit(u: AuthUser, action: string, entityId: string, meta?: Record<string, unknown>) { await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action, entityType: action.startsWith("form.template") || action.startsWith("form.published") || action.startsWith("form.retired") || action.startsWith("form.version") ? "FormTemplate" : "FormSubmission", entityId, meta: (meta ?? {}) as never } }); }
}
