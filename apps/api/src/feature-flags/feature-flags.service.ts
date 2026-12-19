import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from "@nestjs/common";
import { evaluateFlag, verifySnapshot, type FlagReason } from "@kiorly/contracts";
import { PrismaService } from "../prisma/prisma.service";
import { FLAG_DEFINITIONS, isKnownFlagKey, resolveFlagKey } from "./feature-flag-keys";
import { type FlagSnapshot, signSnapshotRequest } from "./flag-snapshot";
import { SafetyControlNotAFlagError, isSafetyControlKey } from "./safety-controls";
import { kiorlyEnv } from "../common/env-compat";
import { degradedView, lkgBackoffMs, lkgPolicy, lkgState, registerLkgStatus, type LkgState, type LkgStatus } from "./flag-lkg";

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
 * The last good snapshot is persisted in FlagSnapshotCache and restored on boot. Safety controls are NEVER evaluable (ADR-025).
 */
@Injectable()
export class FeatureFlagsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(FeatureFlagsService.name);
  private snapshot: FlagSnapshot | null = null;
  private etag: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** LKG bookkeeping (flag-lkg.ts): when the snapshot was last confirmed by the control plane, and how the last refresh went. */
  private lastConfirmedAt: number | null = null;
  private lastRefreshOk = true;
  private failures = 0;
  private nextAttemptAt = 0;
  private inFlight: Promise<"updated" | "not-modified" | "failed"> | null = null;
  private lastState: LkgState = "none";
  private view: { src: FlagSnapshot; state: string; value: FlagSnapshot } | null = null;
  private readonly counters: LkgStatus["counters"] = { refreshOk: 0, refreshNotModified: 0, refreshFailed: 0, restored: 0, restoreRejected: 0, persistFailed: 0 };

  constructor(@Optional() @Inject(PrismaService) private readonly prisma?: PrismaService) {
    registerLkgStatus("kiorly-pharmacy", () => this.lkgStatus());
  }

  async onModuleInit() {
    await this.restore();
    if (process.env.FLAGS_POLL_ENABLED === "true") {
      void this.tick();
      this.timer = setInterval(() => void this.tick(), Number(process.env.FLAGS_POLL_INTERVAL_MS ?? 30_000));
      this.timer.unref();
    }
  }

  /** Poll-loop step: while the control plane keeps failing the attempts back off (5 s doubling to 5 min) so a down control plane is not hammered. Manual and webhook refreshes always try. */
  private async tick(): Promise<void> {
    if (Date.now() < this.nextAttemptAt) return;
    await this.refresh();
  }

  private pollingOn(): boolean { return process.env.FLAGS_POLL_ENABLED === "true"; }

  lkgState(now = Date.now()): LkgState {
    return lkgState({ hasSnapshot: this.snapshot !== null, pollingOn: this.pollingOn(), lastConfirmedAt: this.lastConfirmedAt, lastRefreshOk: this.lastRefreshOk, now, maxAgeMs: lkgPolicy().maxAgeMs });
  }

  /** Metrics and status for the internal health route: versions, ages and counters only. */
  lkgStatus(now = Date.now()): LkgStatus {
    const state = this.lkgState(now);
    return { product: "kiorly-pharmacy", state, version: this.getSnapshotVersion(), ageMs: this.lastConfirmedAt === null ? null : now - this.lastConfirmedAt, maxAgeMs: lkgPolicy().maxAgeMs, consecutiveFailures: this.failures, counters: { ...this.counters } };
  }

  private noteState(): void {
    const s = this.lkgState();
    if (s !== this.lastState) { this.log.warn(`flag snapshot state ${this.lastState} -> ${s} (version ${this.getSnapshotVersion() ?? "none"}, failures ${this.failures})`); this.lastState = s; }
  }

  /** The snapshot the evaluator uses: the live one, or the degraded view of the cache while it cannot be confirmed. */
  private effective(): FlagSnapshot | null {
    if (!this.snapshot) return null;
    const state = this.lkgState();
    if (state !== "stale" && state !== "expired") return this.snapshot;
    if (this.view && this.view.src === this.snapshot && this.view.state === `${state}:${this.lastConfirmedAt}`) return this.view.value;
    const value = degradedView(this.snapshot as never, { state, lastConfirmedAt: this.lastConfirmedAt, codeLocked: (k) => CODE_DEFAULTS[k]?.launchLocked === true }) as unknown as FlagSnapshot;
    this.view = { src: this.snapshot, state: `${state}:${this.lastConfirmedAt}`, value };
    return value;
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  /** Loads the persisted snapshot (survives restart). */
  async restore(): Promise<void> {
    if (!this.prisma) return;
    try {
      const row = await this.prisma.flagSnapshotCache.findUnique({ where: { product: "kiorly-pharmacy" } });
      if (row && !this.snapshot) {
        const body = row.body as unknown as FlagSnapshot;
        const secret = kiorlyEnv(process.env, "PRODUCT_SECRET");
        // a cached row must be what the control plane signed for THIS product; anything else is discarded (code defaults, launch-locked OFF)
        const foreign = !body || typeof body !== "object" || !Array.isArray(body.flags) || (body.product && body.product !== "kiorly-pharmacy");
        const tampered = !foreign && !!body.signature && !!secret && !verifySnapshot(secret, body as never);
        if (foreign || tampered) { this.counters.restoreRejected++; this.log.warn(`cached flag snapshot rejected (${foreign ? "shape or product" : "signature"}); using code defaults`); return; }
        this.snapshot = body; this.etag = row.etag; this.lastConfirmedAt = row.fetchedAt.getTime(); this.lastRefreshOk = false; this.counters.restored++; // unconfirmed until the first refresh succeeds
        this.log.log(`flag snapshot restored from cache (version ${row.version})`);
      }
    } catch (e) { this.log.warn(`could not restore flag snapshot: ${(e as Error).message}`); }
  }

  /** Test seam and push handler entry point. */
  setSnapshot(snapshot: FlagSnapshot | null, etag: string | null = null) {
    this.snapshot = snapshot;
    this.etag = etag;
    this.lastConfirmedAt = snapshot ? Date.now() : null;
    this.lastRefreshOk = true;
  }

  getSnapshotVersion(): string | number | null { return this.snapshot?.version ?? null; }

  private async persist(): Promise<void> {
    if (!this.prisma || !this.snapshot) return;
    const data = { version: String(this.snapshot.version), etag: this.etag, body: this.snapshot as never, fetchedAt: new Date() };
    await this.prisma.flagSnapshotCache.upsert({ where: { product: "kiorly-pharmacy" }, create: { product: "kiorly-pharmacy", ...data }, update: data });
  }

  /** A 304 confirms the cache is still current: move its timestamp so a quiet control plane never ages the cache out. */
  private async touch(): Promise<void> {
    if (!this.prisma) return;
    await this.prisma.flagSnapshotCache.update({ where: { product: "kiorly-pharmacy" }, data: { fetchedAt: new Date() } }).catch((e) => { this.counters.persistFailed++; this.log.warn(`touch snapshot failed: ${(e as Error).message}`); });
  }

  /** Poll once with If-None-Match, bounded by a timeout, one at a time. Failures keep the last good snapshot (last-known-good, flag-lkg.ts). */
  refresh(fetchImpl: typeof fetch = fetch): Promise<"updated" | "not-modified" | "failed"> {
    if (this.inFlight) return this.inFlight;
    const run = this.refreshOnce(fetchImpl).then((r) => {
      if (r === "failed") { this.failures++; this.lastRefreshOk = false; this.counters.refreshFailed++; this.nextAttemptAt = Date.now() + lkgBackoffMs(this.failures, lkgPolicy()); }
      else { this.failures = 0; this.lastRefreshOk = true; this.nextAttemptAt = 0; this.lastConfirmedAt = Date.now(); if (r === "updated") this.counters.refreshOk++; else this.counters.refreshNotModified++; }
      this.noteState();
      return r;
    }).finally(() => { this.inFlight = null; });
    this.inFlight = run;
    return run;
  }

  private async refreshOnce(fetchImpl: typeof fetch): Promise<"updated" | "not-modified" | "failed"> {
    const base = kiorlyEnv(process.env, "FLAGS_URL");
    const key = kiorlyEnv(process.env, "PRODUCT_KEY");
    const secret = kiorlyEnv(process.env, "PRODUCT_SECRET");
    if (!base || !key || !secret) return "failed";
    try {
      const url = new URL(base);
      url.searchParams.set("product", "kiorly-pharmacy");
      const headers: Record<string, string> = { ...signSnapshotRequest(key, secret, url.pathname) };
      if (this.etag) headers["if-none-match"] = this.etag;
      const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(lkgPolicy().fetchTimeoutMs) });
      if (res.status === 304) { await this.touch(); return "not-modified"; }
      if (!res.ok) throw new Error(`snapshot HTTP ${res.status}`);
      const body = (await res.json()) as FlagSnapshot;
      if (body.signature && !verifySnapshot(secret, body as never)) throw new Error("snapshot signature invalid");
      this.snapshot = body;
      this.etag = res.headers.get("etag");
      await this.persist().catch((e) => { this.counters.persistFailed++; this.log.warn(`persist snapshot failed: ${(e as Error).message}`); });
      return "updated";
    } catch (err) {
      this.log.warn(`flag snapshot refresh failed (keeping last good): ${(err as Error).message}`);
      return "failed";
    }
  }

  evaluate(requestedKey: string, ctx: FlagContext = {}): FlagDecision {
    const key = resolveFlagKey(requestedKey);
    if (isSafetyControlKey(key)) throw new SafetyControlNotAFlagError(key);
    if (!isKnownFlagKey(key)) throw new Error(`Unknown flag key "${key}"`);
    const d = evaluateFlag(this.effective(), key, { orgId: ctx.orgId, market: ctx.market, entitled: ctx.entitled }, CODE_DEFAULTS);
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
