import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import { Pool } from "pg";
import { fiActionStore } from "@kiorex/engines";

/** The shared action store on its own small pg pool (the store's port is pg-style SQL; Prisma exposes no row counts for raw reads and writes). */
@Injectable()
export class FiStoreService implements OnModuleDestroy {
  private pool?: Pool;

  private connect(): Pool {
    if (this.pool) return this.pool;
    const url = new URL(process.env.DATABASE_URL!);
    const schema = url.searchParams.get("schema") ?? "public";
    for (const p of ["schema", "connection_limit", "connect_timeout", "pool_timeout"]) url.searchParams.delete(p);
    this.pool = new Pool({ connectionString: url.toString(), max: 2, connectionTimeoutMillis: 10_000, options: `-c search_path=${schema.replace(/[^A-Za-z0-9_]/g, "")}` });
    return this.pool;
  }

  readonly store = new fiActionStore.PgActionStore(async (orgId, fn) => {
    const client = await this.connect().connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
      const out = await fn(async (text, params) => { const r = await client.query(text, params as unknown[]); return { rows: r.rows, rowCount: r.rowCount }; });
      await client.query("COMMIT");
      return out;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  });

  async onModuleDestroy() {
    await this.pool?.end();
  }
}
