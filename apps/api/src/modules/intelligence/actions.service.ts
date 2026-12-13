import { randomUUID } from "node:crypto";
import { accountingCutover } from "../accounting/accounting.contract";
import { checkCutover, type FiThresholds, parseThresholds } from "./fi-settings";
import { Inject, Injectable } from "@nestjs/common";
import { fiActionCenter, fiCommandCenter, fiDetectors, type fiMetrics } from "@kiorly/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { PermissionsService } from "../../auth/permissions.service";
import type { Permission } from "../../auth/permissions";
import type { AuthUser } from "../../auth/auth-user";
import { DomainError } from "../../common/errors";
import { D, money } from "../../common/money";
import { addDays, marketDay, marketToday } from "../../common/dates";
import { orgMoney } from "../../common/org-money";
import { PoMatchService } from "../purchasing/po-match.service";
import { MetricsService } from "./metrics.service";
import { FiStoreService } from "./fi-store";
import { minorOf, PharmacyFiAdapter } from "./fi.adapter";
import { alreadyCounted } from "./fi.planning";

/**
 * Business Action Center on the shared @kiorly/engines state machine and store (investigate, recommend, approve, assign, execute, measure, verify).
 * Nothing here changes stock or money: the work is done in the owning screen. Findings are the shared leakage rules plus pharmacy situations.
 */
export const PHARMACY_RULES = {
  EXPIRED_ON_SHELF: { severity: "P1", owner: "pharmacist", category: "inventory", link: "/inventory", title: { en: "Expired stock still on the shelf", ar: "مخزون منتهي ما زال على الرف" }, causes: [["Expiry sweep not run", "لم تتم مراجعة الصلاحية"]], actions: [["Quarantine and write off the lot", "اعزل التشغيلة واشطبها"]] },
  EXPIRY_RISK: { severity: "P2", owner: "inventory", category: "inventory", link: "/inventory", title: { en: "Stock likely to expire before it sells", ar: "مخزون قد ينتهي قبل بيعه" }, causes: [["Bought above demand", "شراء أعلى من الطلب"]], actions: [["Return, transfer or promote the lot", "أعد التشغيلة أو حوّلها أو روّج لها"]] },
  REORDER: { severity: "P2", owner: "procurement", category: "operational", link: "/purchasing", title: { en: "At or below the reorder level", ar: "عند حد الطلب أو أقل" }, causes: [["Demand above plan", "طلب أعلى من المتوقع"]], actions: [["Raise a purchase order", "أنشئ أمر شراء"]] },
  DEAD_STOCK: { severity: "P2", owner: "inventory", category: "inventory", link: "/inventory", title: { en: "No sale in 90 days", ar: "لم يُبع خلال 90 يوماً" }, causes: [["Demand changed", "تغير الطلب"]], actions: [["Return to supplier or transfer", "أعده للمورد أو حوّله"]] },
  CASH_VARIANCE: { severity: "P1", owner: "manager", category: "financial", link: "/pos", title: { en: "Cash count differs from expected", ar: "جرد النقدية يختلف عن المتوقع" }, causes: [["Counting or change error", "خطأ في العد أو الباقي"]], actions: [["Review the shift with the cashier", "راجع الوردية مع الكاشير"]] },
  MATCH_UNRESOLVED: { severity: "P1", owner: "procurement", category: "financial", link: "/purchasing", title: { en: "Order, receipt and invoice do not match", ar: "الطلب والاستلام والفاتورة غير متطابقة" }, causes: [["Price or quantity differs", "اختلاف السعر أو الكمية"]], actions: [["Resolve with the supplier", "سوِّ الفرق مع المورد"]] },
  CLAIM_AGEING: { severity: "P2", owner: "claims", category: "financial", link: "/insurance", title: { en: "Approved claim unpaid for over 30 days", ar: "مطالبة معتمدة لم تُسدد منذ أكثر من 30 يوماً" }, causes: [["Payer delay", "تأخر جهة التأمين"]], actions: [["Follow up with the payer", "تابع مع جهة التأمين"]] },
} as const;
export type PharmacyRule = keyof typeof PHARMACY_RULES;
export const ruleTitle = (ruleId: string) => (PHARMACY_RULES as Record<string, { title: { en: string; ar: string } }>)[ruleId]?.title ?? fiDetectors.RULES[ruleId as fiDetectors.RuleId]?.title ?? { en: ruleId, ar: ruleId };
const linkOf = (ruleId: string) => (PHARMACY_RULES as Record<string, { link: string }>)[ruleId]?.link ?? (ruleId === "SUPPLIER_PRICE_RISE" ? "/purchasing" : "/inventory");

