import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { kiorlyOutboxUrl } from "../common/kiorly-peer";
import { PARTNER_WEBHOOK_PATH, signWebhook, verifyWebhook, WEBHOOK_HEADERS } from "@kiorly/contracts";
import { open } from "../common/secret-box";
import { outboxRunner } from "@kiorly/engines";
import { PrismaService } from "../prisma/prisma.service";
import { PrismaOutboxStore } from "./prisma-outbox.store";
import { OutboxBreaker, OutboxPermanentRefusal, isPermanentStatus, outboxBreakerKey, outboxIsParked, outboxPastHorizon, outboxResilienceConfig, outboxRetryDelayMs } from "./outbox-resilience";
import { CircuitOpenError, breakerNameFor, guardedFetch } from "../common/outbound-breaker";

/** Claim lease of one delivery: a crashed worker's row is offered again after it (the engine default, unchanged). */
const LEASE_MS = 120_000;
const MAX_ROUNDS = 20;
export type MarketplaceMode = "mock" | "real";
export const marketplaceMode = (): MarketplaceMode => (process.env.KIORLY_MODE === "real" ? "real" : "mock");

/**
 * Delivers PENDING outbox rows to Kiorly, signed with the Kiorly webhook scheme
 * (X-Kiorly-Timestamp seconds, X-Kiorly-Event, X-Kiorly-Event-Id, X-Kiorly-Signature: sha256=HMAC(secret, `${ts}.${body}`)).
 * KIORLY_MODE=mock (default): same signing path, but the "receiver" is a local verifier (verifyWebhook) — no network.
 * KIORLY_MODE=real: POSTs to `${IntegrationClient.kiorlyBaseUrl}/api/v1/webhooks/pharmacy` (fallback KIORLY_WEBHOOK_URL), signed with the
 * tenant's per-partner webhook secret and carrying X-Kiorly-Client-Key so Kiorly picks that secret (kiorly-contracts 1.4.0).
 * Failure (F-03, same behaviour as the Clinic, Lab and Dental outboxes): the row stays PENDING until it is older than the horizon (OUTBOX_DEAD_AFTER_MS, default 72 h,
 * from occurredAt or from the audited replay), then FAILED (ops replay); attempts only choose the cadence (fast 2^n seconds with jitter, then parked); a 4xx refusal other
 * than 408/429 is FAILED at once; rows of one aggregate go oldest first; a per-organisation breaker holds the herd. Kiorly de-duplicates on eventId, so retries are safe.
 */
