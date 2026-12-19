import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PARTNER_WEBHOOK_PATH, signWebhook, verifyWebhook, WEBHOOK_HEADERS } from "@kiorly/contracts";
import { open } from "../common/secret-box";
import { outboxRunner } from "@kiorly/engines";
import { PrismaService } from "../prisma/prisma.service";
import { PrismaOutboxStore } from "./prisma-outbox.store";
import { kiorlyEnv } from "../common/env-compat";
import { breaker, guardedFetch } from "../common/outbound-breaker";

const MAX_ATTEMPTS = 8;
export type MarketplaceMode = "mock" | "real";
export const marketplaceMode = (): MarketplaceMode => (kiorlyEnv(process.env, "MODE") === "real" ? "real" : "mock");

/**
 * Delivers PENDING outbox rows to Kiorly, signed with the Kiorly webhook scheme
 * (X-Kiorly-Timestamp seconds, X-Kiorly-Event, X-Kiorly-Event-Id, X-Kiorly-Signature: sha256=HMAC(secret, `${ts}.${body}`)).
 * KIORLY_MODE=mock (default): same signing path, but the "receiver" is a local verifier (verifyWebhook) — no network.
 * KIORLY_MODE=real: POSTs to `${IntegrationClient.kiorexBaseUrl}/api/v1/webhooks/pharmacy` (fallback KIORLY_WEBHOOK_URL), signed with the
 * tenant's per-partner webhook secret and carrying X-Kiorly-Client-Key so Kiorly picks that secret (kiorex-contracts 1.4.0).
 * Failure => exponential backoff, FAILED after 8 attempts (ops replay); Kiorly de-duplicates on eventId, so retries are safe.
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
    else this.log.warn("KIORLY_MODE=mock: outbox events are verified locally and marked SENT WITHOUT reaching Kiorly, so patient orders will not move past SUBMITTED. Set KIORLY_MODE=real FLAGS_POLL_ENABLED=true (npm run dev:kiorex, or e2e/scripts/up.sh) for the full chain.");
    if (!flagsPolling) this.log.warn("FLAGS_POLL_ENABLED is not true: Kiorly flag changes (pharmacy.kiorly_orders, ...) reach this API only through the signed push.");
  }

  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  /** Per-tenant delivery target; env values are the single-tenant dev fallback. */
  private async target(orgId: string): Promise<{ secret: string; url: string; clientKey?: string }> {
    const c = await this.prisma.integrationClient.findFirst({ where: { orgId, active: true }, orderBy: { createdAt: "asc" } });
    const secret = c?.webhookSecretEnc ? open(c.webhookSecretEnc) : (kiorlyEnv(process.env, "WEBHOOK_SECRET") ?? "kx_dev_pharmacy_webhook_secret");
    const url = c?.kiorexBaseUrl ? `${c.kiorexBaseUrl.replace(/\/+$/, "")}${PARTNER_WEBHOOK_PATH.pharmacy}` : (kiorlyEnv(process.env, "WEBHOOK_URL") ?? `http://localhost:4000${PARTNER_WEBHOOK_PATH.pharmacy}`);
    return { secret, url, clientKey: c?.key };
  }

  /** Claim lease, backoff, FAILED after MAX_ATTEMPTS: the shared engine (@kiorly/engines outboxRunner, G-P1-04). This service only signs and sends. */
  async deliverDue(limit = 50): Promise<{ sent: number; failed: number }> {
    // Marketplace down: while its breaker is open nothing is attempted (rows keep their attempt budget); at the trial a single row probes the host.
    if (marketplaceMode() === "real") {
      const b = breaker("marketplace.outbox");
      if (b.isOpen()) return { sent: 0, failed: 0 };
      if (b.state() === "half-open") limit = 1;
    }
    const claim = (process.env.OUTBOX_CLAIM_LEASE ?? "").trim().toLowerCase() !== "off"; // E39-G1: OUTBOX_CLAIM_LEASE=off restores the old behaviour
    const r = await outboxRunner.deliverDue(this.store, (ev) => this.send(ev), { limit, policy: { maxAttempts: MAX_ATTEMPTS, claim } });
    return { sent: r.sent, failed: r.failed };
  }

  private async send(ev: outboxRunner.OutboxRow): Promise<void> {
    const body = JSON.stringify(ev.payload);
    const t = await this.target(ev.orgId);
    const signed = signWebhook({ secret: t.secret, eventType: ev.type, eventId: ev.id, body, clientKey: t.clientKey });
    if (marketplaceMode() === "mock") {
      const ok = verifyWebhook({ secret: t.secret, body, timestamp: signed.timestamp, signature: signed.signature });
      if (!ok.ok) throw new Error(`mock receiver rejected signature: ${ok.reason}`);
      this.mockInbox.push({ eventId: ev.id, type: ev.type, body });
      if (this.mockInbox.length > 500) this.mockInbox.shift();
    } else {
      const res = await guardedFetch("marketplace.outbox", t.url, { method: "POST", headers: signed.headers, body, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`Kiorly responded ${res.status}`);
    }
  }
}
export { WEBHOOK_HEADERS };