/** A pharmacy rule's dedupe key is [rule, branch, record]; a shared rule's is not, and yields nothing here. */
const parseKey = (key: string): Array<string | undefined> => { try { const v = JSON.parse(key) as unknown; return Array.isArray(v) ? (v as string[]) : []; } catch { return []; } };

/** Pharmacy permissions behind each shared Financial Intelligence permission. */
const FI_PERMS: Record<fiActionCenter.Permission, Permission> = {
  "fi.view": "finance.read", "fi.action.investigate": "finance.read", "fi.action.execute": "inventory.adjust",
  "fi.action.approve": "po.approve", "fi.action.assign": "po.approve", "fi.action.verify": "po.approve",
};
const ERROR_STATUS: Partial<Record<fiActionCenter.ActionErrorCode, number>> = { NOT_FOUND: 404, FORBIDDEN: 403, WRONG_ORGANISATION: 404, WRONG_BRANCH: 403, MAKER_CANNOT_CHECK: 403, NOT_ASSIGNEE: 403, EXECUTOR_CANNOT_VERIFY: 403, VERSION_CONFLICT: 409, ILLEGAL_TRANSITION: 409 };

interface Detected { kind: PharmacyRule; refType: string; refId: string; facts: Record<string, string | number>; amount?: string; amountKind?: "ACTUAL" | "ESTIMATE" }

