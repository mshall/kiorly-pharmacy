import { Inject, Injectable } from "@nestjs/common";
import { LINE_ORDER } from "../../common/line-order";
import { PRESCRIPTION_LINE_ORDER, SALE_LINE_ORDER } from "../../common/sale-line-order";
import { dataProtection, xlsxWriter } from "@kiorly/engines";
const dataProtectionZip = xlsxWriter.zipStore;
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, conflict, notFound } from "../../common/errors";
import { marketToday } from "../../common/dates";

import type { AuthUser } from "../../auth/auth-user";

const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : undefined);
/** NEEDS_HUMAN (counsel): response and extension days per market. Placeholders until counsel confirms Egypt PDPL and Saudi PDPL deadlines. */
export const DSR_POLICY: Record<string, dataProtection.DsrPolicy> = { EG: { market: "EG", responseDays: 30, extensionDays: 30 }, SA: { market: "SA", responseDays: 30, extensionDays: 30 } };
const policy = (market: string) => DSR_POLICY[market] ?? { market, responseDays: 30, extensionDays: 30 };
/** Record types the Pharmacy holds about a customer. The controlled register is a legal register: never erased or disposed by code. */
export const RECORD_TYPES = ["CUSTOMER_PROFILE", "PRESCRIPTION", "DISPENSING", "SALE", "FORM_SUBMISSION", "INSURANCE_CLAIM", "DELIVERY", "CONTROLLED_REGISTER"] as const;
type DR = { id: string; orgId: string; patientId: string; kind: string; state: string; receivedAt: Date; dueOn: Date; extended: boolean; identityMethod: string | null; outcome: unknown; history: unknown };
const engine = (r: DR): dataProtection.DataRequest => ({ requestId: r.id, orgRef: r.orgId, subjectRef: r.patientId, kind: r.kind as dataProtection.DsrKind, state: r.state as dataProtection.DsrState, receivedAt: r.receivedAt.toISOString(), dueOn: day(r.dueOn)!, extended: r.extended, ...(r.identityMethod ? { identityMethod: r.identityMethod } : {}), ...(r.outcome ? { outcome: r.outcome as dataProtection.DataRequest["outcome"] } : {}), history: r.history as dataProtection.DataRequest["history"] });
const dp = <T>(fn: () => T): T => { try { return fn(); } catch (e) { throw new DomainError("DATA_REQUEST_REFUSED", (e as Error).message, 409); } };

/**
 * S19 data protection on the shared engine: data-subject requests (identity first, market deadline with one extension, reasons for anything withheld),
 * access and portability exports with a hashed manifest, erasure plans that keep what a legal hold or a running retention period protects, legal holds,
 * and retention rules that exist only with counsel's reference (no rule = keep). Disposal anonymises the customer profile and free-text personal data;
 * prescriptions, dispensings, sales and the controlled register are never erased by code.
 */
