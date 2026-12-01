import { Inject, Injectable } from "@nestjs/common";
import { configStore } from "@kiorex/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, badRequest, notFound } from "../../common/errors";
import type { AuthUser } from "../../auth/auth-user";
import { CONFIG_KEYS } from "./config-keys";

/** E07: the registered keys, validation, lock check and audit are @kiorex/engines configStore.ConfigRunner (ADR-100); this is the Prisma store and the error mapping. */
@Injectable()
export class ConfigService {
  private readonly runner: configStore.ConfigRunner;
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {
    const store: configStore.ConfigStore = {
      entries: (orgId, key) => prisma.configEntry.findMany({ where: { orgId, ...(key ? { key } : {}) } }),
      upsert: async (e) => {
        const row = await prisma.configEntry.upsert({
          where: { orgId_key_level_scope: { orgId: e.orgId, key: e.key, level: e.level, scope: e.scope } },
          create: { orgId: e.orgId, key: e.key, level: e.level, scope: e.scope, value: e.value as never, lock: e.lock, updatedBy: e.actorId },
          update: { value: e.value as never, lock: e.lock, updatedBy: e.actorId },
        });
        return { id: row.id, lock: row.lock };
      },
      remove: async (orgId, key, level, scope) => (await prisma.configEntry.deleteMany({ where: { orgId, key, level, scope } })).count,
      scopeExists: async (orgId, _level, scope) => !!(await prisma.branch.findFirst({ where: { id: scope, orgId }, select: { id: true } })),
    };
    this.runner = new configStore.ConfigRunner(store, CONFIG_KEYS, async (r) => { await prisma.auditLog.create({ data: { orgId: r.orgId, actorId: r.actorId, action: r.action, entityType: r.entityType, entityId: r.entityId, meta: r.meta as never } }); });
  }
  keys() { return this.runner.keys(); }

  private async mapped<T>(p: Promise<T>): Promise<T> {
    try { return await p; } catch (e) {
      if (!(e instanceof configStore.ConfigError)) throw e;
      if (e.kind === "UNKNOWN_KEY") throw notFound("Config key", e.message.split(" ")[2] ?? "");
      if (e.kind === "SCOPE_NOT_FOUND") throw notFound("Branch", e.message.split(" ")[1] ?? "");
      if (e.kind === "LOCKED") throw new DomainError("CONFIG_LOCKED", e.message, 409);
      if (e.kind === "BRANCH_REQUIRED") throw badRequest("BRANCH_REQUIRED", e.message);
      throw badRequest("INVALID_CONFIG_VALUE", e.message);
    }
  }
  resolve(orgId: string, key: string, ctx: { branchId?: string }) { return this.mapped(this.runner.resolve(orgId, key, ctx)); }
  set(u: AuthUser, input: { key: string; level: "org" | "branch"; branchId?: string; value: unknown; lock?: boolean }) { return this.mapped(this.runner.set({ orgId: u.orgId, userId: u.userId }, input)); }
  unset(u: AuthUser, key: string, level: "org" | "branch", branchId?: string) { return this.mapped(this.runner.unset({ orgId: u.orgId, userId: u.userId }, key, level, branchId)); }
}