@Injectable()
export class OutboxDeliveryService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(OutboxDeliveryService.name);
  private timer: NodeJS.Timeout | null = null;
  /** Mock mode: every delivered, signature-verified envelope (dev inbox). */
  readonly mockInbox: Array<{ eventId: string; type: string; body: string }> = [];

  private readonly store: PrismaOutboxStore;
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) { this.store = new PrismaOutboxStore(prisma); }

  onModuleInit() {
    this.announceMode();
    if (process.env.OUTBOX_POLL_ENABLED !== "false" && process.env.NODE_ENV !== "test") {
      this.timer = setInterval(() => void this.deliverDue().catch((e) => this.log.warn(String(e))), Number(process.env.OUTBOX_POLL_INTERVAL_MS ?? 5000));
      this.timer.unref();
    }
  }
  /** Say loudly how outbox events leave this process: mock mode marks them SENT without any network call, so a Kiorly patient order never moves (a silent trap in local dev). */
  private announceMode() {
    const flagsPolling = process.env.FLAGS_POLL_ENABLED === "true";
    if (marketplaceMode() === "real") this.log.log(`Kiorly outbox delivery: real (flag polling ${flagsPolling ? "on" : "OFF"})`);
    else this.log.warn("KIORLY_MODE=mock: outbox events are verified locally and marked SENT WITHOUT reaching Kiorly, so patient orders will not move past SUBMITTED. Set KIORLY_MODE=real FLAGS_POLL_ENABLED=true (npm run dev:kiorly, or e2e/scripts/up.sh) for the full chain.");
    if (!flagsPolling) this.log.warn("FLAGS_POLL_ENABLED is not true: Kiorly flag changes (pharmacy.kiorly_orders, ...) reach this API only through the signed push.");
  }

  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  /** Per-tenant delivery target; env values are the single-tenant dev fallback. */
  private async target(orgId: string): Promise<{ secret: string; url: string | null; clientKey?: string }> {
    const c = await this.prisma.integrationClient.findFirst({ where: { orgId, active: true }, orderBy: { createdAt: "asc" } });
    const secret = c?.webhookSecretEnc ? open(c.webhookSecretEnc) : (process.env.KIORLY_WEBHOOK_SECRET ?? "kx_dev_pharmacy_webhook_secret");
    const url = kiorlyOutboxUrl(PARTNER_WEBHOOK_PATH.pharmacy, c?.kiorlyBaseUrl); // W484: null in production with no host configured
    return { secret, url, clientKey: c?.key };
  }

  /** Test seams: the retry jitter, and the receiver breaker (process-local; the durable truth is the table, see `report`). */
  random: () => number = Math.random;
  readonly breaker = new OutboxBreaker();

  /**
   * One delivery pass (F-03). Claim lease and enqueue-once stay the shared engine's (@kiorly/engines outboxRunner, G-P1-04: claim in the store, enqueueOnce, replayFailed);
   * the retry policy is this product's: the engine's attempt-count dead letter (8 attempts, about 4 minutes) is replaced by the wall-clock horizon. A delivered or
   * refused row frees the next event of its aggregate, so the pass selects again (bounded) instead of leaving it for the next interval.
   */
  async deliverDue(limit = 50, now = new Date()): Promise<{ sent: number; failed: number; dead?: number; skippedByBreaker?: number }> {
    const claimOn = (process.env.OUTBOX_CLAIM_LEASE ?? "").trim().toLowerCase() !== "off"; // E39-G1: OUTBOX_CLAIM_LEASE=off restores the old behaviour
    const cfg = outboxResilienceConfig();
    const res = { sent: 0, failed: 0, dead: 0, skippedByBreaker: 0 };
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const progressBefore = res.sent + res.dead;
      const due = await this.store.findDueOrdered(now, limit);
      for (const row of due) {
        const bkey = outboxBreakerKey(row);
        if (!this.breaker.allow(bkey, now.getTime())) { res.skippedByBreaker++; continue; } // held: untouched, no lease, no attempt spent
        if (claimOn && !(await this.store.claim(row.id, now, new Date(now.getTime() + LEASE_MS)))) { this.breaker.release(bkey); continue; }
        const attempts = row.attempts + 1;
        try {
          await this.send({ id: row.id, orgId: row.orgId, type: row.type, payload: row.payload, attempts: row.attempts });
          await this.store.markSent(row.id, now, attempts);
          this.breaker.success(bkey);
          res.sent++;
        } catch (e) {
          // Marketplace circuit open (outbound-breaker): the receiver was never called, so no attempt is spent and the per-receiver breaker slot is freed; the row is offered again after its lease
          if (e instanceof CircuitOpenError) { this.breaker.release(bkey); res.skippedByBreaker++; continue; }
          const text = (e instanceof Error ? e.message : String(e)).slice(0, 500);
          if (e instanceof OutboxPermanentRefusal) { // the receiver answered: it is up, the event is refused for good
            await this.store.markFailed(row.id, attempts, now, text, true);
            this.breaker.success(bkey);
            res.dead++;
            continue;
          }
          if (this.breaker.failure(bkey, now.getTime())) this.log.error(`outbox breaker open for organisation ${row.orgId}: the Kiorly receiver keeps failing; rows are held, one probe per cooldown`);
          const dead = outboxPastHorizon(row, now.getTime(), cfg);
          if (!dead && outboxIsParked(attempts) && !outboxIsParked(row.attempts)) this.log.warn(`outbox row ${row.id} (${row.type}) is parked after ${attempts} attempts; it keeps retrying until the ${Math.round(cfg.deadAfterMs / 3_600_000)} h horizon`);
          await this.store.markFailed(row.id, attempts, new Date(now.getTime() + outboxRetryDelayMs(attempts, cfg, this.random)), text, dead);
          if (dead) res.dead++; else res.failed++;
        }
      }
      if (res.sent + res.dead === progressBefore || !due.length) break;
    }
    const { dead, skippedByBreaker, ...base } = res;
    return { ...base, ...(dead ? { dead } : {}), ...(skippedByBreaker ? { skippedByBreaker } : {}) };
  }

  /** F-03 report (no payloads): waiting (never tried), retrying (fast cadence), parked (slow cadence), dead (FAILED, waiting for an audited replay), oldest undelivered age, organisations with an open breaker. */
  async report(orgId: string, now = new Date()) {
    const rows = await this.store.pendingAndFailed(orgId);
    const out = { waiting: 0, retrying: 0, parked: 0, dead: 0, oldestPendingAgeMs: 0, openBreakers: this.breaker.openKeys().filter((k) => k.startsWith(`${orgId}|`)).map((k) => k.slice(orgId.length + 1)) };
    for (const r of rows) {
      if (r.status === "FAILED") { out.dead++; continue; }
      if (r.attempts === 0) out.waiting++; else if (outboxIsParked(r.attempts)) out.parked++; else out.retrying++;
      out.oldestPendingAgeMs = Math.max(out.oldestPendingAgeMs, now.getTime() - r.occurredAt.getTime());
    }
    return out;
  }

  private async send(ev: outboxRunner.OutboxRow): Promise<void> {
    const body = JSON.stringify(ev.payload);
    const t = await this.target(ev.orgId);
    // W484: nothing is signed or sent without a configured host; a retryable typed error (the row stays, no loopback call)
    if (marketplaceMode() === "real" && !t.url) throw new Error("KIORLY_NOT_CONFIGURED: no Kiorly outbox host is configured for this deployment");
    const signed = signWebhook({ secret: t.secret, eventType: ev.type, eventId: ev.id, body, clientKey: t.clientKey });
    if (marketplaceMode() === "mock") {
      const ok = verifyWebhook({ secret: t.secret, body, timestamp: signed.timestamp, signature: signed.signature });
      if (!ok.ok) throw new Error(`mock receiver rejected signature: ${ok.reason}`);
      this.mockInbox.push({ eventId: ev.id, type: ev.type, body });
      if (this.mockInbox.length > 500) this.mockInbox.shift();
    } else {
      const res = await guardedFetch(breakerNameFor("marketplace.outbox", t.url!), t.url!, { method: "POST", headers: signed.headers, body, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw isPermanentStatus(res.status) ? new OutboxPermanentRefusal(res.status, `Kiorly responded ${res.status}`) : new Error(`Kiorly responded ${res.status}`);
    }
  }
}
export { WEBHOOK_HEADERS };
