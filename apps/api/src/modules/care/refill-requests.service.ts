import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, conflict, notFound } from "../../common/errors";
import type { AuthUser } from "../../auth/auth-user";

/** Reply words that ask for a refill (English, Arabic, Egyptian colloquial); anything else is not a request. */
export const REFILL_WORDS = /\b(refill|renew|repeat|again)\b|جدد|تجديد|اعاد[ةه] صرف|إعادة صرف|كرر|نفس العلاج|نفس الدوا/i;
export const isRefillText = (s: string | undefined) => !!s && (REFILL_WORDS.test(s) || /^\s*(1|١)\s*$/.test(s));
const NEXT: Record<string, string[]> = { NEW: ["PREPARING", "CANCELLED"], PREPARING: ["READY", "CANCELLED"], READY: ["COLLECTED", "CANCELLED"], COLLECTED: [], CANCELLED: [] };

/** P04: refill requests queued for the pharmacist, from staff (phone, counter) or from Kiorex (patient app, WhatsApp reply through the hub ingress). */
@Injectable()
export class RefillRequestsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async create(u: AuthUser, d: { patientId: string; source: "PHONE" | "COUNTER"; prescriptionId?: string; note?: string }) {
    if (!(await this.prisma.patientRef.findFirst({ where: { id: d.patientId, orgId: u.orgId }, select: { id: true } }))) throw notFound("Customer", d.patientId);
    if (d.prescriptionId && !(await this.prisma.prescription.findFirst({ where: { id: d.prescriptionId, orgId: u.orgId, patientId: d.patientId }, select: { id: true } }))) throw notFound("Prescription", d.prescriptionId);
    const r = await this.prisma.refillRequest.create({ data: { orgId: u.orgId, branchId: u.branchId, patientId: d.patientId, source: d.source, prescriptionId: d.prescriptionId, note: d.note } });
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "refill_request.created", entityType: "RefillRequest", entityId: r.id, meta: { source: d.source } } });
    return r;
  }

  /**
   * Inbound from Kiorex (signed by the organisation's integration client): the patient app names the patient by Passport reference; a WhatsApp reply by phone and
   * only when the words ask for a refill. Idempotent on the event id. Unknown patients are accepted and ignored (nothing about the pharmacy's customers leaks).
   */
  async inbound(orgId: string, d: { eventId: string; source: "PATIENT_APP" | "WHATSAPP_REPLY"; passportRef?: string; phone?: string; text?: string }) {
    if (d.source === "WHATSAPP_REPLY" && !isRefillText(d.text)) return { accepted: true, queued: false, reason: "NOT_A_REFILL" };
    const patient = d.passportRef ? await this.prisma.patientRef.findFirst({ where: { orgId, kiorexPassportRef: d.passportRef, active: true }, select: { id: true } })
      : d.phone ? await this.prisma.patientRef.findFirst({ where: { orgId, phone: d.phone, active: true }, orderBy: { updatedAt: "desc" }, select: { id: true } }) : null;
    if (!patient) return { accepted: true, queued: false, reason: "UNKNOWN_PATIENT" };
    const rx = await this.prisma.prescription.findFirst({ where: { orgId, patientId: patient.id, status: "DISPENSED" }, orderBy: { nextRefillDueAt: "asc" }, select: { id: true, refillsAllowed: true, refillsUsed: true } });
    try {
      const r = await this.prisma.refillRequest.create({ data: { orgId, patientId: patient.id, source: d.source, externalRef: d.eventId, prescriptionId: rx && rx.refillsUsed < rx.refillsAllowed ? rx.id : null, note: d.text?.slice(0, 300) } });
      await this.prisma.alert.createMany({ data: [{ orgId, kind: "REFILL_REQUEST", severity: "INFO", title: "New refill request", link: "/care", refType: "RefillRequest", refId: r.id, dedupeKey: `refill-request:${r.id}` }], skipDuplicates: true });
      return { accepted: true, queued: true, requestId: r.id };
    } catch (e) { if ((e as { code?: string }).code === "P2002") return { accepted: true, queued: true, replayed: true }; throw e; }
  }

  async list(u: AuthUser, status?: string) {
    const rows = await this.prisma.refillRequest.findMany({ where: { orgId: u.orgId, ...(status ? { status } : { status: { in: ["NEW", "PREPARING", "READY"] } }) }, orderBy: { createdAt: "asc" }, take: 300 });
    const pts = new Map((await this.prisma.patientRef.findMany({ where: { id: { in: rows.map((r) => r.patientId) } }, select: { id: true, displayName: true, phone: true } })).map((p) => [p.id, p]));
    return rows.map((r) => ({ ...r, patient: pts.get(r.patientId) ?? null }));
  }

  async move(u: AuthUser, id: string, to: string) {
    const r = await this.prisma.refillRequest.findFirst({ where: { id, orgId: u.orgId } });
    if (!r) throw notFound("Refill request", id);
    if (!NEXT[r.status]?.includes(to)) throw new DomainError("BAD_TRANSITION", `${r.status} -> ${to} is not allowed`, 409);
    const n = await this.prisma.refillRequest.updateMany({ where: { id, status: r.status }, data: { status: to, handledBy: u.userId } });
    if (!n.count) throw conflict("REFILL_REQUEST_CHANGED", "The request changed meanwhile; reload");
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "refill_request.moved", entityType: "RefillRequest", entityId: id, meta: { from: r.status, to } } });
    return { ...r, status: to };
  }
}