@Injectable()
export class ActionsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService, @Inject(PermissionsService) private readonly perms: PermissionsService, @Inject(MetricsService) private readonly metrics: MetricsService,
    @Inject(PoMatchService) private readonly match: PoMatchService, @Inject(FiStoreService) private readonly fi: FiStoreService, @Inject(PharmacyFiAdapter) private readonly adapter: PharmacyFiAdapter,
  ) {}

  /** The viewer and actor come from the signed-in session only. Branch-bound staff are confined to their branch. */
  async actor(u: AuthUser): Promise<fiActionCenter.Actor> {
    const can = await this.perms.forRole(u.orgId, u.role);
    const permissions = (Object.keys(FI_PERMS) as fiActionCenter.Permission[]).filter((p) => can.has(FI_PERMS[p]));
    return { id: u.userId, orgRef: u.orgId, permissions, ...(u.branchId ? { branchRefs: [u.branchId] } : {}) };
  }

  private async pharmacySituations(orgId: string, branchId: string): Promise<Detected[]> {
    const today = marketToday();
    const out: Detected[] = [];
    const expired = await this.prisma.stockLot.findMany({ where: { orgId, branchId, status: { in: ["AVAILABLE", "RESERVED"] }, qtyOnHand: { gt: 0 }, expiryDate: { lt: today } }, include: { drug: { select: { brandName: true } } } });
    for (const l of expired) out.push({ kind: "EXPIRED_ON_SHELF", refType: "StockLot", refId: l.id, facts: { name: l.drug.brandName, lot: l.lotNumber, units: l.qtyOnHand, expiry: l.expiryDate.toISOString().slice(0, 10) }, amount: money(l.unitCost.mul(l.qtyOnHand)), amountKind: "ACTUAL" });

    for (const r of await this.metrics.expiryRiskRows({ orgId, branchId, from: "", to: "" })) {
      out.push({ kind: "EXPIRY_RISK", refType: "StockLot", refId: r.lotId, facts: { name: r.label, units: r.atRiskQty, expiry: r.expiryDate.toISOString().slice(0, 10) }, amount: r.amount, amountKind: "ESTIMATE" });
    }

    const low = await this.prisma.$queryRaw<Array<{ id: string; name: string; min: number; max: number; sellable: bigint }>>`
      SELECT * FROM (SELECT p.id, d."brandName" AS name, p."minQty" AS min, p."maxQty" AS max,
        COALESCE((SELECT SUM(l."qtyOnHand" - l."qtyReserved") FROM "StockLot" l WHERE l."branchId" = p."branchId" AND l."drugId" = p."drugId" AND l.status IN ('AVAILABLE','RESERVED') AND l."expiryDate" >= ${today}),0) AS sellable
        FROM "ReorderPolicy" p JOIN "Drug" d ON d.id = p."drugId" WHERE p."orgId" = ${orgId} AND p."branchId" = ${branchId}) q WHERE q.sellable <= q.min`;
    for (const r of low) out.push({ kind: "REORDER", refType: "ReorderPolicy", refId: r.id, facts: { name: r.name, sellable: Number(r.sellable), min: r.min, suggested: Math.max(r.max - Number(r.sellable), 0) } });

    const dead = await this.metrics.deadStockRows({ orgId, branchId, from: today.toISOString().slice(0, 10), to: today.toISOString().slice(0, 10) });
    for (const r of dead) out.push({ kind: "DEAD_STOCK", refType: "StockLot", refId: r.ref, facts: { name: r.label }, amount: r.amount, amountKind: "ACTUAL" });

    const shifts = await this.prisma.shift.findMany({ where: { orgId, branchId, status: "CLOSED", varianceAlerted: true, closedAt: { gte: addDays(today, -30) } } });
    for (const s of shifts) out.push({ kind: "CASH_VARIANCE", refType: "Shift", refId: s.id, facts: { closedAt: s.closedAt!.toISOString().slice(0, 10) }, amount: money(s.variance), amountKind: "ACTUAL" });

    const pos = await this.prisma.purchaseOrder.findMany({ where: { orgId, branchId, matchAcceptedAt: null, status: { in: ["PARTIALLY_RECEIVED", "RECEIVED"] } }, select: { id: true }, orderBy: { createdAt: "desc" } });
    for (const p of pos) {
      const r = await this.match.report(orgId, p.id);
      // a part delivery is expected to be short; only a real price or invoice difference is raised for it
      const problems = r.problems.filter((x) => r.status === "RECEIVED" || x.kind !== "NOT_FULLY_RECEIVED");
      if (r.receipts && problems.length) out.push({ kind: "MATCH_UNRESOLVED", refType: "PurchaseOrder", refId: p.id, facts: { poNumber: r.poNumber ?? p.id, problems: problems.map((x) => x.kind).join(",") }, amount: r.invoicedValue ? money(D(r.invoicedValue).minus(r.receivedValue)) : undefined, amountKind: r.invoicedValue ? "ACTUAL" : undefined });
    }

    const claims = await this.prisma.insurerClaim.findMany({ where: { orgId, branchId, status: { in: ["APPROVED", "PARTIALLY_APPROVED"] }, createdAt: { lt: addDays(today, -30) } } });
    for (const c of claims) {
      const open = D(c.approvedAmount ?? 0).minus(c.paidAmount);
      if (open.gt(0)) out.push({ kind: "CLAIM_AGEING", refType: "InsurerClaim", refId: c.id, facts: { since: c.createdAt.toISOString().slice(0, 10) }, amount: money(open), amountKind: "ACTUAL" });
    }
    return out;
  }

  async thresholds(orgId: string): Promise<FiThresholds> {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId }, select: { settings: true } });
    return (t.settings as { fiThresholds?: FiThresholds } | null)?.fiThresholds ?? {};
  }

  async settings(u: AuthUser) {
    return { thresholds: await this.thresholds(u.orgId), cutover: await accountingCutover(this.prisma, u.orgId) };
  }

  /** Both are reversible; every change is audited. */
  async saveSettings(u: AuthUser, body: { thresholds?: unknown; cutover?: unknown }) {
    try {
      if (body.thresholds !== undefined) {
        const next = parseThresholds(body.thresholds);
        const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: u.orgId }, select: { settings: true } });
        await this.prisma.tenant.update({ where: { id: u.orgId }, data: { settings: { ...(t.settings as object | null), fiThresholds: next } as object } });
      }
      if (body.cutover !== undefined) {
        const next = checkCutover(await accountingCutover(this.prisma, u.orgId), body.cutover, marketToday().toISOString().slice(0, 10));
        if (next) await this.prisma.$executeRaw`insert into accounting_cutover(org_id, starts_on, set_by) values (${u.orgId}, ${next}::date, ${u.userId}) on conflict (org_id) do update set starts_on = excluded.starts_on, set_by = excluded.set_by, set_at = now()`;
        else await this.prisma.$executeRaw`delete from accounting_cutover where org_id = ${u.orgId}`;
      }
    } catch (e) {
      if (e instanceof RangeError) throw new DomainError("SETTING_INVALID", e.message, 422);
      throw e;
    }
    const saved = await this.settings(u);
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "finance.settings", entityType: "Tenant", entityId: u.orgId, meta: saved as object } });
    return saved;
  }

  async findings(orgId: string, branchId: string): Promise<{ findings: fiDetectors.Finding[]; notChecked: fiDetectors.RuleId[] }> {
    const { currency, timeZone } = await orgMoney(this.prisma, orgId);
    const asOf = marketDay(new Date(), timeZone);
    const shared = fiDetectors.runDetectors({ orgRef: orgId, currency, asOf }, await this.adapter.detectorInput({ orgRef: orgId, branchRef: branchId, currency, from: asOf, to: asOf }), await this.thresholds(orgId));
    const own = (await this.pharmacySituations(orgId, branchId)).map((d): fiDetectors.Finding => {
      const r = PHARMACY_RULES[d.kind];
      const facts = [Object.entries(d.facts).map(([k, v]) => `${k}: ${v}`).join(", ")];
      return {
        // product rules extend the shared RuleId set; the shared store and state machine treat the id as an opaque string
        ruleId: d.kind as unknown as fiDetectors.RuleId, ruleVersion: 1, dedupeKey: JSON.stringify([d.kind, branchId, d.refId]), category: r.category, severity: r.severity, ownerRole: r.owner, title: r.title, branchRef: branchId,
        facts, possibleCauses: r.causes.map((c) => c[0]), recommendedActions: r.actions.map((c) => c[0]),
        ar: { facts, possibleCauses: r.causes.map((c) => c[1]), recommendedActions: r.actions.map((c) => c[1]) },
        evidence: [{ sourceType: d.refType, sourceId: d.refId }],
        impact: d.amount && Number(d.amount) !== 0 ? { amountMinor: Math.abs(minorOf(d.amount, currency)), currency, kind: d.amountKind === "ESTIMATE" ? "ESTIMATED" : "MEASURED_EXPOSURE" } : null,
      };
    });
    return { findings: [...shared.findings, ...own], notChecked: shared.notChecked };
  }

  /** Detects, records each finding once (the shared store is idempotent per finding) and escalates overdue work. */
  async refresh(u: AuthUser, branchId: string) {
    const { findings, notChecked } = await this.findings(u.orgId, branchId);
    const now = new Date().toISOString();
    let created = 0, reopened = 0;
    for (const f of findings) {
      const r = await this.fi.store.detect(u.orgId, f, { id: randomUUID(), now });
      if (r.created) created++;
      if (r.reopened) reopened++;
    }
    const escalated = await this.fi.store.escalateOverdue(u.orgId, now);
    return { detected: findings.length, created, reopened, escalated, notChecked, refreshedAt: now };
  }

  async forScope(scope: fiMetrics.FiScope) {
    return (await this.fi.store.list(scope.orgRef)).filter((a) => scope.branchRef === undefined || a.branchRef === scope.branchRef);
  }

  async list(u: AuthUser, branchId: string) {
    const [all, actor, currency] = await Promise.all([this.forScope({ orgRef: u.orgId, branchRef: branchId, currency: "", from: "", to: "" }), this.actor(u), this.metrics.currencyOf(u.orgId)]);
    const items = all.sort((a, b) => (b.estimatedImpactMinor ?? 0) - (a.estimatedImpactMinor ?? 0) || a.createdAt.localeCompare(b.createdAt)).map((a) => ({ ...a, title: ruleTitle(a.ruleId), link: linkOf(a.ruleId) }));
    return { currency, userId: u.userId, permissions: actor.permissions, value: fiActionCenter.valueSummary(all, currency), items };
  }

  private fail(e: unknown): never {
    if (e instanceof fiActionCenter.ActionError) throw new DomainError(`ACTION_${e.code}`, e.message, ERROR_STATUS[e.code] ?? 422);
    throw e;
  }

  async events(u: AuthUser, id: string) {
    const item = await this.fi.store.get(u.orgId, id);
    if (!item || (u.branchId && item.branchRef !== u.branchId)) this.fail(new fiActionCenter.ActionError("NOT_FOUND"));
    return this.fi.store.events(u.orgId, id);
  }

  /** Evidence and measurement sources must be records of this pharmacy: a typed identifier alone proves nothing. */
  private async assertSources(orgId: string, refs: readonly { sourceType: string; sourceId: string }[]) {
    const db = this.prisma;
    const find: Record<string, (id: string) => Promise<number>> = {
      Sale: (id) => db.sale.count({ where: { id, orgId } }),
      SalePayment: (id) => db.salePayment.count({ where: { id, sale: { orgId } } }),
      SaleReturn: (id) => db.saleReturn.count({ where: { id, sale: { orgId } } }),
      Expense: (id) => db.expense.count({ where: { id, orgId } }),
      StockLot: (id) => db.stockLot.count({ where: { id, orgId } }),
      StockMovement: (id) => db.stockMovement.count({ where: { id, orgId } }),
      GoodsReceiptLine: (id) => db.goodsReceiptLine.count({ where: { id, receipt: { orgId } } }),
      InsurerClaim: (id) => db.insurerClaim.count({ where: { id, orgId } }),
      CustomerAccount: (id) => db.customerAccount.count({ where: { id, orgId } }),
      Supplier: (id) => db.supplier.count({ where: { id, orgId } }),
      // what the work was done with: a draft or sent purchase order, a transfer between branches
      PurchaseOrder: (id) => db.purchaseOrder.count({ where: { id, orgId } }),
      StockTransfer: (id) => db.stockTransfer.count({ where: { id, orgId } }),
    };
    for (const r of refs) {
      const count = Object.prototype.hasOwnProperty.call(find, r.sourceType) ? await find[r.sourceType]!(r.sourceId) : 0;
      if (!count) throw new DomainError("EVIDENCE_NOT_FOUND", "A source must be a record of this pharmacy", 422, { sourceType: r.sourceType });
    }
  }

  /**
   * The result of an action worked out from the records (V4.3 38), ready to send as its measurement: what is still exposed now against what
   * was exposed when it was found. Null where the records cannot say. Written-off stock still counts as exposed: it was not saved.
   */
  async computedOutcome(u: AuthUser, id: string) {
    const item = await this.fi.store.get(u.orgId, id);
    if (!item || (u.branchId && item.branchRef !== u.branchId)) this.fail(new fiActionCenter.ActionError("NOT_FOUND"));
    const [ruleId, , refId] = parseKey(item.dedupeKey);
    const baselineMinor = item.estimatedImpactMinor, currency = item.currency;
    if (!refId || baselineMinor == null || !currency) return { measurement: null, reason: "NOT_COMPUTABLE" as const };
    const result = (method: string, openMinor: number, source: { sourceType: string; sourceId: string }) => ({ measurement: { method, direction: "DECREASE" as const, baselineMinor, observedMinor: openMinor, currency, sources: [source] } });
    if (ruleId === "CLAIM_AGEING") {
      const claim = await this.prisma.insurerClaim.findFirst({ where: { id: refId, orgId: u.orgId } });
      // a rejected or cancelled claim is no longer open, but nothing was collected
      if (!claim || !["APPROVED", "PARTIALLY_APPROVED", "PAID"].includes(claim.status)) return { measurement: null, reason: "CLAIM_NOT_COLLECTABLE" as const };
      const open = D(claim.approvedAmount ?? 0).minus(claim.paidAmount);
      return result("approved amount still unpaid on the claim", minorOf(money(open.lt(0) ? D(0) : open), currency), { sourceType: "InsurerClaim", sourceId: claim.id });
    }
    if (ruleId === "EXPIRY_RISK" || ruleId === "EXPIRED_ON_SHELF" || ruleId === "DEAD_STOCK") {
      const lot = await this.prisma.stockLot.findFirst({ where: { id: refId, orgId: u.orgId } });
      if (!lot) return { measurement: null, reason: "NOT_COMPUTABLE" as const };
      const gone = await this.prisma.stockMovement.findMany({ where: { orgId: u.orgId, lotId: lot.id, occurredAt: { gte: new Date(item.createdAt) }, type: { in: ["EXPIRY_WRITE_OFF", "RECALL_WRITE_OFF", "ADJUSTMENT", "COUNT_VARIANCE"] }, qtyDelta: { lt: 0 } }, select: { qtyDelta: true } });
      const lost = gone.reduce((a, m) => a - m.qtyDelta, 0);
      const exposed = minorOf(money(lot.unitCost.mul(lot.qtyOnHand + lost)), currency);
      return result("cost of the lot still on hand or written off since it was found", Math.min(exposed, baselineMinor), { sourceType: "StockLot", sourceId: lot.id });
    }
    return { measurement: null, reason: "NOT_COMPUTABLE" as const };
  }

  async command(u: AuthUser, id: string, cmd: fiActionCenter.Command, expectedVersion: number) {
    const actor = await this.actor(u);
    try {
      if (cmd.type === "complete") await this.assertSources(u.orgId, cmd.evidence);
      if (cmd.type === "measure") await this.assertSources(u.orgId, cmd.measurement.sources);
      // work is only assigned to active staff of this organisation who may carry it out in the item's branch
      if (cmd.type === "assign") {
        const [item, staff] = await Promise.all([this.fi.store.get(u.orgId, id), this.prisma.staffUser.findFirst({ where: { id: cmd.assigneeId, orgId: u.orgId, active: true }, select: { role: true, branchId: true } })]);
        if (!item) throw new fiActionCenter.ActionError("NOT_FOUND");
        if (!staff || (staff.branchId && staff.branchId !== item.branchRef) || !(await this.perms.has(u.orgId, staff.role, FI_PERMS["fi.action.execute"]))) throw new DomainError("ACTION_ASSIGNEE_INVALID", "Choose active staff of this branch who can carry the work out", 422);
      }
      const run = () => this.fi.store.run(u.orgId, id, cmd, actor, new Date().toISOString(), expectedVersion);
      // one recorded result counts once: verifications of an organisation are serialised (the second is told to retry, never queued), then the sources are checked
      const result = cmd.type !== "verify" ? await run() : await this.prisma.$transaction(async (tx) => {
        const [lock] = await tx.$queryRaw<Array<{ ok: boolean }>>`select pg_try_advisory_xact_lock(hashtext(${`fi-verify:${u.orgId}`})) as ok`;
        if (!lock?.ok) throw new DomainError("ACTION_VERIFY_BUSY", "Another verification is in progress; try again", 409);
        const all = await this.fi.store.list(u.orgId), item = all.find((a) => a.id === id);
        if (item && alreadyCounted(item, all)) throw new DomainError("ACTION_DOUBLE_COUNT", "These source records already count toward another verified action", 409);
        return run();
      }, { timeout: 20_000 });
      await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: `action.${cmd.type}`, entityType: "FiAction", entityId: id, meta: { ruleId: result.ruleId, status: result.status } } });
      return result;
    } catch (e) {
      this.fail(e);
    }
  }
}
