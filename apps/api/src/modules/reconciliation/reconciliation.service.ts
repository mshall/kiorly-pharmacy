import { Inject, Injectable } from "@nestjs/common";
import { makerChecker, reconcile } from "@kiorly/engines";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import type { AuthUser } from "../../auth/auth-user";
import { resolveBranchId, branchFilter } from "../../common/branch-scope";
import { badRequest, conflict, notFound } from "../../common/errors";
import { D, money, sum } from "../../common/money";
import { matchPayments, parseStatementCsv, toMinor } from "./bank-reconcile";

type Tx = Prisma.TransactionClient;
const day = (d: Date) => d.toISOString().slice(0, 10);
const MAX_LINES = 5000;
const DAY_MS = 86_400_000;
/** Non-cash tenders that reach the bank. Cash goes through the shift cash-up; credit, loyalty, insurer share and Kiorly-prepaid never do. */
export const BANKED_METHODS = ["CARD", "INSTAPAY", "FAWRY", "WALLET"] as const;
const BANKED_SALE_STATES = ["COMPLETED", "PARTIALLY_RETURNED", "RETURNED"] as const;
const minorOf = (v: Prisma.Decimal | string) => toMinor(D(v).toFixed(2));
const isUnique = (e: unknown) => (e as { code?: string }).code === "P2002";

/**
 * E32 bank reconciliation: import a branch's bank statement, match its credits to non-cash sale payments (shared engine), decide the rest,
 * and close with a second person's approval (shared maker-checker). Every change takes the statement row lock, so a change cannot slip past an
 * approval, and a payment is matched to at most one bank line in the organisation. Records only: nothing here moves money.
 */
