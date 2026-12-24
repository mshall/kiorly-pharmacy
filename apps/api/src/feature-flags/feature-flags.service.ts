import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from "@nestjs/common";
import { evaluateFlag, type FlagReason } from "@kiorly/contracts";
import { FlagSnapshotConsumer, type SnapshotRefreshSource } from "@kiorly/flag-snapshot";
import { PrismaService } from "../prisma/prisma.service";
import { FLAG_DEFINITIONS, isKnownFlagKey } from "./feature-flag-keys";
import type { FlagSnapshot } from "./flag-snapshot";
import { SafetyControlNotAFlagError, isSafetyControlKey } from "./safety-controls";
import { lkgState, registerLkgStatus, type LkgState, type LkgStatus } from "./flag-lkg";
import { PHARMACY_FLAGS_PRODUCT, pharmacyFlagConfig, pharmacyFlagStore, pollingOn, toFlagCacheState, type FlagCacheState } from "./pharmacy-flag-snapshot.factory";

export interface FlagContext {
  orgId?: string;
  market?: string;
  /** Plan entitlement (rule 4). false => OFF. */
  entitled?: boolean;
}
export interface FlagDecision {
  enabled: boolean;
  /** Which layer turned it OFF (for the 403 FEATURE_DISABLED body). */
  scope?: "global" | "market" | "org" | "dependency" | "launch-locked" | "entitlement";
  key: string;
  reason?: FlagReason;
}

const CODE_DEFAULTS = Object.fromEntries(FLAG_DEFINITIONS.map((f) => [f.key, { launchLocked: f.launchLocked, dependsOn: f.dependsOn }]));

/**
 * Flag evaluator over the Kiorly snapshot (PH-F03/PH-F10). Evaluation is local (@kiorly/contracts evaluateFlag):
 * global AND market AND org AND entitlement AND gate AND dependencies. Missing snapshot => code defaults (ON, launch-locked OFF).
 * Safety controls are NEVER evaluable (ADR-025).
 *
 * The signed poll, signature and anti-rollback checks, the persisted last-known-good copy (FlagSnapshotCache row, restored on boot), the sticky OFF
 * and the bounded staleness are the shared `@kiorly/flag-snapshot` consumer (AH-C4; W240). This class keeps Pharmacy's public surface: the same
 * method names and result vocabulary, the safety-control and unknown-key guards, the code defaults, and the LKG status for the health route.
 */
