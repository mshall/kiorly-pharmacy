import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, notFound } from "../../common/errors";
import { resolveBranchId } from "../../common/branch-scope";
import { marketToday } from "../../common/dates";
import type { AuthUser } from "../../auth/auth-user";
import { checkServiceValues, type ServiceKind } from "./services.core";

/** P05 clinical service records: recorded by a pharmacist, on the customer's file, never interpreted by the software. */
@Injectable()
export class ServiceRecordsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  async create(u: AuthUser, d: { patientId: string; branchId?: string; kind: ServiceKind; values: Record<string, unknown>; notes?: string; followUpOn?: string }) {
    if (!u.pharmacistLicenceNo) throw new DomainError("PHARMACIST_REQUIRED", "A clinical service is recorded by a licensed pharmacist", 403);
    const branchId = await resolveBranchId(this.prisma, u, d.branchId);
    if (!(await this.prisma.patientRef.findFirst({ where: { id: d.patientId, orgId: u.orgId }, select: { id: true } }))) throw notFound("Customer", d.patientId);
    const c = checkServiceValues(d.kind, d.values ?? {});
    if (!c.ok) throw new DomainError("SERVICE_VALUES_INVALID", "Some values are missing or not plausible", 422, { problems: c.problems });
    if (d.followUpOn && d.followUpOn < marketToday().toISOString().slice(0, 10)) throw new DomainError("FOLLOW_UP_PAST", "The follow-up date is in the past", 422);
    const r = await this.prisma.serviceRecord.create({ data: { orgId: u.orgId, branchId, patientId: d.patientId, kind: d.kind, values: c.values as never, notes: d.notes, followUpOn: d.followUpOn ? new Date(`${d.followUpOn}T00:00:00Z`) : null, recordedBy: u.userId } });
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "service.recorded", entityType: "ServiceRecord", entityId: r.id, meta: { kind: d.kind } } });
    return r;
  }
  async list(u: AuthUser, q: { patientId?: string; kind?: string }) {
    const rows = await this.prisma.serviceRecord.findMany({ where: { orgId: u.orgId, ...(q.patientId ? { patientId: q.patientId } : {}), ...(q.kind ? { kind: q.kind } : {}) }, orderBy: { recordedAt: "desc" }, take: 200 });
    const [pts, staff] = await Promise.all([this.prisma.patientRef.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.patientId))] } }, select: { id: true, displayName: true } }), this.prisma.staffUser.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.recordedBy))] } }, select: { id: true, displayName: true } })]);
    return rows.map((r) => ({ ...r, followUpOn: r.followUpOn?.toISOString().slice(0, 10) ?? null, customer: pts.find((p) => p.id === r.patientId)?.displayName ?? null, pharmacist: staff.find((s) => s.id === r.recordedBy)?.displayName ?? null }));
  }
}
