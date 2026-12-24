/**
 * Pharmacy glue around the shared signed flag snapshot consumer (`@kiorly/flag-snapshot`, kiorly-backend-components slim pack; AH-C4, W240).
 *
 * What stays here is what is Pharmacy's own: the environment names and clamps (D-PHA-3), the `FlagSnapshotCache` row mapping (no schema change: the
 * row keeps `product`, `version`, `etag`, `body`, `fetchedAt`, so rows written before this change load and a rollback of this change reads new rows),
 * and the explicit PINS below. The poll, verify, anti-rollback, last-known-good, sticky-OFF and bounded-staleness logic is the shared module.
 */
import {
  MemoryFlagSnapshotStore,
  createDbFlagSnapshotStore,
  flagSnapshotConfigFromEnv,
  parseGateSatisfiedMaxStaleMs,
  parseMaxStaleMs,
  splitSnapshotUrl,
  type FlagSnapshotConsumerConfig,
  type FlagSnapshotStore,
  type SnapshotCacheState,
} from "@kiorly/flag-snapshot";
import type { PrismaService } from "../prisma/prisma.service";
import { lkgPolicy } from "./flag-lkg";

export const PHARMACY_FLAGS_PRODUCT = "kiorly-pharmacy";

/** Cache vocabulary the service has always exposed (the shared STALE is a FRESH read here: it only differs in the sticky-OFF hold and the alert). */
export type FlagCacheState = "UNMANAGED" | "COLD" | "FRESH" | "EXPIRED";
export const toFlagCacheState = (s: SnapshotCacheState): FlagCacheState => (s === "STALE" ? "FRESH" : s);

type Env = Record<string, string | undefined>;
const clean = (v: string | undefined): string | undefined => v?.trim() || undefined;

export const pollingOn = (env: Env = process.env): boolean => env.FLAGS_POLL_ENABLED === "true";

/**
 * The base bound as Pharmacy applies it: an explicit KIORLY_FLAGS_MAX_STALE_MS wins (0 or invalid = no bound); when it is unset the last-known-good
 * default applies (24 h while polling is on, `defaultMs`; null otherwise). Without a control plane or polling (`applies` false) there is no bound.
 */
export function resolveMaxStaleMs(raw: string | undefined, defaultMs: number | null, applies = true): number | null {
  if (!applies) return null;
  return raw?.trim() ? parseMaxStaleMs(raw, null) : defaultMs;
}

/**
 * Consumer configuration from the process environment. The shared env reader honours switches Pharmacy never had (`KIORLY_FLAGS_HOLD_EXPIRED_OFF`,
 * `KIORLY_FLAGS_LOCAL_OFF`, `KIORLY_FLAGS_STALE_ALERT_MS`, `KIORLY_FLAGS_POLL_MS`, `KIORLY_FLAGS_TIMEOUT_MS`, `KIORLY_CONTROL_PLANE_URL`), so only the
 * variables Pharmacy owns are handed over, and the result is PINNED again below: sticky-OFF mode, break-glass list, alert threshold.
 */
export function pharmacyFlagConfig(env: Env = process.env): FlagSnapshotConsumerConfig {
  const polling = pollingOn(env);
  const fullUrl = clean(env.KIORLY_FLAGS_URL);
  const managed = !!fullUrl;
  const policy = lkgPolicy(env);
  const maxStale = resolveMaxStaleMs(env.KIORLY_FLAGS_MAX_STALE_MS, polling ? policy.maxAgeMs : null, managed || polling);
  const owned: Env = {
    KIORLY_PRODUCT_KEY: env.KIORLY_PRODUCT_KEY,
    KIORLY_PRODUCT_SECRET: env.KIORLY_PRODUCT_SECRET,
    // already resolved above (an invalid value means "no bound" for Pharmacy, which the shared parser would turn into its default): hand over "0"
    KIORLY_FLAGS_MAX_STALE_MS: maxStale === null ? "0" : String(maxStale),
    KIORLY_FLAGS_GATE_SATISFIED_MAX_STALE_MS: env.KIORLY_FLAGS_GATE_SATISFIED_MAX_STALE_MS,
    KIORLY_FLAGS_ACCEPT_VERSION_RESET: env.KIORLY_FLAGS_ACCEPT_VERSION_RESET,
  };
  const base = flagSnapshotConfigFromEnv(owned, {
    product: PHARMACY_FLAGS_PRODUCT,
    urlEnv: [], // KIORLY_FLAGS_URL holds the FULL snapshot URL: split below
    productKeyEnv: "KIORLY_PRODUCT_KEY",
    secretEnv: "KIORLY_PRODUCT_SECRET",
    maxStaleDefaultMs: null,
    expiredOffHold: "outage",
    backoff: "exponential",
    strictShape: false,
  });
  let url: { controlPlaneUrl: string | null; snapshotPath: string } = { controlPlaneUrl: null, snapshotPath: base.snapshotPath };
  if (fullUrl) {
    try {
      url = splitSnapshotUrl(fullUrl);
    } catch {
      url = { controlPlaneUrl: fullUrl, snapshotPath: base.snapshotPath }; // unusable URL: managed, and every refresh fails (as before)
    }
  }
  const pollRaw = Number(env.FLAGS_POLL_INTERVAL_MS ?? 30_000);
  return {
    ...base,
    controlPlaneUrl: url.controlPlaneUrl,
    snapshotPath: url.snapshotPath,
    pollMs: Number.isFinite(pollRaw) && pollRaw > 0 ? pollRaw : 30_000,
    timeoutMs: policy.fetchTimeoutMs,
    maxStaleMs: maxStale,
    gateSatisfiedMaxStaleMs: parseGateSatisfiedMaxStaleMs(env.KIORLY_FLAGS_GATE_SATISFIED_MAX_STALE_MS, maxStale),
    // pins: Pharmacy has none of these switches, so the environment must not be able to loosen the sticky-OFF mode or add a break-glass list
    expiredOffHold: "outage",
    localOff: new Set<string>(),
    staleMs: 10 * 60 * 1000,
    backoff: "exponential",
    strictShape: false,
  };
}

type FlagSnapshotCacheDb = Pick<PrismaService, "flagSnapshotCache">["flagSnapshotCache"];

/** The last-known-good record in the existing `FlagSnapshotCache` row (one row per product); memory only when there is no database. */
export function pharmacyFlagStore(prisma: { flagSnapshotCache: FlagSnapshotCacheDb } | undefined): FlagSnapshotStore {
  if (!prisma) return new MemoryFlagSnapshotStore();
  const where = { product: PHARMACY_FLAGS_PRODUCT };
  return createDbFlagSnapshotStore({
    product: PHARMACY_FLAGS_PRODUCT,
    find: async () => {
      const row = await prisma.flagSnapshotCache.findUnique({ where });
      return row ? { payload: row.body, etag: row.etag ?? null, fetchedAt: row.fetchedAt ?? null } : null;
    },
    upsert: async (w) => {
      const data = { version: w.versionText, etag: w.etag, body: w.payload as never, fetchedAt: w.fetchedAt };
      await prisma.flagSnapshotCache.upsert({ where, create: { product: PHARMACY_FLAGS_PRODUCT, ...data }, update: data });
    },
    // a 304 moves the age anchor; the row has no columns for attempt time or error, so a failed attempt writes nothing
    touch: async (p) => {
      if (p.fetchedAt) await prisma.flagSnapshotCache.update({ where, data: { fetchedAt: p.fetchedAt } });
    },
  });
}