@Injectable()
export class FeatureFlagsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(FeatureFlagsService.name);
  private readonly config = pharmacyFlagConfig();
  private readonly consumer: FlagSnapshotConsumer;
  /** LKG bookkeeping: whether the last refresh (or the restore) was confirmed by the origin. A restored copy is unconfirmed until a refresh succeeds. */
  private lastRefreshOk = true;
  private fetchOverride: typeof fetch | null = null;

  constructor(@Optional() @Inject(PrismaService) prisma?: PrismaService) {
    this.consumer = new FlagSnapshotConsumer({
      store: pharmacyFlagStore(prisma),
      config: this.config,
      runtime: {
        fetch: ((...a: Parameters<typeof fetch>) => (this.fetchOverride ?? fetch)(...a)) as typeof fetch,
        log: (level, message) => (level === "warn" ? this.log.warn(message) : this.log.log(message)),
      },
      codeDefaults: CODE_DEFAULTS as never,
    });
    registerLkgStatus(PHARMACY_FLAGS_PRODUCT, () => this.lkgStatus());
  }

  async onModuleInit() {
    await this.restore();
    if (pollingOn()) this.consumer.startPolling();
  }
  onModuleDestroy() { this.consumer.stopPolling(); }

  /** Signature-rejected bodies (fetched or persisted) since boot (AH-C4 G3). */
  get rejectedSnapshots(): number { return this.consumer.meta().rejectedSignature; }
  /** V20.2 s11: validly signed snapshots refused because their version was lower than the applied one (anti-rollback). */
  get rejectedRollback(): number { return this.consumer.meta().rejectedRollback; }

  private confirmedAtMs(): number | null { const f = this.consumer.meta().fetchedAt; return f ? Date.parse(f) : null; }

  lkgState(now = Date.now()): LkgState {
    const bound = this.config.maxStaleMs;
    return lkgState({ hasSnapshot: this.consumer.getSnapshot() !== null, pollingOn: pollingOn() || bound !== null, lastConfirmedAt: this.confirmedAtMs(), lastRefreshOk: this.lastRefreshOk, now, maxAgeMs: bound ?? Number.MAX_SAFE_INTEGER });
  }

  /** Metrics and status for the internal health route: versions, ages and counters only. */
  lkgStatus(now = Date.now()): LkgStatus {
    const m = this.consumer.meta(now);
    const at = this.confirmedAtMs();
    return {
      product: PHARMACY_FLAGS_PRODUCT, state: this.lkgState(now), version: m.version, ageMs: at === null ? null : now - at, maxAgeMs: this.config.maxStaleMs ?? 0, consecutiveFailures: m.consecutiveFailures,
      counters: { refreshOk: m.refreshOk, refreshNotModified: m.refreshNotModified, refreshFailed: m.refreshFailed, restored: m.restored, restoreRejected: m.restoreRejected, persistFailed: m.persistFailed },
    };
  }

  /** Loads the persisted snapshot (survives restart); only a copy whose signature verifies against the product secret is kept (D-PHA-1). */
  async restore(): Promise<void> {
    if (this.consumer.getSnapshot()) return;
    if (await this.consumer.loadPersisted()) this.lastRefreshOk = false; // unconfirmed until the first refresh succeeds
  }

  /** Test seam: installs a snapshot without network or storage. The control-plane push (webhook) calls `refresh`, which re-fetches and verifies (D-PHA-5). */
  setSnapshot(snapshot: FlagSnapshot | null, etag: string | null = null) {
    this.consumer.setSnapshotForTests(snapshot as never, etag);
    this.lastRefreshOk = true;
  }

  /** AH-C4 G4: COLD / FRESH / EXPIRED, or UNMANAGED when no control plane is configured. */
  cacheState(now = Date.now()): FlagCacheState { return toFlagCacheState(this.consumer.cacheState(now)); }

  /** Read-only status for diagnostics (no flag values): the shared meta (additive superset) with Pharmacy's cache vocabulary. */
  meta(now = Date.now()) {
    const m = this.consumer.meta(now);
    return { ...m, cacheState: toFlagCacheState(m.cacheState), rejectedSnapshots: m.rejectedSignature };
  }

  getSnapshotVersion(): string | number | null { return this.consumer.getSnapshot()?.version ?? null; }

  /**
   * Poll once with If-None-Match, bounded by a timeout, one at a time. Failures keep the last good snapshot (last-known-good). `source` is the
   * trigger the shared consumer records (the webhook passes "webhook").
   */
  async refresh(fetchImpl?: typeof fetch, source: SnapshotRefreshSource = "manual"): Promise<"updated" | "not-modified" | "failed"> {
    if (fetchImpl) this.fetchOverride = fetchImpl;
    const before = this.consumer.meta().refreshNotModified;
    try {
      const ok = await this.consumer.refresh(source);
      this.lastRefreshOk = ok;
      if (!ok) return "failed";
      return this.consumer.meta().refreshNotModified > before ? "not-modified" : "updated";
    } finally {
      this.fetchOverride = null;
    }
  }

  evaluate(requestedKey: string, ctx: FlagContext = {}): FlagDecision {
    const key = requestedKey;
    if (isSafetyControlKey(key)) throw new SafetyControlNotAFlagError(key);
    if (!isKnownFlagKey(key)) throw new Error(`Unknown flag key "${key}"`);
    const d = evaluateFlag(this.consumer.effectiveSnapshot() as never, key, { orgId: ctx.orgId, market: ctx.market, entitled: ctx.entitled }, CODE_DEFAULTS);
    if (d.enabled) return { key, enabled: true, reason: d.reason };
    const scope: FlagDecision["scope"] =
      d.reason === "dependency_off" ? "dependency"
      : d.reason === "not_entitled" ? "entitlement"
      : d.reason === "awaiting_gate" || d.reason === "no_snapshot_launch_locked" ? "launch-locked"
      : (d.scope as FlagDecision["scope"]);
    return { key, enabled: false, scope, reason: d.reason };
  }

  isEnabled(key: string, ctx: FlagContext = {}): boolean { return this.evaluate(key, ctx).enabled; }
}