@Injectable()
export class PrivacyService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private async market(orgId: string) { return (await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId }, select: { marketCode: true } })).marketCode; }

  // ---------- requests
  async receive(u: AuthUser, d: { patientId: string; kind: string }) {
    if (!(await this.prisma.patientRef.findFirst({ where: { id: d.patientId, orgId: u.orgId }, select: { id: true } }))) throw notFound("Customer", d.patientId);
    const r = dp(() => dataProtection.receiveRequest({ requestId: "new", orgRef: u.orgId, subjectRef: d.patientId, kind: d.kind as dataProtection.DsrKind, receivedAt: new Date().toISOString(), byRef: u.userId }, policy(u.market)));
    const row = await this.prisma.dataRequest.create({ data: { orgId: u.orgId, patientId: d.patientId, kind: r.kind, state: r.state, receivedAt: new Date(r.receivedAt), dueOn: new Date(`${r.dueOn}T00:00:00Z`), history: r.history as never, createdBy: u.userId } });
    await this.audit(u, "dsr.received", row.id, { kind: r.kind });
    return row;
  }
  async list(u: AuthUser, state?: string) {
    const rows = await this.prisma.dataRequest.findMany({ where: { orgId: u.orgId, ...(state ? { state } : {}) }, orderBy: { dueOn: "asc" }, take: 300 });
    const names = new Map((await this.prisma.patientRef.findMany({ where: { id: { in: rows.map((r) => r.patientId) } }, select: { id: true, displayName: true } })).map((p) => [p.id, p.displayName]));
    const on = day(marketToday())!;
    return rows.map((r) => ({ ...r, dueOn: day(r.dueOn), customer: names.get(r.patientId) ?? null, overdue: dataProtection.isOverdue(engine(r), on) }));
  }
  private async request(u: AuthUser, id: string) { const r = await this.prisma.dataRequest.findFirst({ where: { id, orgId: u.orgId } }); if (!r) throw notFound("Data request", id); return r; }

  async move(u: AuthUser, id: string, d: { to: string; identityMethod?: string; note?: string; outcome?: dataProtection.DataRequest["outcome"] }) {
    const r = await this.request(u, id);
    const m = dp(() => dataProtection.moveRequest(engine(r), d.to as dataProtection.DsrState, new Date().toISOString(), u.userId, { identityMethod: d.identityMethod, note: d.note, outcome: d.outcome }));
    const n = await this.prisma.dataRequest.updateMany({ where: { id, state: r.state }, data: { state: m.state, identityMethod: m.identityMethod ?? null, outcome: (m.outcome ?? null) as never, history: m.history as never } });
    if (!n.count) throw conflict("DATA_REQUEST_CHANGED", "The request changed meanwhile; reload");
    await this.audit(u, "dsr.moved", id, { from: r.state, to: m.state });
    return this.request(u, id);
  }
  async extend(u: AuthUser, id: string, reason: string) {
    const r = await this.request(u, id);
    const m = dp(() => dataProtection.extend(engine(r), policy(u.market), new Date().toISOString(), u.userId, reason));
    await this.prisma.dataRequest.update({ where: { id }, data: { dueOn: new Date(`${m.dueOn}T00:00:00Z`), extended: true, history: m.history as never } });
    await this.audit(u, "dsr.extended", id, { dueOn: m.dueOn });
    return this.request(u, id);
  }

  /** Access / portability: a ZIP of the customer's records (JSON per record type) plus a manifest with each part's SHA-256 and the manifest hash. */
  async exportBundle(u: AuthUser, id: string) {
    const r = await this.request(u, id);
    if (!["ACCESS", "PORTABILITY"].includes(r.kind)) throw new DomainError("DATA_REQUEST_KIND", "Exports are for access and portability requests", 409);
    if (!["IDENTITY_VERIFIED", "IN_PROGRESS"].includes(r.state)) throw new DomainError("IDENTITY_NOT_VERIFIED", "Verify the requester's identity before releasing any data", 409);
    const pid = r.patientId, org = u.orgId;
    const [profile, rx, disp, sales, forms, claims, deliveries] = await Promise.all([
      this.prisma.patientRef.findUniqueOrThrow({ where: { id: pid } }),
      this.prisma.prescription.findMany({ where: { orgId: org, patientId: pid }, include: { lines: { orderBy: PRESCRIPTION_LINE_ORDER } }, orderBy: [{ receivedAt: "asc" }, { id: "asc" }] }),
      this.prisma.dispensing.findMany({ where: { orgId: org, patientId: pid }, include: { lines: { orderBy: LINE_ORDER } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
      this.prisma.sale.findMany({ where: { orgId: org, patientId: pid }, include: { lines: { orderBy: SALE_LINE_ORDER }, payments: { orderBy: { id: "asc" } } }, orderBy: [{ soldAt: "asc" }, { id: "asc" }] }),
      this.prisma.formSubmission.findMany({ where: { orgId: org, patientId: pid } }),
      this.prisma.insurerClaim.findMany({ where: { orgId: org, patientId: pid } }),
      this.prisma.deliveryOrder.findMany({ where: { orgId: org, patientId: pid }, omit: { otpHash: true } }),
    ]);
    const { nationalIdHash: _h, ...safeProfile } = profile; void _h;
    const json = (v: unknown) => Buffer.from(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 1), "utf8");
    const parts: dataProtection.ExportPart[] = [
      { recordType: "CUSTOMER_PROFILE", recordId: pid, mimeType: "application/json", bytes: json(safeProfile) },
      { recordType: "PRESCRIPTION", recordId: "all", mimeType: "application/json", bytes: json(rx) },
      { recordType: "DISPENSING", recordId: "all", mimeType: "application/json", bytes: json(disp) },
      { recordType: "SALE", recordId: "all", mimeType: "application/json", bytes: json(sales) },
      { recordType: "FORM_SUBMISSION", recordId: "all", mimeType: "application/json", bytes: json(forms) },
      { recordType: "INSURANCE_CLAIM", recordId: "all", mimeType: "application/json", bytes: json(claims) },
      { recordType: "DELIVERY", recordId: "all", mimeType: "application/json", bytes: json(deliveries) },
    ];
    const started = r.state === "IDENTITY_VERIFIED" ? await this.move(u, id, { to: "IN_PROGRESS", note: "export generated" }) : r;
    const manifest = dp(() => dataProtection.exportManifest(engine(started), parts, new Date().toISOString()));
    await this.audit(u, "dsr.exported", id, { manifest: manifest.manifestSha256 });
    return { zip: dataProtectionZip([["manifest.json", json(manifest)], ...parts.map((p) => [`${p.recordType.toLowerCase()}.json`, p.bytes] as [string, Buffer])]), manifest };
  }

  /** Record metadata for retention and erasure (one row per customer record the Pharmacy holds). */
  private async records(orgId: string, market: string, patientId?: string): Promise<dataProtection.RecordMeta[]> {
    const where = { orgId, ...(patientId ? { id: patientId } : {}) };
    const patients = await this.prisma.patientRef.findMany({ where, select: { id: true, createdAt: true, updatedAt: true } });
    const ids = patients.map((p) => p.id);
    const [rx, forms, deliveries, sales] = await Promise.all([
      this.prisma.prescription.findMany({ where: { orgId, patientId: { in: ids } }, select: { id: true, patientId: true, receivedAt: true } }),
      this.prisma.formSubmission.findMany({ where: { orgId, patientId: { in: ids } }, select: { id: true, patientId: true, submittedAt: true } }),
      this.prisma.deliveryOrder.findMany({ where: { orgId, patientId: { in: ids } }, select: { id: true, patientId: true, createdAt: true, deliveredAt: true } }),
      this.prisma.sale.groupBy({ by: ["patientId"], where: { orgId, patientId: { in: ids } }, _max: { soldAt: true } }),
    ]);
    const last = new Map(sales.map((s) => [s.patientId, s._max.soldAt]));
    return [
      ...patients.map((p) => ({ recordId: p.id, orgRef: orgId, market, recordType: "CUSTOMER_PROFILE", subjectRef: p.id, createdOn: day(p.createdAt)!, lastActivityOn: day([p.updatedAt, last.get(p.id)].filter(Boolean).sort().at(-1) as Date) })),
      ...rx.map((x) => ({ recordId: x.id, orgRef: orgId, market, recordType: "PRESCRIPTION", subjectRef: x.patientId!, createdOn: day(x.receivedAt)! })),
      ...forms.map((x) => ({ recordId: x.id, orgRef: orgId, market, recordType: "FORM_SUBMISSION", subjectRef: x.patientId, createdOn: day(x.submittedAt)! })),
      ...deliveries.map((x) => ({ recordId: x.id, orgRef: orgId, market, recordType: "DELIVERY", subjectRef: x.patientId!, createdOn: day(x.createdAt)!, ...(x.deliveredAt ? { closedOn: day(x.deliveredAt) } : {}) })),
    ];
  }
  private async rulesAndHolds(orgId: string, market: string) {
    const [rules, holds] = await Promise.all([this.prisma.retentionRule.findMany({ where: { orgId } }), this.prisma.legalHold.findMany({ where: { orgId, releasedAt: null } })]);
    return {
      rules: rules.map((r) => ({ market, recordType: r.recordType, months: r.months, from: r.anchor as dataProtection.RetentionRule["from"], basis: r.basis, approvedBy: r.approvedBy })),
      holds: holds.map((h) => ({ holdId: h.id, orgRef: orgId, ...(h.patientId ? { subjectRef: h.patientId } : {}), ...(h.recordType ? { recordType: h.recordType } : {}), reason: h.reason, placedBy: h.placedBy, placedAt: h.placedAt.toISOString() })),
    };
  }

  async erasurePlan(u: AuthUser, id: string) {
    const r = await this.request(u, id);
    if (r.kind !== "ERASURE") throw new DomainError("DATA_REQUEST_KIND", "Erasure plans are for erasure requests", 409);
    const market = await this.market(u.orgId);
    const { rules, holds } = await this.rulesAndHolds(u.orgId, market);
    return dataProtection.erasurePlan(await this.records(u.orgId, market, r.patientId), rules, holds, engine(r), day(marketToday())!);
  }

  /** Executes an erasure plan: only what the plan allows; the outcome lists what was kept and why. */
  async erase(u: AuthUser, id: string) {
    const r = await this.request(u, id);
    if (!["IDENTITY_VERIFIED", "IN_PROGRESS"].includes(r.state)) throw new DomainError("IDENTITY_NOT_VERIFIED", "Verify the requester's identity first", 409);
    if (r.state === "IDENTITY_VERIFIED") await this.move(u, id, { to: "IN_PROGRESS", note: "erasure started" });
    const plan = await this.erasurePlan(u, id);
    const records = await this.records(u.orgId, await this.market(u.orgId), r.patientId);
    const done = await this.dispose(u.orgId, plan.erase.map((rid) => records.find((x) => x.recordId === rid)!).filter(Boolean));
    const outcome = { fulfilled: [...new Set(done)], withheld: [...new Map(plan.keep.map((k) => [k.recordType, { recordType: k.recordType, reason: k.reason }])).values()] };
    await this.move(u, id, { to: outcome.withheld.length ? (outcome.fulfilled.length ? "PARTIALLY_FULFILLED" : "REFUSED") : "FULFILLED", outcome, note: "erasure plan executed" });
    return { erased: plan.erase.length, kept: plan.keep };
  }

  /** Anonymises disposable records (profile, form answers, delivery address); every other record type is never removed by code. Returns the record types touched. */
  private async dispose(orgId: string, recs: dataProtection.RecordMeta[]) {
    const touched: string[] = [];
    for (const x of recs) {
      if (x.recordType === "CUSTOMER_PROFILE") await this.prisma.patientRef.update({ where: { id: x.recordId }, data: { displayName: "Erased customer", phone: null, email: null, address: null, dateOfBirth: null, nationalIdHash: null, nationalIdLast4: null, medicalNotes: null, allergies: [], chronicConditions: [], externalId: null, kiorlyPassportRef: null, consentMarketing: false, active: false } });
      else if (x.recordType === "FORM_SUBMISSION") await this.prisma.formSubmission.update({ where: { id: x.recordId }, data: { answers: {}, attestation: Prisma.DbNull } });
      else if (x.recordType === "DELIVERY") await this.prisma.deliveryOrder.update({ where: { id: x.recordId }, data: { recipientName: "Erased", phone: "-", address: "erased", lat: null, lng: null, notes: null, podName: null } });
      else continue;
      touched.push(x.recordType);
      await this.prisma.auditLog.create({ data: { orgId, actorId: null, action: "privacy.disposed", entityType: x.recordType, entityId: x.recordId } });
    }
    return touched;
  }

  // ---------- retention and holds
  async rules(u: AuthUser) { return { recordTypes: RECORD_TYPES, rules: await this.prisma.retentionRule.findMany({ where: { orgId: u.orgId } }), holds: await this.prisma.legalHold.findMany({ where: { orgId: u.orgId }, orderBy: { placedAt: "desc" } }) }; }
  async setRule(u: AuthUser, d: { recordType: string; months: number | null; anchor?: string; basis: string }) {
    if (!(RECORD_TYPES as readonly string[]).includes(d.recordType)) throw new DomainError("VALIDATION_FAILED", "Unknown record type", 400);
    if (d.recordType === "CONTROLLED_REGISTER" && d.months !== null) throw new DomainError("RETENTION_NOT_ALLOWED", "The controlled register is kept for ever by code", 409);
    const r = await this.prisma.retentionRule.upsert({ where: { orgId_recordType: { orgId: u.orgId, recordType: d.recordType } }, create: { orgId: u.orgId, recordType: d.recordType, months: d.months, anchor: d.anchor ?? "LAST_ACTIVITY", basis: d.basis, approvedBy: u.userId }, update: { months: d.months, anchor: d.anchor ?? "LAST_ACTIVITY", basis: d.basis, approvedBy: u.userId } });
    await this.audit(u, "retention.rule_set", r.id, { recordType: d.recordType, months: d.months, basis: d.basis });
    return r;
  }
  async placeHold(u: AuthUser, d: { patientId?: string; recordType?: string; reason: string }) {
    if (d.patientId && !(await this.prisma.patientRef.findFirst({ where: { id: d.patientId, orgId: u.orgId }, select: { id: true } }))) throw notFound("Customer", d.patientId);
    const h = await this.prisma.legalHold.create({ data: { orgId: u.orgId, patientId: d.patientId, recordType: d.recordType, reason: d.reason, placedBy: u.userId } });
    await this.audit(u, "legal_hold.placed", h.id, { patientId: d.patientId ?? null, recordType: d.recordType ?? null });
    return h;
  }
  async releaseHold(u: AuthUser, id: string) {
    const n = await this.prisma.legalHold.updateMany({ where: { id, orgId: u.orgId, releasedAt: null }, data: { releasedAt: new Date(), releasedBy: u.userId } });
    if (!n.count) throw notFound("Legal hold", id);
    await this.audit(u, "legal_hold.released", id, {});
    return { ok: true };
  }
  /** Disposal run over every customer record of the organisation (engine disposalRun); preview counts, or execute the anonymisation. */
  async disposal(u: AuthUser, execute: boolean) {
    const market = await this.market(u.orgId);
    const { rules, holds } = await this.rulesAndHolds(u.orgId, market);
    const recs = await this.records(u.orgId, market);
    const run = dataProtection.disposalRun(recs, rules, holds, u.orgId, day(marketToday())!);
    if (!execute) return { ...run, dispose: run.dispose.length };
    const touched = await this.dispose(u.orgId, run.dispose.map((id) => recs.find((r) => r.recordId === id)!).filter(Boolean));
    await this.audit(u, "retention.disposal_run", "run", { disposed: touched.length });
    return { disposed: touched.length, retained: run.retained };
  }

  private async audit(u: AuthUser, action: string, id: string, meta: Record<string, unknown>) { await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action, entityType: action.split(".")[0]!, entityId: id, meta: meta as never } }); }
}
