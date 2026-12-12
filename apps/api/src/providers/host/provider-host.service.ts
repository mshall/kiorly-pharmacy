import { Inject, Injectable } from "@nestjs/common";
import { providers } from "@kiorly/engines";
import { PrismaService } from "../../prisma/prisma.service";

/** `providers.ProviderHost` (the shared host contract) over this product's Prisma connection. No second host: only the SQL runner, the environment and the family switch are Pharmacy's. */
const FAMILY_FLAG = (family: string) => `PROVIDERS_${family.toUpperCase()}_ENABLED`;
export const hostEnvironment = (env: Record<string, string | undefined> = process.env): providers.Environment => {
  const v = env.KX_ENV; if (v === "dev" || v === "test" || v === "staging" || v === "prod") return v;
  return env.NODE_ENV === "production" ? "prod" : "dev"; // unknown production environment: the strictest one (no sandbox, live only with explicit config)
};
/** Families the Pharmacy host serves today (adopt the next by adding it here and a caller behind its own flag). */
export const HOST_FAMILIES = ["push", "malware_scan", "insurance"] as const;

@Injectable()
export class ProviderHostService {
  readonly tenantSql: providers.TenantSql;
  readonly host: providers.ProviderHost;
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {
    // every statement the stores issue names org_id itself; the transaction only gives them atomicity
    this.tenantSql = (_orgId, fn) => this.prisma.$transaction((tx) => fn(async (text, params = []) => {
      if (/^\s*(select|with)\b|\breturning\b/i.test(text)) { const rows = (await tx.$queryRawUnsafe(text, ...params)) as unknown[]; return { rows: rows as never[], rowCount: rows.length }; }
      return { rows: [], rowCount: await tx.$executeRawUnsafe(text, ...params) };
    }));
    this.host = new providers.ProviderHost({
      tenantSql: this.tenantSql, environment: hostEnvironment(), env: process.env,
      http: providers.makeFetchTransport((url, init) => fetch(url, init)),
      resolveConfig: providers.pgConfigStore(this.tenantSql, async (_org, family) => ["1", "true"].includes(process.env[FAMILY_FLAG(family)] ?? "")),
    });
  }
  /** Enabled for this organisation: the family switch is on AND the organisation explicitly chose a mode. (The engine alone treats a missing row as simulated; Pharmacy must not swap a working legacy sender for a fixture just because an environment switch is on.) */
  async enabled(family: string, orgId: string) {
    if (!(await this.host.enabled(family, orgId))) return false;
    return (await this.settings(orgId)).some((s) => s.family === family);
  }
  async settings(orgId: string) {
    const r = await this.tenantSql(orgId, (q) => q("select family, mode, adapter, updated_by, updated_at from provider_settings where org_id=$1 order by family", [orgId]));
    return r.rows.map((x) => ({ family: x.family as string, mode: x.mode as string, adapter: x.adapter as string, updatedBy: x.updated_by as string, updatedAt: x.updated_at as Date }));
  }
  save(orgId: string, family: string, c: { mode: providers.Mode; adapter?: string; settings?: Record<string, string> }, by: string) {
    return providers.savePgSettings(this.tenantSql, orgId, family, c, by, HOST_FAMILIES);
  }
}
