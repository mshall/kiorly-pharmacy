import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { OutboxService } from "../../outbox/outbox.service";
import { DomainError, conflict, notFound } from "../../common/errors";
import { resolveBranchId } from "../../common/branch-scope";
import { marketToday } from "../../common/dates";
import { emitVerticalEvents } from "../../common/vertical-events";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import type { AuthUser } from "../../auth/auth-user";
import { toGtin14 } from "../inventory";
import { SERIAL_TRANSITIONS, decideDispense, readSerialScan, type PackState, type ScannedPack } from "./serials.core";
import { trackTraceFor } from "./track-trace.port";

const scanError = (problems: string[]) => new DomainError("SERIAL_SCAN_INVALID", "This is not a complete GS1 serialised pack code (GTIN, serial, lot and expiry are all needed)", 422, { problems });

/**
 * P01 track and trace. Every serialised pack is scanned at receipt (stored, optionally verified) and at dispensing (checked, marked
 * DISPENSED once). National verification and reporting go through the adapter chosen by KX_WIRE_TRACK_TRACE (off by default;
 * national adapters are scaffolds that refuse). No patient data is stored on a pack.
 */
@Injectable()
export class SerialsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(OutboxService) private readonly outbox: OutboxService, @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService) {}

  private read(scan: string): ScannedPack {
    const r = readSerialScan(scan);
    if (!r.ok) throw scanError(r.problems);
    return r.pack;
  }

  /** Parses a scan without saving anything (for the scanner screen). */
  async preview(user: AuthUser, scan: string) {
    const r = readSerialScan(scan);
    if (!r.ok) return { ok: false as const, problems: r.problems };
    const [drug, existing] = await Promise.all([this.drugFor(user.orgId, r.pack.gtin), this.prisma.serialisedPack.findUnique({ where: { orgId_gtin_serial: { orgId: user.orgId, gtin: r.pack.gtin, serial: r.pack.serial } } })]);
    return { ok: true as const, pack: r.pack, drug, existing: existing ? { id: existing.id, state: existing.state, branchId: existing.branchId } : null };
  }

  private async drugFor(orgId: string, gtin14: string) {
    const forms = [14, 13, 12, 8].map((n) => gtin14.slice(14 - n)).filter((g) => g.length === 14 || /^0+$/.test(gtin14.slice(0, 14 - g.length)));
    const drugs = await this.prisma.drug.findMany({ where: { OR: [{ orgId }, { orgId: null }], gtin: { in: forms } }, select: { id: true, brandName: true, brandNameAr: true, strength: true, gtin: true, orgId: true }, take: 10 });
    const exact = drugs.filter((d) => toGtin14(d.gtin) === gtin14);
    return exact.find((d) => d.orgId === orgId) ?? exact[0] ?? null;
  }

  async receive(user: AuthUser, d: { scan: string; branchId?: string; drugId?: string }) {
    const pack = this.read(d.scan);
    const branchId = await resolveBranchId(this.prisma, user, d.branchId);
    const drug = d.drugId ? await this.prisma.drug.findFirst({ where: { id: d.drugId, OR: [{ orgId: user.orgId }, { orgId: null }] }, select: { id: true, gtin: true } }) : await this.drugFor(user.orgId, pack.gtin);
    if (d.drugId && !drug) throw notFound("Drug", d.drugId);
    if (drug && drug.gtin && toGtin14(drug.gtin) !== pack.gtin) throw new DomainError("SERIAL_GTIN_MISMATCH", "The scanned GTIN belongs to another medicine than the one selected", 422, { scanned: pack.gtin, drugGtin: toGtin14(drug.gtin) });
    const lot = drug ? await this.prisma.stockLot.findFirst({ where: { orgId: user.orgId, branchId, drugId: drug.id, lotNumber: pack.lot }, select: { id: true } }) : null;
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: user.orgId }, select: { marketCode: true } });
    const adapter = trackTraceFor(tenant.marketCode);
    const v = await adapter.verify(pack);
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const r = await tx.serialisedPack.create({ data: { orgId: user.orgId, branchId, drugId: drug?.id ?? null, lotId: lot?.id ?? null, gtin: pack.gtin, serial: pack.serial, lot: pack.lot, expiry: new Date(`${pack.expiry}T00:00:00.000Z`), rawScan: pack.rawScan, state: v.verification === "FAILED" ? "QUARANTINED" : "IN_STOCK", stateReason: v.verification === "FAILED" ? "national verification failed at receipt" : null, verification: v.verification, verifiedVia: adapter.id, verificationNote: v.note ?? null, receivedBy: user.userId } });
        await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "serial.received", entityType: "SerialisedPack", entityId: r.id, meta: { gtin: pack.gtin, verification: v.verification, via: adapter.id } } });
        return r;
      });
      return { pack: row, drugMatched: !!drug, lotMatched: !!lot };
    } catch (e) {
      if ((e as { code?: string }).code !== "P2002") throw e;
      const existing = await this.prisma.serialisedPack.findUniqueOrThrow({ where: { orgId_gtin_serial: { orgId: user.orgId, gtin: pack.gtin, serial: pack.serial } } });
      await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "serial.duplicate_scan", entityType: "SerialisedPack", entityId: existing.id, meta: { at: "receipt", existingState: existing.state } } });
      await this.raiseSuspect(user.orgId, branchId, existing.id, "receipt");
      throw conflict("SERIAL_DUPLICATE", "This serial number was already received. A second pack with the same serial may be counterfeit: set it aside and report it", { packId: existing.id, state: existing.state });
    }
  }

  private async raiseSuspect(orgId: string, branchId: string, packId: string, at: string) {
    // createMany + skipDuplicates: parallel scans of one suspect pack raise one alert and never fail on the unique key (an upsert races).
    await this.prisma.alert.createMany({ data: [{ orgId, branchId, kind: "SERIAL_SUSPECT", severity: "CRITICAL", title: "Duplicate serial number scanned", body: `A pack with an already recorded serial was scanned at ${at}`, link: "/serials", refType: "SerialisedPack", refId: packId, dedupeKey: `serial-suspect:${packId}:${at}` }], skipDuplicates: true });
  }

  /** Dispense scan: checks and marks the pack DISPENSED exactly once (conditional update, safe under parallel scans). */
  async dispense(user: AuthUser, d: { scan: string; branchId?: string; refType?: "SALE" | "DISPENSING" | "DELIVERY"; refId?: string }) {
    const pack = this.read(d.scan);
    const branchId = await resolveBranchId(this.prisma, user, d.branchId);
    const row = await this.prisma.serialisedPack.findUnique({ where: { orgId_gtin_serial: { orgId: user.orgId, gtin: pack.gtin, serial: pack.serial } } });
    if (!row) throw new DomainError("SERIAL_NOT_RECEIVED", "This pack was never scanned in at receipt. Check it and receive it first, or dispense it without a serial record", 404);
    if (row.lot !== pack.lot || row.expiry.toISOString().slice(0, 10) !== pack.expiry) {
      await this.raiseSuspect(user.orgId, branchId, row.id, "dispense-mismatch");
      throw new DomainError("SERIAL_DATA_MISMATCH", "The lot or expiry printed on this pack differs from what was received for the same serial. Set the pack aside", 409, { packId: row.id });
    }
    const today = marketToday().toISOString().slice(0, 10);
    const decision = decideDispense({ state: row.state as PackState, expiry: row.expiry.toISOString().slice(0, 10), verification: row.verification, branchId: row.branchId }, { today, branchId });
    if (!decision.ok) {
      if (decision.reason === "ALREADY_DISPENSED") await this.raiseSuspect(user.orgId, branchId, row.id, "dispense");
      throw new DomainError(`SERIAL_${decision.reason}`, dispenseMessage[decision.reason], 409, { packId: row.id, state: row.state });
    }
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: user.orgId }, select: { marketCode: true } });
    const at = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const n = await tx.serialisedPack.updateMany({ where: { id: row.id, state: row.state }, data: { state: "DISPENSED", dispensedAt: at, dispensedBy: user.userId, dispenseRefType: d.refType ?? null, dispenseRefId: d.refId ?? null, stateReason: null } });
      if (n.count !== 1) throw new DomainError("SERIAL_ALREADY_DISPENSED", dispenseMessage.ALREADY_DISPENSED, 409, { packId: row.id });
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "serial.dispensed", entityType: "SerialisedPack", entityId: row.id, meta: { refType: d.refType ?? null } } });
      if (emitVerticalEvents(this.flags, { orgId: user.orgId, market: user.market })) {
        await this.outbox.enqueue({ orgId: user.orgId, type: "SerialDispensed", aggregateType: "SerialisedPack", aggregateId: row.id, dedupeKey: `serial-dispensed:${row.id}:${at.toISOString()}`, data: { packId: row.id, orgRef: user.orgId, gtin: row.gtin, serial: row.serial, lot: row.lot, expiry: row.expiry.toISOString().slice(0, 10), verification: row.verification, dispensedAt: at.toISOString() } }, tx);
      }
      return tx.serialisedPack.findUniqueOrThrow({ where: { id: row.id } });
    });
    const report = await trackTraceFor(tenant.marketCode).reportDispensed(pack);
    if (report.reported) await this.prisma.serialisedPack.update({ where: { id: row.id }, data: { reportedAt: new Date() } });
    return { pack: updated, reported: report.reported, reportNote: report.note ?? null };
  }

  async transition(user: AuthUser, id: string, action: keyof typeof SERIAL_TRANSITIONS, reason: string) {
    const t = SERIAL_TRANSITIONS[action];
    if (!t) throw new DomainError("VALIDATION_FAILED", `Unknown action ${action}`, 400);
    const row = await this.prisma.serialisedPack.findFirst({ where: { id, orgId: user.orgId } });
    if (!row) throw notFound("Serialised pack", id);
    if (user.branchId && row.branchId !== user.branchId) throw new DomainError("BRANCH_FORBIDDEN", "You can only act on your own branch", 403);
    if (!t.from.includes(row.state as PackState)) throw conflict("SERIAL_STATE_INVALID", `A pack that is ${row.state} cannot be moved with "${action}"`, { state: row.state, allowedFrom: t.from });
    return this.prisma.$transaction(async (tx) => {
      const n = await tx.serialisedPack.updateMany({ where: { id, state: row.state }, data: { state: t.to, stateReason: reason } });
      if (n.count !== 1) throw conflict("SERIAL_STATE_CHANGED", "The pack changed meanwhile; reload");
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: `serial.${action}`, entityType: "SerialisedPack", entityId: id, meta: { from: row.state, to: t.to, reason } } });
      return tx.serialisedPack.findUniqueOrThrow({ where: { id } });
    });
  }

  async list(user: AuthUser, q: { state?: string; branchId?: string; q?: string; take?: number }) {
    const where = { orgId: user.orgId, ...(user.branchId ? { branchId: user.branchId } : q.branchId ? { branchId: q.branchId } : {}), ...(q.state ? { state: q.state as PackState } : {}), ...(q.q ? { OR: [{ serial: { contains: q.q } }, { gtin: { contains: q.q } }, { lot: { contains: q.q } }] } : {}) };
    const [items, counts] = await Promise.all([
      this.prisma.serialisedPack.findMany({ where, orderBy: { updatedAt: "desc" }, take: Math.min(q.take ?? 100, 500) }),
      this.prisma.serialisedPack.groupBy({ by: ["state"], where: { orgId: user.orgId, ...(user.branchId ? { branchId: user.branchId } : {}) }, _count: true }),
    ]);
    const drugIds = [...new Set(items.map((i) => i.drugId).filter(Boolean))] as string[];
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: drugIds } }, select: { id: true, brandName: true, brandNameAr: true, strength: true } });
    const byId = new Map(drugs.map((x) => [x.id, x]));
    return { items: items.map((i) => ({ ...i, drug: i.drugId ? byId.get(i.drugId) ?? null : null })), counts: Object.fromEntries(counts.map((c) => [c.state, c._count])), adapter: trackTraceFor((await this.prisma.tenant.findUniqueOrThrow({ where: { id: user.orgId }, select: { marketCode: true } })).marketCode).id };
  }
}

const dispenseMessage: Record<string, string> = {
  ALREADY_DISPENSED: "This serial number was already dispensed. The pack in hand may be counterfeit: do not hand it out",
  QUARANTINED: "This pack is quarantined and cannot be dispensed",
  DESTROYED: "This pack was recorded as destroyed",
  RETURNED_NOT_RESTOCKED: "This pack was returned and has not been checked back into stock",
  EXPIRED: "This pack is past its expiry date",
  VERIFICATION_FAILED: "National verification failed for this pack",
  OTHER_BRANCH: "This pack is recorded at another branch; transfer it first",
};
