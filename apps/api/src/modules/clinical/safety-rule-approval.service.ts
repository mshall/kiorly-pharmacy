import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, notFound } from "../../common/errors";
import type { AuthUser } from "../../auth/auth-user";
import { roleHas } from "../../auth/permissions";
import { LocalClinicalKnowledge } from "./knowledge";
import { decideApproval } from "./safety-rule-approval";

export interface RuleContent { severity?: string; note?: string; maxDailyMg?: string | null; maxSingleMg?: string | null; pediatricMaxMgPerKg?: string | null; category?: string | null }

/**
 * E22 clinical-safety rule approval. Per-org policy, OFF by default: while off, every tenant rule fires exactly as before.
 * When on, a tenant rule only fires while it has an APPROVED version; a new version is a DRAFT until a licensed pharmacist who
 * is not its author approves it (maker-checker). Built-in and Kiorly-seeded global rules are product-governed and unaffected.
 */
@Injectable()
export class SafetyRuleApprovalService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(LocalClinicalKnowledge) private readonly kb: LocalClinicalKnowledge) {}

  async policy(orgId: string) { return { approvalRequired: (await this.prisma.safetyRulePolicy.findUnique({ where: { orgId } }))?.approvalRequired ?? false }; }
  async setPolicy(user: AuthUser, approvalRequired: boolean) {
    await this.prisma.safetyRulePolicy.upsert({ where: { orgId: user.orgId }, create: { orgId: user.orgId, approvalRequired, updatedBy: user.userId }, update: { approvalRequired, updatedBy: user.userId } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "clinical.rule_policy", entityType: "SafetyRulePolicy", entityId: user.orgId, meta: { approvalRequired } } });
    this.kb.invalidate(user.orgId);
    return { approvalRequired };
  }

  /** Called when a tenant adds a rule while the policy is on: the rule exists but stays silent until version 1 is approved. */
  async draftFirstVersion(user: AuthUser, rule: { id: string } & RuleContent) {
    const content = pick(rule);
    const v = await this.prisma.clinicalRuleVersion.create({ data: { orgId: user.orgId, ruleId: rule.id, version: 1, content: content as never, author: user.userId } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "clinical.rule_version_draft", entityType: "ClinicalRuleVersion", entityId: v.id, meta: { ruleId: rule.id, version: 1 } } });
    return v;
  }

  async propose(user: AuthUser, ruleId: string, content: RuleContent) {
    if (!(await this.policy(user.orgId)).approvalRequired) throw new DomainError("APPROVAL_NOT_ENABLED", "Rule approval is not enabled for this organisation", 409);
    const rule = await this.prisma.clinicalRule.findFirst({ where: { id: ruleId, orgId: user.orgId } });
    if (!rule) throw notFound("Rule", ruleId);
    const last = await this.prisma.clinicalRuleVersion.findFirst({ where: { ruleId }, orderBy: { version: "desc" } });
    const base = last ? (last.content as RuleContent) : pick(rule as unknown as RuleContent);
    const merged = { ...base, ...pick(content) };
    try {
      const v = await this.prisma.clinicalRuleVersion.create({ data: { orgId: user.orgId, ruleId, version: (last?.version ?? 0) + 1, content: merged as never, author: user.userId } });
      await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "clinical.rule_version_draft", entityType: "ClinicalRuleVersion", entityId: v.id, meta: { ruleId, version: v.version } } });
      return v;
    } catch (e) { if ((e as { code?: string }).code === "P2002") throw new DomainError("VERSION_CONFLICT", "Another version was just proposed; retry", 409); throw e; }
  }

  list(orgId: string, q: { state?: string; ruleId?: string }) {
    return this.prisma.clinicalRuleVersion.findMany({ where: { orgId, ...(q.state ? { state: q.state } : {}), ...(q.ruleId ? { ruleId: q.ruleId } : {}) }, orderBy: [{ createdAt: "desc" }], take: 200 });
  }

  async approve(user: AuthUser, versionId: string) {
    const v = await this.prisma.clinicalRuleVersion.findFirst({ where: { id: versionId, orgId: user.orgId } });
    if (!v) throw notFound("Rule version", versionId);
    const isClinical = roleHas(user.role, "dispense.signoff") && !!user.pharmacistLicenceNo;
    const verdict = decideApproval({ ruleId: v.ruleId, version: v.version, author: v.author, state: v.state }, { id: user.userId, isClinical });
    if (!verdict.ok) throw new DomainError(verdict.code, verdict.message, verdict.code === "RULE_NOT_DRAFT" ? 409 : 403);
    const content = v.content as RuleContent;
    const out = await this.prisma.$transaction(async (tx) => {
      const won = await tx.clinicalRuleVersion.updateMany({ where: { id: v.id, state: "DRAFT" }, data: { state: "APPROVED", approver: user.userId, approvedAt: new Date() } });
      if (won.count !== 1) throw new DomainError("RULE_NOT_DRAFT", "Only a draft version can be approved", 409);
      await tx.clinicalRuleVersion.updateMany({ where: { ruleId: v.ruleId, state: "APPROVED", version: { lt: v.version } }, data: { state: "RETIRED" } }); // newest approved version wins
      await tx.clinicalRule.update({ where: { id: v.ruleId }, data: { severity: content.severity, note: content.note, maxDailyMg: content.maxDailyMg ?? null, maxSingleMg: content.maxSingleMg ?? null, pediatricMaxMgPerKg: content.pediatricMaxMgPerKg ?? null, category: content.category ?? null } });
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "clinical.rule_version_approve", entityType: "ClinicalRuleVersion", entityId: v.id, meta: { ruleId: v.ruleId, version: v.version, author: v.author } } });
      return tx.clinicalRuleVersion.findUniqueOrThrow({ where: { id: v.id } });
    });
    this.kb.invalidate(user.orgId);
    return out;
  }

  async retire(user: AuthUser, versionId: string) {
    const v = await this.prisma.clinicalRuleVersion.findFirst({ where: { id: versionId, orgId: user.orgId } });
    if (!v) throw notFound("Rule version", versionId);
    if (v.state === "RETIRED") throw new DomainError("RULE_RETIRED", "Already retired", 409);
    const out = await this.prisma.clinicalRuleVersion.update({ where: { id: v.id }, data: { state: "RETIRED" } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "clinical.rule_version_retire", entityType: "ClinicalRuleVersion", entityId: v.id, meta: { ruleId: v.ruleId, version: v.version, wasApproved: v.state === "APPROVED" } } });
    this.kb.invalidate(user.orgId);
    return out;
  }
}

function pick(c: RuleContent): RuleContent {
  const out: RuleContent = {};
  for (const k of ["severity", "note", "maxDailyMg", "maxSingleMg", "pediatricMaxMgPerKg", "category"] as const) if (c[k] !== undefined) (out as Record<string, unknown>)[k] = c[k] == null ? null : String(c[k]);
  return out;
}
