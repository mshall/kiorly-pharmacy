import { Inject, Injectable } from "@nestjs/common";
import { configResolver as cr } from "@kiorex/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, badRequest, notFound } from "../../common/errors";
import type { AuthUser } from "../../auth/auth-user";
import { CONFIG_KEYS, globalEntries, keyDef } from "./config-keys";

@Injectable()
export class ConfigService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private async entries(orgId: string, key?: string): Promise<cr.Entry[]> {
    const rows = await this.prisma.configEntry.findMany({ where: { orgId, ...(key ? { key } : {}) } });
    return [...globalEntries(), ...rows.map((r) => ({ key: r.key, level: r.level as cr.Level, scope: r.scope, value: r.value, lock: r.lock }))];
  }
  keys() { return CONFIG_KEYS; }

  async resolve(orgId: string, key: string, ctx: { branchId?: string }) {
    const def = keyDef(key); if (!def) throw notFound("Config key", key);
    const r = cr.resolve(await this.entries(orgId, key), key, { orgId, branchId: ctx.branchId }, def.default);
    return { key, ...r };
  }

  private validate(key: string, value: unknown) {
    const d = keyDef(key); if (!d) throw notFound("Config key", key);
    if (typeof value !== d.type || (d.type === "number" && !Number.isFinite(value as number))) throw badRequest("INVALID_CONFIG_VALUE", `${key} expects a ${d.type}`);
    if (d.type === "number" && ((d.min !== undefined && (value as number) < d.min) || (d.max !== undefined && (value as number) > d.max))) throw badRequest("INVALID_CONFIG_VALUE", `${key} must be between ${d.min} and ${d.max}`);
    if (d.type === "string" && (value as string).length > (d.maxLength ?? 500)) throw badRequest("INVALID_CONFIG_VALUE", `${key} is too long`);
    return d;
  }

  async set(u: AuthUser, input: { key: string; level: "org" | "branch"; branchId?: string; value: unknown; lock?: boolean }) {
    this.validate(input.key, input.value);
    const scope = input.level === "org" ? u.orgId : input.branchId;
    if (!scope) throw badRequest("BRANCH_REQUIRED", "branchId is required for a branch-level setting");
    if (input.level === "branch" && !(await this.prisma.branch.findFirst({ where: { id: scope, orgId: u.orgId }, select: { id: true } }))) throw notFound("Branch", scope);
    const ctx = { orgId: u.orgId, branchId: input.level === "branch" ? scope : undefined };
    if (!cr.canSet(await this.entries(u.orgId, input.key), input.key, input.level, ctx)) throw new DomainError("CONFIG_LOCKED", `${input.key} is locked at a broader level`, 409);
    const row = await this.prisma.configEntry.upsert({
      where: { orgId_key_level_scope: { orgId: u.orgId, key: input.key, level: input.level, scope } },
      create: { orgId: u.orgId, key: input.key, level: input.level, scope, value: input.value as never, lock: input.lock === true, updatedBy: u.userId },
      update: { value: input.value as never, lock: input.lock === true, updatedBy: u.userId },
    });
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "config.set", entityType: "ConfigEntry", entityId: row.id, meta: { key: input.key, level: input.level, scope, lock: row.lock } } });
    return row;
  }

  async unset(u: AuthUser, key: string, level: "org" | "branch", branchId?: string) {
    const scope = level === "org" ? u.orgId : branchId; if (!scope) throw badRequest("BRANCH_REQUIRED", "branchId is required");
    const r = await this.prisma.configEntry.deleteMany({ where: { orgId: u.orgId, key, level, scope } });
    if (r.count) await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "config.unset", entityType: "ConfigEntry", entityId: `${key}:${level}:${scope}`, meta: { key, level } } });
    return { removed: r.count };
  }
}
