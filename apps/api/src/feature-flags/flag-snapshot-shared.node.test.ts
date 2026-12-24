/**
 * W240 (AH-C4): Pharmacy consumes the shared signed flag snapshot consumer (@kiorly/flag-snapshot slim pack, kiorly-backend-components >= 3be92863).
 * Pins, environment switches that must NOT reach the shared reader, the accepted behaviour decisions (D-PHA-1, D-PHA-2) and the stored record format.
 * Offline, synthetic signed snapshots, no real flag read or flipped.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { signSnapshot } from "@kiorly/contracts";
import { FeatureFlagsService } from "./feature-flags.service";
import { pharmacyFlagConfig } from "./pharmacy-flag-snapshot.factory";

const SECRET = "synthetic-secret";
const URL_FULL = "http://127.0.0.1:1/api/v1/control/v1/flags/snapshot?product=kiorly-pharmacy";
const HOUR = 3_600_000;
const FLOOR = "0.3.1";
const root = join(__dirname, "..", "..", "..", "..");
const semver = (v: string) => v.split(".").map(Number) as [number, number, number];
const cmp = (a: string, b: string) => { const x = semver(a), y = semver(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!; return 0; };

describe("W240 @kiorly/flag-snapshot pin (slim pack)", () => {
  const installed = (require("@kiorly/flag-snapshot/package.json") as { version: string }).version;
  it("installed, vendored, pinned and locked versions agree, and the lockfile integrity is the tarball's", () => {
    const pkg = JSON.parse(readFileSync(join(root, "apps/api/package.json"), "utf8")) as { dependencies: Record<string, string> };
    assert.equal(pkg.dependencies["@kiorly/flag-snapshot"], `file:../../vendor/kiorly-flag-snapshot-${installed}.tgz`);
    assert.deepEqual(readdirSync(join(root, "vendor")).filter((f) => f.startsWith("kiorly-flag-snapshot-")), [`kiorly-flag-snapshot-${installed}.tgz`], "exactly one flag-snapshot tarball is vendored");
    const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")) as { packages: Record<string, { version?: string; resolved?: string; integrity?: string }> };
    const entry = lock.packages["node_modules/@kiorly/flag-snapshot"]!;
    assert.equal(entry.version, installed);
    assert.equal(entry.resolved, `file:vendor/kiorly-flag-snapshot-${installed}.tgz`);
    const sha = `sha512-${createHash("sha512").update(readFileSync(join(root, "vendor", `kiorly-flag-snapshot-${installed}.tgz`))).digest("base64")}`;
    assert.equal(entry.integrity, sha, "lockfile integrity equals the vendored tarball");
  });
  it(`the pin is at least ${FLOOR} (backend-components 3be92863 or later, never 06ea519c) and in the same major line`, () => {
    assert.ok(cmp(installed, FLOOR) >= 0, `pinned ${installed} < floor ${FLOOR}`);
    assert.equal(semver(installed)[0], semver(FLOOR)[0]);
  });
  it("the pack is a leaf: it requires only node:* modules, the contracts peer and itself (no Nest, Prisma or pg pulled in)", () => {
    const dir = join(require.resolve("@kiorly/flag-snapshot/package.json"), "..", "dist");
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".js") ? [join(d, e.name)] : []));
    const files = walk(dir);
    assert.ok(files.length > 5);
    for (const f of files) for (const m of readFileSync(f, "utf8").matchAll(/require\("([^"]+)"\)/g)) assert.match(m[1]!, /^(node:|\.\.?\/|@kiorly\/contracts$)/, `${f}: ${m[1]}`);
  });
});

const body = (version: number, flags: object[] = [{ key: "pharmacy.forecasting", values: { global: "OFF" } }]) => ({ product: "kiorly-pharmacy", version, generatedAt: "2026-12-26T10:00:00.000Z", flags });
const signedBody = (version: number, flags?: object[]) => { const b = body(version, flags); return { ...b, signature: signSnapshot(SECRET, b as never) }; };
const serve = (b: () => unknown, etag = '"e"') => (async () => new Response(JSON.stringify(b()), { status: 200, headers: { etag } })) as unknown as typeof fetch;
interface Row { product: string; version: string; etag: string | null; body: unknown; fetchedAt: Date }
function fakePrisma(row: Row | null = null) {
  const h = { row, upserts: 0, updates: 0 };
  return Object.assign(h, {
    flagSnapshotCache: {
      findUnique: async () => h.row,
      upsert: async ({ create, update }: { create: Row; update: Partial<Row> }) => { h.upserts++; h.row = (h.row ? { ...h.row, ...update } : create) as Row; },
      update: async ({ data }: { data: Partial<Row> }) => { h.updates++; h.row = { ...h.row!, ...data }; },
    },
  });
}

describe("W240 environment: only Pharmacy's own switches reach the shared reader", () => {
  const saved = { ...process.env };
  beforeEach(() => { process.env.KIORLY_FLAGS_URL = URL_FULL; process.env.KIORLY_PRODUCT_KEY = "k"; process.env.KIORLY_PRODUCT_SECRET = SECRET; });
  afterEach(() => { process.env = { ...saved }; });

  it("KIORLY_FLAGS_URL holds the FULL url (split into origin and signed path, query dropped); KIORLY_CONTROL_PLANE_URL alone never switches the cache on", () => {
    const c = pharmacyFlagConfig();
    assert.equal(c.controlPlaneUrl, "http://127.0.0.1:1");
    assert.equal(c.snapshotPath, "/api/v1/control/v1/flags/snapshot");
    delete process.env.KIORLY_FLAGS_URL;
    process.env.KIORLY_CONTROL_PLANE_URL = "http://127.0.0.1:2";
    assert.equal(pharmacyFlagConfig().controlPlaneUrl, null);
    assert.equal(new FeatureFlagsService().cacheState(), "UNMANAGED");
  });
  it("sticky OFF, break-glass list, alert threshold and the other shared switches are pinned (the environment cannot loosen them)", () => {
    Object.assign(process.env, { KIORLY_FLAGS_HOLD_EXPIRED_OFF: "0", KIORLY_FLAGS_LOCAL_OFF: "pharmacy.module", KIORLY_FLAGS_STALE_ALERT_MS: "999999999", KIORLY_FLAGS_POLL_MS: "1000", KIORLY_FLAGS_TIMEOUT_MS: "1", KIORLY_FLAGS_MARKET: "EG" });
    const c = pharmacyFlagConfig();
    assert.equal(c.expiredOffHold, "outage");
    assert.equal(c.localOff.size, 0);
    assert.equal(c.staleMs, 10 * 60 * 1000);
    assert.equal(c.pollMs, 30_000);
    assert.equal(c.timeoutMs, 5_000);
    assert.equal(c.backoff, "exponential");
    assert.equal(c.strictShape, false);
    assert.equal(c.market, undefined);
    assert.equal(new FeatureFlagsService().isEnabled("pharmacy.module"), true, "KIORLY_FLAGS_LOCAL_OFF is not a Pharmacy switch");
  });
  it("Pharmacy's own names keep working: poll interval, fetch timeout, LKG max age clamp, explicit bound, extension, version reset", () => {
    Object.assign(process.env, { FLAGS_POLL_ENABLED: "true", FLAGS_POLL_INTERVAL_MS: "1500", KIORLY_FLAGS_FETCH_TIMEOUT_MS: "300", KIORLY_FLAGS_LKG_MAX_AGE_MS: String(2 * HOUR), KIORLY_FLAGS_ACCEPT_VERSION_RESET: "kiorly-pharmacy" });
    let c = pharmacyFlagConfig();
    assert.deepEqual([c.pollMs, c.timeoutMs, c.maxStaleMs, c.acceptVersionReset], [1500, 300, 2 * HOUR, true]);
    process.env.KIORLY_FLAGS_MAX_STALE_MS = String(10 * HOUR);
    process.env.KIORLY_FLAGS_GATE_SATISFIED_MAX_STALE_MS = String(30 * HOUR);
    c = pharmacyFlagConfig();
    assert.deepEqual([c.maxStaleMs, c.gateSatisfiedMaxStaleMs], [10 * HOUR, 30 * HOUR]);
    process.env.KIORLY_FLAGS_MAX_STALE_MS = "garbage";
    assert.equal(pharmacyFlagConfig().maxStaleMs, null, "an invalid explicit bound means no bound (unchanged)");
    delete process.env.KIORLY_FLAGS_MAX_STALE_MS; delete process.env.FLAGS_POLL_ENABLED;
    assert.equal(pharmacyFlagConfig().maxStaleMs, null, "polling off and nothing set: no bound");
  });
});

describe("W240 accepted behaviour decisions and the stored record", () => {
  const saved = { ...process.env };
  beforeEach(() => { process.env.KIORLY_FLAGS_URL = URL_FULL; process.env.KIORLY_PRODUCT_KEY = "k"; process.env.KIORLY_PRODUCT_SECRET = SECRET; delete process.env.KIORLY_FLAGS_HOLD_EXPIRED_OFF; delete process.env.KIORLY_FLAGS_MAX_STALE_MS; });
  afterEach(() => { process.env = { ...saved }; });

  it("an OLD-format row (written before this change: product, version text, etag, body, fetchedAt) loads, and a refresh writes the same columns back", async () => {
    const old: Row = { product: "kiorly-pharmacy", version: "5", etag: '"v5"', body: signedBody(5), fetchedAt: new Date(Date.now() - 60_000) };
    const db = fakePrisma(old);
    const s = new FeatureFlagsService(db as never);
    await s.restore();
    assert.equal(s.getSnapshotVersion(), 5);
    assert.equal(s.lkgStatus().counters.restored, 1);
    assert.equal(s.isEnabled("pharmacy.forecasting"), false);
    assert.equal(await s.refresh(serve(() => signedBody(6, [{ key: "pharmacy.forecasting", values: {} }]), '"v6"')), "updated");
    assert.deepEqual(Object.keys(db.row!).sort(), ["body", "etag", "fetchedAt", "product", "version"]);
    assert.equal(db.row!.version, "6", "version stays text");
    assert.equal(db.row!.etag, '"v6"');
    assert.deepEqual(db.row!.body, signedBody(6, [{ key: "pharmacy.forecasting", values: {} }]), "the payload is stored exactly as received (an old build reads it back)");
    assert.ok(db.row!.fetchedAt instanceof Date);
  });
  it("a failed refresh writes nothing (the row has no attempt or error columns); a 304 moves only fetchedAt", async () => {
    const db = fakePrisma({ product: "kiorly-pharmacy", version: "5", etag: '"v5"', body: signedBody(5), fetchedAt: new Date(Date.now() - HOUR) });
    const s = new FeatureFlagsService(db as never);
    await s.restore();
    assert.equal(await s.refresh((async () => { throw new Error("down"); }) as typeof fetch), "failed");
    assert.deepEqual([db.upserts, db.updates], [0, 0]);
    assert.equal(await s.refresh((async () => new Response(null, { status: 304 })) as typeof fetch), "not-modified");
    assert.deepEqual([db.upserts, db.updates], [0, 1]);
    assert.equal(db.row!.version, "5");
    assert.ok(Date.now() - db.row!.fetchedAt.getTime() < 5000);
  });
  it("D-PHA-2: an OFF whose expiry was already past at the last confirmation is HELD while the cache cannot be confirmed (was: lifted), and lifted again once confirmed", async () => {
    const past = new Date(Date.now() - 2 * HOUR).toISOString();
    const lapsed = [{ key: "pharmacy.forecasting", values: { global: "OFF" }, expiresAt: past }];
    const db = fakePrisma({ product: "kiorly-pharmacy", version: "7", etag: null, body: signedBody(7, lapsed), fetchedAt: new Date(Date.now() - HOUR) });
    const s = new FeatureFlagsService(db as never);
    await s.restore();
    assert.equal(s.isEnabled("pharmacy.forecasting"), false, "stale: held");
    // the origin confirms the same snapshot: fresh again, the consumer clock lifts the lapsed expiry as before
    assert.equal(await s.refresh((async () => new Response(null, { status: 304 })) as typeof fetch), "not-modified");
    assert.equal(s.isEnabled("pharmacy.forecasting"), true, "confirmed: an OFF whose expiry lapsed is lifted (online parity unchanged)");
  });
  it("sticky OFF is pinned: KIORLY_FLAGS_HOLD_EXPIRED_OFF=0 cannot lift an expired OFF while the cache is stale", async () => {
    process.env.KIORLY_FLAGS_HOLD_EXPIRED_OFF = "0";
    const lapsed = [{ key: "pharmacy.forecasting", values: { global: "OFF" }, expiresAt: new Date(Date.now() - 2 * HOUR).toISOString() }];
    const s = new FeatureFlagsService(fakePrisma({ product: "kiorly-pharmacy", version: "7", etag: null, body: signedBody(7, lapsed), fetchedAt: new Date(Date.now() - HOUR) }) as never);
    await s.restore();
    assert.equal(s.isEnabled("pharmacy.forecasting"), false);
  });
  it("D-PHA-1: a persisted copy is ignored without the secret; a row without fetchedAt cannot anchor an age and starts cold", async () => {
    delete process.env.KIORLY_PRODUCT_SECRET;
    const a = new FeatureFlagsService(fakePrisma({ product: "kiorly-pharmacy", version: "5", etag: null, body: signedBody(5), fetchedAt: new Date() }) as never);
    await a.restore();
    assert.equal(a.getSnapshotVersion(), null);
    process.env.KIORLY_PRODUCT_SECRET = SECRET;
    const b = new FeatureFlagsService(fakePrisma({ product: "kiorly-pharmacy", version: "5", etag: null, body: signedBody(5), fetchedAt: null as never }) as never);
    await b.restore();
    assert.equal(b.getSnapshotVersion(), null);
  });
  it("D-PHA-5: the control-plane push entry is a re-fetch that verifies (refresh with source webhook); a pushed body is never installed unverified", async () => {
    const s = new FeatureFlagsService();
    const seen: string[] = [];
    (s as unknown as { consumer: { onChange: (l: (p: unknown, n: unknown, src: string) => void) => void } }).consumer.onChange((_p, _n, src) => { seen.push(src); });
    const unsigned = body(9);
    assert.equal(await s.refresh(serve(() => unsigned), "webhook"), "failed");
    assert.equal(s.getSnapshotVersion(), null);
    assert.equal(await s.refresh(serve(() => signedBody(9)), "webhook"), "updated");
    assert.deepEqual(seen, ["webhook"]);
  });
  it("the per-call fetch override never leaks into the next refresh", async () => {
    const s = new FeatureFlagsService();
    let called = 0;
    await s.refresh((async () => { called++; return new Response(JSON.stringify(signedBody(1)), { status: 200 }); }) as typeof fetch);
    assert.equal(called, 1);
    assert.equal(await s.refresh(), "failed", "the default fetch reaches nothing at 127.0.0.1:1");
    assert.equal(called, 1);
  });
});