@Injectable()
export class ReconciliationService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Locks the statement (FOR UPDATE) inside the transaction and returns it with its close. */
  private async locked(tx: Tx, u: AuthUser, id: string, opts: { open?: boolean } = { open: true }) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "BankStatement" WHERE id = ${id} AND "orgId" = ${u.orgId} FOR UPDATE`;
    if (!rows.length) throw notFound("Bank statement", id);
    const s = await tx.bankStatement.findUniqueOrThrow({ where: { id }, include: { close: true } });
    if (u.branchId && s.branchId !== u.branchId) throw notFound("Bank statement", id);
    if (opts.open && s.close?.approvedAt) throw conflict("STATEMENT_CLOSED", "This statement is closed and approved; it can no longer change");
    return s;
  }
  private async lineOf(u: AuthUser, lineId: string) {
    const l = await this.prisma.bankStatementLine.findFirst({ where: { id: lineId, orgId: u.orgId }, select: { statementId: true } });
    if (!l) throw notFound("Bank line", lineId);
    return l.statementId;
  }
  private audit(tx: Tx, u: AuthUser, action: string, entityType: string, entityId: string, meta?: Record<string, unknown>) {
    return tx.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action, entityType, entityId, meta: (meta ?? {}) as never } });
  }

  async importCsv(u: AuthUser, csv: string, o: { filename?: string; branchId?: string } = {}) {
    const branchId = await resolveBranchId(this.prisma, u, o.branchId);
    const p = parseStatementCsv(csv);
    if (p.errors.length) throw badRequest("STATEMENT_INVALID", "Some rows could not be read", { errors: p.errors.slice(0, 20) });
    if (!p.lines.length) throw badRequest("STATEMENT_EMPTY", "The statement has no lines");
    if (p.lines.length > MAX_LINES) throw badRequest("STATEMENT_TOO_LARGE", `At most ${MAX_LINES} lines per statement`);
    const dup = await this.prisma.bankStatement.findUnique({ where: { orgId_contentHash: { orgId: u.orgId, contentHash: p.hash } } });
    if (dup) return { id: dup.id, replayed: true, lines: dup.lineCount };
    const dates = p.lines.map((l) => l.date).sort();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const s = await tx.bankStatement.create({ data: { orgId: u.orgId, branchId, uploadedBy: u.userId, filename: o.filename ?? null, contentHash: p.hash, fromDate: new Date(`${dates[0]}T00:00:00Z`), toDate: new Date(`${dates.at(-1)}T00:00:00Z`), lineCount: p.lines.length } });
        await tx.bankStatementLine.createMany({ data: p.lines.map((l) => ({ orgId: u.orgId, statementId: s.id, lineNo: l.lineNo, date: new Date(`${l.date}T00:00:00Z`), amount: l.amount, reference: l.reference, description: l.description })) });
        await this.audit(tx, u, "reconciliation.import", "BankStatement", s.id, { lines: p.lines.length, branchId });
        return { id: s.id, replayed: false, lines: p.lines.length };
      });
    } catch (e) {
      if (!isUnique(e)) throw e;
      const s = await this.prisma.bankStatement.findUniqueOrThrow({ where: { orgId_contentHash: { orgId: u.orgId, contentHash: p.hash } } });
      return { id: s.id, replayed: true, lines: s.lineCount };
    }
  }

  async list(u: AuthUser, branchId?: string) {
    const rows = await this.prisma.bankStatement.findMany({ where: { orgId: u.orgId, ...branchFilter(u, branchId) }, orderBy: { createdAt: "desc" }, take: 50, include: { close: true } });
    return rows.map((s) => ({ id: s.id, branchId: s.branchId, filename: s.filename, from: day(s.fromDate), to: day(s.toDate), lines: s.lineCount, createdAt: s.createdAt, state: s.close?.approvedAt ? "CLOSED" : s.close ? "PREPARED" : "OPEN" }));
  }

  async get(u: AuthUser, id: string) {
    const s = await this.prisma.bankStatement.findFirst({ where: { id, orgId: u.orgId, ...(u.branchId ? { branchId: u.branchId } : {}) }, include: { close: true } });
    if (!s) throw notFound("Bank statement", id);
    const lines = await this.prisma.bankStatementLine.findMany({ where: { statementId: id }, orderBy: { lineNo: "asc" } });
    const count = (st: string) => lines.filter((l) => l.state === st).length;
    return {
      id: s.id, branchId: s.branchId, filename: s.filename, from: day(s.fromDate), to: day(s.toDate),
      summary: { total: lines.length, matched: count("MATCHED"), ignored: count("IGNORED"), unmatched: count("UNMATCHED"), credits: money(sum(lines.filter((l) => D(l.amount).gt(0)).map((l) => l.amount))) },
      state: s.close?.approvedAt ? "CLOSED" : s.close ? "PREPARED" : "OPEN",
      close: s.close ? { preparedBy: s.close.preparedBy, preparedAt: s.close.preparedAt, approvedBy: s.close.approvedBy, approvedAt: s.close.approvedAt, matched: s.close.matchedCount, ignored: s.close.ignoredCount, matchedTotal: money(s.close.matchedTotal) } : null,
      lines: lines.map((l) => ({ id: l.id, lineNo: l.lineNo, date: day(l.date), amount: money(l.amount), reference: l.reference, description: l.description, state: l.state, salePaymentId: l.salePaymentId, matchKind: l.matchKind, ignoreReason: l.ignoreReason })),
    };
  }

  /** Banked payments of the statement's branch around its dates that no bank line has taken yet. */
  private async candidates(tx: Tx | PrismaService, u: AuthUser, s: { branchId: string; fromDate: Date; toDate: Date }, padDays = 5) {
    const pays = await tx.salePayment.findMany({
      where: { method: { in: [...BANKED_METHODS] }, status: "CAPTURED", paidAt: { gte: new Date(s.fromDate.getTime() - padDays * DAY_MS), lt: new Date(s.toDate.getTime() + (padDays + 1) * DAY_MS) }, sale: { orgId: u.orgId, branchId: s.branchId, status: { in: [...BANKED_SALE_STATES] } } },
      select: { id: true, amount: true, reference: true, paidAt: true, method: true, sale: { select: { receiptNo: true } } },
      orderBy: { paidAt: "asc" },
    });
    const taken = new Set((await tx.bankStatementLine.findMany({ where: { orgId: u.orgId, salePaymentId: { in: pays.map((p) => p.id) } }, select: { salePaymentId: true } })).map((t) => t.salePaymentId));
    return pays.filter((p) => !taken.has(p.id));
  }

  /** Payments a person may match a line to by hand (same branch, not yet matched). */
  async openPayments(u: AuthUser, id: string) {
    const s = await this.prisma.bankStatement.findFirst({ where: { id, orgId: u.orgId, ...(u.branchId ? { branchId: u.branchId } : {}) } });
    if (!s) throw notFound("Bank statement", id);
    return (await this.candidates(this.prisma, u, s, 10)).map((p) => ({ id: p.id, method: p.method, amount: money(p.amount), reference: p.reference, paidAt: p.paidAt, receiptNo: p.sale.receiptNo }));
  }

  async autoMatch(u: AuthUser, id: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const s = await this.locked(tx, u, id);
        const lines = await tx.bankStatementLine.findMany({ where: { statementId: id, state: "UNMATCHED", amount: { gt: 0 } } });
        const pays = await this.candidates(tx, u, s);
        const r = matchPayments(pays.map((p) => ({ id: p.id, amountMinor: minorOf(p.amount), reference: p.reference ?? "", date: day(p.paidAt) })), lines.map((l) => ({ id: l.id, amountMinor: minorOf(l.amount), reference: l.reference, date: day(l.date) })));
        for (const m of r.matches) await tx.bankStatementLine.update({ where: { id: m.lineId }, data: { state: "MATCHED", salePaymentId: m.paymentId, matchKind: m.kind, decidedBy: u.userId, decidedAt: new Date() } });
        if (r.matches.length && s.close) await tx.reconciliationClose.delete({ where: { statementId: id } });
        await this.audit(tx, u, "reconciliation.auto_match", "BankStatement", id, { matched: r.matches.length, remaining: r.unmatchedLines.length });
        return { matched: r.matches.length, stillUnmatchedLines: r.unmatchedLines.length, unmatchedPayments: r.unmatchedPayments.length };
      });
    } catch (e) {
      if (isUnique(e)) throw conflict("PAYMENT_ALREADY_MATCHED", "Another statement matched one of these payments at the same moment; run matching again");
      throw e;
    }
  }

  async manualMatch(u: AuthUser, lineId: string, salePaymentId: string) {
    const statementId = await this.lineOf(u, lineId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const s = await this.locked(tx, u, statementId);
        const line = await tx.bankStatementLine.findUniqueOrThrow({ where: { id: lineId } });
        if (line.state !== "UNMATCHED") throw conflict("LINE_NOT_OPEN", `This line is ${line.state}`);
        const pay = await tx.salePayment.findFirst({ where: { id: salePaymentId, sale: { orgId: u.orgId } }, include: { sale: { select: { branchId: true, status: true } } } });
        if (!pay || pay.sale.branchId !== s.branchId || pay.status !== "CAPTURED" || !(BANKED_METHODS as readonly string[]).includes(pay.method) || !(BANKED_SALE_STATES as readonly string[]).includes(pay.sale.status)) throw badRequest("PAYMENT_NOT_USABLE", "Choose a captured card, InstaPay, Fawry or wallet payment of this branch");
        if (minorOf(pay.amount) !== minorOf(line.amount)) throw badRequest("AMOUNT_DIFFERS", "The payment and the bank line must have the same amount");
        await tx.bankStatementLine.update({ where: { id: lineId }, data: { state: "MATCHED", salePaymentId, matchKind: "MANUAL", decidedBy: u.userId, decidedAt: new Date() } });
        if (s.close) await tx.reconciliationClose.delete({ where: { statementId } });
        await this.audit(tx, u, "reconciliation.match", "BankStatementLine", lineId, { salePaymentId });
        return { ok: true };
      });
    } catch (e) {
      if (isUnique(e)) throw conflict("PAYMENT_ALREADY_MATCHED", "This payment is already matched to another bank line");
      throw e;
    }
  }

  /** Reopens a decided line. Changing a line voids a prepared (not yet approved) close; an approved statement is frozen. */
  async unmatch(u: AuthUser, lineId: string) {
    const statementId = await this.lineOf(u, lineId);
    return this.prisma.$transaction(async (tx) => {
      const s = await this.locked(tx, u, statementId);
      await tx.bankStatementLine.update({ where: { id: lineId }, data: { state: "UNMATCHED", salePaymentId: null, matchKind: null, ignoreReason: null, decidedBy: null, decidedAt: null } });
      if (s.close) await tx.reconciliationClose.delete({ where: { statementId } });
      await this.audit(tx, u, "reconciliation.unmatch", "BankStatementLine", lineId);
      return { ok: true };
    });
  }

  async ignore(u: AuthUser, lineId: string, reason: string) {
    const statementId = await this.lineOf(u, lineId);
    return this.prisma.$transaction(async (tx) => {
      const s = await this.locked(tx, u, statementId);
      const line = await tx.bankStatementLine.findUniqueOrThrow({ where: { id: lineId } });
      if (line.state !== "UNMATCHED") throw conflict("LINE_NOT_OPEN", `This line is ${line.state}`);
      await tx.bankStatementLine.update({ where: { id: lineId }, data: { state: "IGNORED", ignoreReason: reason.trim(), decidedBy: u.userId, decidedAt: new Date() } });
      if (s.close) await tx.reconciliationClose.delete({ where: { statementId } });
      await this.audit(tx, u, "reconciliation.ignore", "BankStatementLine", lineId, { reason: reason.trim() });
      return { ok: true };
    });
  }

  /** Money invariant at prepare and approve: no unmatched line, and each matched line equals its payment, so the matched totals agree. */
  private async totals(tx: Tx, statementId: string) {
    const lines = await tx.bankStatementLine.findMany({ where: { statementId } });
    const open = lines.filter((l) => l.state === "UNMATCHED").length;
    const matched = lines.filter((l) => l.state === "MATCHED");
    const pays = await tx.salePayment.findMany({ where: { id: { in: matched.map((l) => l.salePaymentId!).filter(Boolean) } }, select: { id: true, amount: true } });
    const payMinor = new Map(pays.map((p) => [p.id, minorOf(p.amount)]));
    const broken = matched.filter((l) => !l.salePaymentId || payMinor.get(l.salePaymentId) !== minorOf(l.amount)).map((l) => l.lineNo);
    return { open, matchedCount: matched.length, ignoredCount: lines.filter((l) => l.state === "IGNORED").length, matchedTotal: sum(matched.map((l) => l.amount)), broken };
  }

  /** Maker: every line is matched or ignored with a reason. */
  async prepareClose(u: AuthUser, id: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.locked(tx, u, id);
      const t = await this.totals(tx, id);
      if (t.open) throw conflict("UNRESOLVED_LINES", `${t.open} line(s) are still unmatched`, { open: t.open });
      if (t.broken.length) throw conflict("MATCH_AMOUNTS_DIFFER", "Some matched lines no longer equal their payment; reopen them", { lines: t.broken });
      const data = { preparedBy: u.userId, preparedAt: new Date(), matchedCount: t.matchedCount, ignoredCount: t.ignoredCount, matchedTotal: t.matchedTotal };
      await tx.reconciliationClose.upsert({ where: { statementId: id }, create: { orgId: u.orgId, statementId: id, ...data }, update: data });
      await this.audit(tx, u, "reconciliation.prepare_close", "BankStatement", id, { matched: t.matchedCount, ignored: t.ignoredCount, matchedTotal: money(t.matchedTotal) });
      return { statementId: id, preparedBy: u.userId, matched: t.matchedCount, ignored: t.ignoredCount, matchedTotal: money(t.matchedTotal) };
    });
  }

  /** Checker: someone other than the maker (engines makerChecker), and only with no open exception (engines reconcile.release). */
  async approveClose(u: AuthUser, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const s = await this.locked(tx, u, id, { open: false });
      if (!s.close) throw conflict("NOT_PREPARED", "Nobody has prepared this close yet");
      if (s.close.approvedAt) return { statementId: id, approvedBy: s.close.approvedBy, replayed: true };
      const v = makerChecker.decideMakerChecker({ state: "PREPARED", makerId: s.close.preparedBy }, { id: u.userId, qualified: true }, "PREPARED");
      if (!v.ok) throw conflict(v.code === "MAKER_CANNOT_CHECK" ? "MAKER_CANNOT_APPROVE" : v.code, "The person who prepared the close cannot approve it");
      const t = await this.totals(tx, id);
      if (t.broken.length) throw conflict("MATCH_AMOUNTS_DIFFER", "Some matched lines no longer equal their payment; reopen them", { lines: t.broken });
      if (!D(t.matchedTotal).eq(s.close.matchedTotal) || t.matchedCount !== s.close.matchedCount) throw conflict("CLOSE_STALE", "The statement changed after the close was prepared; prepare it again");
      try {
        reconcile.release(reconcile.approve({ id, amountMinor: minorOf(t.matchedTotal), preparedBy: s.close.preparedBy, state: "PREPARED" }, u.userId), t.open);
      } catch {
        throw conflict("UNRESOLVED_LINES", `${t.open} line(s) are still unmatched`, { open: t.open });
      }
      await tx.reconciliationClose.update({ where: { statementId: id }, data: { approvedBy: u.userId, approvedAt: new Date() } });
      await this.audit(tx, u, "reconciliation.approve_close", "BankStatement", id, { matchedTotal: money(t.matchedTotal) });
      return { statementId: id, approvedBy: u.userId, replayed: false };
    });
  }
}
