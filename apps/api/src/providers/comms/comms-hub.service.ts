import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { commsClient } from "@kiorly/engines";
import { COMMS_PURPOSES, checkTemplateVariables, templateKeyFor, validateCommunicationRequest } from "@kiorly/contracts";

/** The purpose's channel chain from the contracts catalogue (the only channels the hub accepts for it). */
export const purposeChain = (purpose: string): string[] => [...((COMMS_PURPOSES as ReadonlyArray<{ code: string; chain: readonly string[] }>).find((p) => p.code === purpose)?.chain ?? [])];
import { PrismaService } from "../../prisma/prisma.service";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import { kiorlyEnv } from "../../common/env-compat";

/**
 * ADR-101 single communication layer, Pharmacy side (E38/E39). The Kiorly MessagingHub becomes the only sender of SMS, WhatsApp, e-mail and push; Pharmacy keeps
 * its Notification rows (the in-app record and dashboard) and the legacy senders until cut-over. Everything here is OFF unless `pharmacy.comms_via_hub` is ON:
 *   - shadow (default per organisation, settings.commsHub.mode): the legacy sender sends as today and the same message is ALSO queued to the hub with dryRun=true
 *     (the hub decides what it would do; nothing is delivered twice);
 *   - primary: the hub is the sender; the Notification row stays QUEUED until the hub accepts, then follows the hub's status callbacks.
 * Requests go through the shared @kiorly/engines CommsClient (signed product-key HMAC, bounded retry, circuit breaker) from a durable CommsOutbox
 * (transactional, claim lease, backoff, expiry), so the pharmacy keeps working and keeps every message while Kiorly is unreachable, and each message is sent once.
 * No rendered text is sent; variables are exactly the contracts 1.33.0 catalogue variables (organisation name, money, date, document reference), checked with
 * checkTemplateVariables before enqueue; internal ids travel only in deepLink.ref; supplier messages carry the supplier id as recipient ref, never patient data.
 */
export const PRODUCT_KEY_DEFAULT = "kiorly-pharmacy";
const DEV_SECRET = "comms_dev_secret_change_me";

/**
 * Pharmacy template -> hub purpose, audience, consent basis and deep link (contracts 1.33.0 catalogue: ONE hub template per purpose, key from
 * templateKeyFor("kiorly-pharmacy", purpose), typed variables only). `vars` builds exactly the catalogue variables from the local values; internal ids go in
 * deepLink.ref, never in variables. No template = not a hub message.
 */
type Vars = Record<string, string | number>;
const money = (amount: unknown, currency: unknown) => (amount === undefined || amount === "" ? undefined : `${String(currency ?? "EGP")} ${String(amount)}`.slice(0, 40));
const reference = (v: unknown) => (v === undefined ? undefined : String(v).replace(/[^A-Za-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || undefined);
export const TEMPLATE_PURPOSE: Record<string, { purpose: string; kind: "PATIENT" | "STAFF" | "SUPPLIER"; basis: "TRANSACTIONAL" | "OPTED_IN"; link: string; vars: (v: Vars) => Vars }> = {
  "order.ready": { purpose: "ORDER_UPDATE", kind: "PATIENT", basis: "TRANSACTIONAL", link: "ORDER", vars: () => ({}) },
  "order.out_for_delivery": { purpose: "ORDER_UPDATE", kind: "PATIENT", basis: "TRANSACTIONAL", link: "ORDER", vars: () => ({}) },
  "rx.refill_reminder": { purpose: "RECALL_REMINDER", kind: "PATIENT", basis: "OPTED_IN", link: "PRESCRIPTION", vars: () => ({}) },
  // S08: REVIEW_INVITATION (contracts 1.63.0): the signed sv1 survey token travels as variables.link (linkToken, up to 256); the hub renders the Kiorly survey
  // or review page from COMMS_SURVEY_BASE_URL and never sends a bare token
  "feedback.invite": { purpose: "REVIEW_INVITATION", kind: "PATIENT", basis: "OPTED_IN", link: "NONE", vars: (v) => ({ link: v.token }) as Vars },
  "followup.medsync": { purpose: "RECALL_REMINDER", kind: "PATIENT", basis: "OPTED_IN", link: "PRESCRIPTION", vars: () => ({}) },
  "receipt.email": { purpose: "RECEIPT", kind: "PATIENT", basis: "TRANSACTIONAL", link: "INVOICE", vars: (v) => ({ money: money(v.total, v.currency), date: v.date }) as Vars },
  "paylink.send": { purpose: "PAYMENT_REMINDER", kind: "PATIENT", basis: "TRANSACTIONAL", link: "INVOICE", vars: (v) => ({ money: money(v.amount, v.currency) }) as Vars },
  "paylink.receipt": { purpose: "RECEIPT", kind: "PATIENT", basis: "TRANSACTIONAL", link: "INVOICE", vars: (v) => ({ money: money(v.amount, v.currency) }) as Vars },
  "shift.variance": { purpose: "STAFF_ALERT", kind: "STAFF", basis: "TRANSACTIONAL", link: "ALERT", vars: () => ({}) },
  "expiry.alert": { purpose: "STAFF_ALERT", kind: "STAFF", basis: "TRANSACTIONAL", link: "ALERT", vars: () => ({}) },
  "recall.notice": { purpose: "STAFF_ALERT", kind: "STAFF", basis: "TRANSACTIONAL", link: "ALERT", vars: () => ({}) },
  "order.inbox": { purpose: "STAFF_ALERT", kind: "STAFF", basis: "TRANSACTIONAL", link: "ALERT", vars: () => ({}) },
  "report.scheduled": { purpose: "STAFF_ALERT", kind: "STAFF", basis: "TRANSACTIONAL", link: "ALERT", vars: () => ({}) },
  // contracts 1.32.0 SUPPLIER_ORDER: business contact only, never patient data; the document number is the only detail
  "po.send": { purpose: "SUPPLIER_ORDER", kind: "SUPPLIER", basis: "TRANSACTIONAL", link: "ORDER", vars: (v) => ({ reference: reference(v.po) }) as Vars },
  "rfq.send": { purpose: "SUPPLIER_ORDER", kind: "SUPPLIER", basis: "TRANSACTIONAL", link: "ORDER", vars: (v) => ({ reference: reference(v.rfq) }) as Vars },
  // contracts 1.43.0: the signed order link (linkToken) replaces the document; the hub template renders the page URL from it
  "po.link": { purpose: "SUPPLIER_ORDER", kind: "SUPPLIER", basis: "TRANSACTIONAL", link: "ORDER", vars: (v) => ({ reference: reference(v.po), link: v.token, date: v.date }) as Vars },
};

export type HubMode = "shadow" | "primary";
export interface HubConfig { baseUrl: string; productKey: string; secret: string; previousSecret?: string }

/** Egyptian local mobile (01xxxxxxxxx) or E.164 -> E.164; anything else is not sent as a phone. */
export const toE164 = (v: string) => { const d = v.replace(/[\s-]/g, ""); if (/^\+[1-9]\d{6,14}$/.test(d)) return d; if (/^01\d{9}$/.test(d)) return `+2${d}`; if (/^201\d{9}$/.test(d)) return `+${d}`; return null; };
/** Opaque, stable recipient reference (no contact data): echoed in status events. */
export const recipientRef = (orgId: string, contact: string) => `rcp_${createHash("sha256").update(`${orgId}|${contact.trim().toLowerCase()}`).digest("hex").slice(0, 24)}`;

/** Prisma adapter of the engines CommsOutboxStore port (times are epoch ms in the engine, timestamps in the table). */
export class PrismaCommsOutboxStore implements commsClient.CommsOutboxStore {
  constructor(private readonly prisma: PrismaService) {}
  private static row(r: Record<string, unknown>): commsClient.CommsOutboxRow {
    const t = (v: unknown) => new Date(v as string | Date).getTime();
    return { id: r.id as string, orgId: r.orgId as string, idempotencyKey: r.idempotencyKey as string, purpose: r.purpose as string, request: r.request as commsClient.CommsRequest, state: r.state as commsClient.CommsOutboxState, attempts: Number(r.attempts), nextAttemptAt: t(r.nextAttemptAt), expiresAt: t(r.expiresAt), leaseUntil: t(r.leaseUntil), communicationId: (r.communicationId as string | null) ?? undefined, acceptStatus: (r.acceptStatus as string | null) ?? undefined, lastError: (r.lastError as string | null) ?? undefined, createdAt: t(r.createdAt) };
  }
  /** Notification id to attach to the next enqueue (set by the caller around one enqueue). */
  pendingNotificationId: string | null = null;
  async enqueue(row: commsClient.CommsOutboxRow) {
    const ins = await this.prisma.$queryRaw<Array<{ id: string }>>`INSERT INTO "CommsOutbox" (id, "orgId", "idempotencyKey", purpose, request, state, attempts, "nextAttemptAt", "expiresAt", "leaseUntil", "notificationId", "createdAt", "updatedAt")
      VALUES (${row.id}, ${row.orgId}, ${row.idempotencyKey}, ${row.purpose}, ${JSON.stringify(row.request)}::jsonb, 'PENDING', 0, ${new Date(row.nextAttemptAt)}, ${new Date(row.expiresAt)}, ${new Date(0)}, ${this.pendingNotificationId}, now(), now())
      ON CONFLICT ("orgId", "idempotencyKey") DO NOTHING RETURNING id`;
    if (ins[0]) return { id: ins[0].id, duplicate: false };
    const d = await this.prisma.commsOutbox.findUniqueOrThrow({ where: { orgId_idempotencyKey: { orgId: row.orgId, idempotencyKey: row.idempotencyKey } }, select: { id: true } });
    return { id: d.id, duplicate: true };
  }
  async claimDue(now: number, limit: number, leaseMs: number) {
    const rows = await this.prisma.$queryRaw<Array<Record<string, unknown>>>`UPDATE "CommsOutbox" SET "leaseUntil" = ${new Date(now + leaseMs)}, "updatedAt" = now()
      WHERE id IN (SELECT id FROM "CommsOutbox" WHERE state = 'PENDING' AND "nextAttemptAt" <= ${new Date(now)} AND "leaseUntil" <= ${new Date(now)} ORDER BY "nextAttemptAt", "createdAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING *`;
    return rows.map(PrismaCommsOutboxStore.row);
  }
  async update(id: string, p: Partial<commsClient.CommsOutboxRow>) {
    await this.prisma.commsOutbox.update({ where: { id }, data: {
      ...(p.state ? { state: p.state } : {}), ...(p.attempts !== undefined ? { attempts: p.attempts } : {}), ...(p.nextAttemptAt !== undefined ? { nextAttemptAt: new Date(p.nextAttemptAt) } : {}),
      ...(p.leaseUntil !== undefined ? { leaseUntil: new Date(p.leaseUntil) } : {}), ...(p.communicationId ? { communicationId: p.communicationId } : {}), ...(p.acceptStatus ? { acceptStatus: p.acceptStatus } : {}),
      ...(p.lastError !== undefined ? { lastError: p.lastError?.slice(0, 200) ?? null } : {}), updatedAt: new Date() } });
  }
}

@Injectable()
export class CommsHubService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(CommsHubService.name);
  readonly store: PrismaCommsOutboxStore;
  private client: commsClient.CommsClient | null = null;
  private dispatcher: commsClient.CommsDispatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** Test seam: the HTTP transport to the hub (default: fetch with a timeout). */
  static http?: commsClient.CommsHttp;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService) { this.store = new PrismaCommsOutboxStore(prisma); }

  onModuleInit() {
    if (process.env.NODE_ENV !== "test" && process.env.COMMS_DISPATCH_ENABLED !== "false") {
      this.timer = setInterval(() => void this.tick().catch((e) => this.log.warn(`comms tick: ${String(e).slice(0, 120)}`)), Number(process.env.COMMS_DISPATCH_INTERVAL_MS ?? 5000));
      this.timer.unref();
    }
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  /** Hub connection from the environment (secrets by reference in deployment; the dev secret only outside production). Null = not configured (fail closed to legacy). */
  config(env: NodeJS.ProcessEnv = process.env): HubConfig | null {
    const baseUrl = kiorlyEnv(env, "COMMS_BASE_URL")?.trim();
    const secret = kiorlyEnv(env, "COMMS_SECRET")?.trim() || (env.NODE_ENV === "production" ? "" : DEV_SECRET);
    if (!baseUrl || !secret) return null;
    return { baseUrl, productKey: kiorlyEnv(env, "COMMS_PRODUCT_KEY")?.trim() || PRODUCT_KEY_DEFAULT, secret, previousSecret: kiorlyEnv(env, "COMMS_SECRET_PREVIOUS")?.trim() || undefined };
  }
  private ensure() {
    const c = this.config(); if (!c) return null;
    const sig = `${c.baseUrl}|${c.productKey}|${c.secret}`;
    if (!this.client || (this.client as unknown as { _sig?: string })._sig !== sig) {
      const http: commsClient.CommsHttp = CommsHubService.http ?? (async (r) => { const res = await fetch(r.url, { method: r.method, headers: r.headers, body: r.body, signal: AbortSignal.timeout(r.timeoutMs) }); return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: await res.text() }; });
      this.client = Object.assign(new commsClient.CommsClient({ baseUrl: c.baseUrl, productKey: c.productKey, secret: c.secret, http, inlineRetries: 1, baseMs: 50, capMs: 500 }), { _sig: sig });
      this.dispatcher = new commsClient.CommsDispatcher(this.store, this.client, { onFinal: (row, out) => this.onFinal(row, out) });
    }
    return { client: this.client, dispatcher: this.dispatcher! };
  }

  /** How this organisation sends a template: null = legacy only (flag OFF, not configured, or no hub purpose for the template). */
  async route(orgId: string, template: string, channel: string): Promise<HubMode | null> {
    if (!TEMPLATE_PURPOSE[template] || !["SMS", "EMAIL", "WHATSAPP"].includes(channel)) return null;
    // close-e2e F4: the hub refuses a channel outside the purpose chain (CHANNEL_NOT_ALLOWED), e.g. a WhatsApp staff alert (STAFF_ALERT = PUSH, EMAIL).
    // Such a message stays on the existing sender so it is still delivered on the channel the pharmacy chose.
    if (!purposeChain(TEMPLATE_PURPOSE[template]!.purpose).includes(channel)) return null;
    return this.modeFor(orgId);
  }

  /** Flag, configuration and the organisation's chosen mode (shared by messages and staff push). */
  private async modeFor(orgId: string): Promise<HubMode | null> {
    const t = await this.prisma.tenant.findUnique({ where: { id: orgId }, select: { marketCode: true, settings: true } });
    if (!t || !this.flags.evaluate("pharmacy.comms_via_hub", { orgId, market: t.marketCode }).enabled) return null;
    if (!this.config()) { this.log.warn("pharmacy.comms_via_hub is ON but the hub is not configured (KIORLY_COMMS_BASE_URL): legacy sender used"); return null; }
    return ((t.settings as { commsHub?: { mode?: string } } | null)?.commsHub?.mode === "primary") ? "primary" : "shadow";
  }

  /** Build, validate against the contract and queue one request for a Notification row. Throws COMMS_<code> when the request cannot be built or is invalid. */
  async enqueueFor(n: { id: string; orgId: string; channel: string; recipient: string; template: string; locale: "ar" | "en"; recipientRef?: string; refId?: string }, vars: Record<string, string | number>, dryRun: boolean) {
    const map = TEMPLATE_PURPOSE[n.template]!;
    const phone = n.channel === "EMAIL" ? null : toE164(n.recipient);
    const email = n.channel === "EMAIL" && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(n.recipient) ? n.recipient : null;
    const org = (await this.prisma.tenant.findUnique({ where: { id: n.orgId }, select: { name: true } }))?.name?.slice(0, 120) ?? "Kiorly Pharmacy";
    const variables = Object.fromEntries(Object.entries({ org, ...map.vars(vars) }).filter(([, v]) => v !== undefined && v !== "")) as Vars;
    const templateKey = templateKeyFor(PRODUCT_KEY_DEFAULT, map.purpose as never);
    if (!templateKey) throw new Error("COMMS_TEMPLATE_UNKNOWN");
    const bad = checkTemplateVariables(templateKey, map.purpose as never, variables);
    if (bad) throw new Error(`COMMS_${bad.code}:${bad.paths.join(",")}`);
    const req: commsClient.CommsRequest = {
      idempotencyKey: `${dryRun ? "pharm-shadow" : "pharm-ntf"}:${n.id}`, orgId: n.orgId, purpose: map.purpose, templateKey, locale: n.locale,
      recipient: { ref: n.recipientRef ?? recipientRef(n.orgId, n.recipient), kind: map.kind, ...(phone ? { phone } : {}), ...(email ? { email } : {}) },
      variables, consent: { basis: map.basis }, deepLink: { kind: map.link, ...(n.refId ? { ref: n.refId.slice(0, 128) } : {}) }, channels: [n.channel as commsClient.CommsChannel], ...(dryRun ? { dryRun: true } : {}),
    };
    const v = validateCommunicationRequest(req) as { valid?: boolean; ok?: boolean; errors?: unknown };
    if (v && (v.valid === false || v.ok === false)) throw new Error("COMMS_CONTRACT_VIOLATION");
    const hub = this.ensure(); if (!hub) throw new Error("COMMS_NOT_CONFIGURED");
    this.store.pendingNotificationId = dryRun ? null : n.id;
    try { return await hub.dispatcher.enqueue(req); } finally { this.store.pendingNotificationId = null; }
  }

  /**
   * ADR-101 brief C, staff device push (PushService): business pushes (GENERAL, CLINICAL, OPS) follow pharmacy.comms_via_hub as purpose STAFF_ALERT on PUSH.
   * SAFETY pushes (controlled-drug discrepancy) always stay on the existing sender: a safety alert to the pharmacist on duty must not depend on the hub
   * (ADR-101 safety rule: local fallback mandatory; ADR-025). Null = existing sender only.
   */
  async routePush(orgId: string, kind: string): Promise<HubMode | null> {
    if (kind === "SAFETY" || !purposeChain("STAFF_ALERT").includes("PUSH")) return null;
    return this.modeFor(orgId);
  }

  /** One STAFF_ALERT push request for one staff member and their registered devices. Only the org name travels; the alert detail stays in the in-app inbox. */
  async enqueuePush(p: { orgId: string; userId: string; messageKey: string; devices: Array<{ id: string; token: string; platform: string; provider: string | null }>; locale: "ar" | "en"; refId?: string }, dryRun: boolean) {
    const push = p.devices.map((d) => ({ deviceRef: d.id, token: d.token, platform: (d.provider === "expo" || d.token.startsWith("ExponentPushToken") ? "expo" : ["ios", "android", "web"].includes(d.platform.toLowerCase()) ? d.platform.toLowerCase() : "android") as "ios" | "android" | "expo" | "web", app: "com.kiorly.app" }));
    if (!push.length) return null;
    const org = (await this.prisma.tenant.findUnique({ where: { id: p.orgId }, select: { name: true } }))?.name?.slice(0, 120) ?? "Kiorly Pharmacy";
    const templateKey = templateKeyFor(PRODUCT_KEY_DEFAULT, "STAFF_ALERT" as never);
    if (!templateKey) throw new Error("COMMS_TEMPLATE_UNKNOWN");
    const variables = { org };
    const bad = checkTemplateVariables(templateKey, "STAFF_ALERT" as never, variables);
    if (bad) throw new Error(`COMMS_${bad.code}:${bad.paths.join(",")}`);
    const key = createHash("sha256").update(`${p.messageKey}|${p.userId}`).digest("hex").slice(0, 40);
    const req: commsClient.CommsRequest = {
      idempotencyKey: `${dryRun ? "pharm-shadow-push" : "pharm-push"}:${key}`, orgId: p.orgId, purpose: "STAFF_ALERT", templateKey, locale: p.locale,
      recipient: { ref: `staff:${p.userId}`.slice(0, 128), kind: "STAFF", push }, variables, consent: { basis: "TRANSACTIONAL" },
      deepLink: { kind: "ALERT", ...(p.refId ? { ref: p.refId.slice(0, 128) } : {}) }, channels: ["PUSH" as commsClient.CommsChannel], ...(dryRun ? { dryRun: true } : {}),
    };
    const v = validateCommunicationRequest(req) as { valid?: boolean; ok?: boolean };
    if (v && (v.valid === false || v.ok === false)) throw new Error("COMMS_CONTRACT_VIOLATION");
    const hub = this.ensure(); if (!hub) throw new Error("COMMS_NOT_CONFIGURED");
    this.store.pendingNotificationId = null;
    return hub.dispatcher.enqueue(req);
  }

  /** One dispatch pass (the scheduler calls it every few seconds; safe in parallel through the claim lease). */
  async tick() {
    const hub = this.ensure(); if (!hub) return null;
    return hub.dispatcher.tick();
  }

  /** Final dispatch outcome -> the Notification row (primary rows only; shadow rows have none). */
  private async onFinal(row: commsClient.CommsOutboxRow, out: commsClient.CommsOutcome | { kind: "expired" }) {
    const o = await this.prisma.commsOutbox.findUnique({ where: { id: row.id }, select: { notificationId: true } });
    if (!o?.notificationId) return;
    if (out.kind === "accepted" && out.status !== "SUPPRESSED") await this.prisma.notification.update({ where: { id: o.notificationId }, data: { status: "SENT", sentAt: new Date(), providerMessageId: out.communicationId, error: null } });
    else await this.prisma.notification.update({ where: { id: o.notificationId }, data: { status: "FAILED", error: (out.kind === "accepted" ? `SUPPRESSED${out.suppressedReason ? `:${out.suppressedReason}` : ""}` : out.kind === "expired" ? "EXPIRED" : out.code).slice(0, 200) } });
  }

  /** Status callback (already verified and de-duplicated) -> the Notification row. Returns what changed (no contact data). */
  async applyStatus(e: commsClient.CommsStatusEvent): Promise<{ matched: boolean; status?: string }> {
    const d = e.data as { orgId?: string; idempotencyKey?: string; communicationId?: string; failureCode?: string; deliveredAt?: string };
    if (e.type === "CommunicationOptOutRecorded") {
      if (d.orgId) await this.prisma.auditLog.create({ data: { orgId: d.orgId, action: "comms.opt_out", entityType: "CommsRecipient", entityId: String((e.data as { recipientRef?: string }).recipientRef ?? "unknown"), meta: { channel: String(e.data.channel ?? ""), scope: String(e.data.scope ?? ""), source: String(e.data.source ?? ""), lifted: e.data.lifted === true } } });
      return { matched: !!d.orgId, status: "OPT_OUT_RECORDED" };
    }
    // the provider declared these push tokens dead: stop pushing to those devices of this organisation (contract: deadDeviceRefs)
    const dead = (e.data as { deadDeviceRefs?: unknown }).deadDeviceRefs;
    if (d.orgId && Array.isArray(dead) && dead.length) await this.prisma.mobileDevice.updateMany({ where: { orgId: d.orgId, id: { in: dead.map(String).slice(0, 10) } }, data: { pushToken: null, pushProvider: null } });
    if (!d.orgId || !d.idempotencyKey) return { matched: false };
    const o = await this.prisma.commsOutbox.findUnique({ where: { orgId_idempotencyKey: { orgId: d.orgId, idempotencyKey: d.idempotencyKey } }, select: { notificationId: true } });
    if (!o?.notificationId) return { matched: false };
    const cur = await this.prisma.notification.findUnique({ where: { id: o.notificationId }, select: { status: true } });
    if (e.type === "CommunicationDelivered" || e.type === "CommunicationRead") {
      await this.prisma.notification.update({ where: { id: o.notificationId }, data: { status: "DELIVERED", deliveredAt: d.deliveredAt ? new Date(d.deliveredAt) : new Date(), error: null } });
      return { matched: true, status: "DELIVERED" };
    }
    if (cur?.status === "DELIVERED") return { matched: true, status: "DELIVERED" }; // a late failure never downgrades a delivery
    await this.prisma.notification.update({ where: { id: o.notificationId }, data: { status: "FAILED", error: `HUB:${d.failureCode ?? "FAILED"}`.slice(0, 200) } });
    return { matched: true, status: "FAILED" };
  }

  /**
   * ADR-101 retention: 7 days after a row is final (SENT, FAILED, EXPIRED) its contact points (request.recipient phone, email, push tokens) and variables are removed.
   * The opaque recipient ref and kind stay (status callbacks and audits still match). Runs whatever the flag state (cleaning is always safe); idempotent.
   */
  async purgeContacts(now: Date = new Date(), days = 7): Promise<{ purged: number }> {
    const cutoff = new Date(now.getTime() - days * 86_400_000);
    const n = await this.prisma.$executeRaw`UPDATE "CommsOutbox"
      SET request = (request - 'variables') || jsonb_build_object('recipient', jsonb_build_object('ref', request->'recipient'->'ref', 'kind', request->'recipient'->'kind'), 'contactPurgedAt', ${now.toISOString()}::text),
          "updatedAt" = now()
      WHERE state IN ('SENT', 'FAILED', 'EXPIRED') AND "updatedAt" < ${cutoff} AND NOT (request ? 'contactPurgedAt')`;
    if (n) this.log.log(`comms retention: contact data removed from ${n} final rows`);
    return { purged: n };
  }

  /** Hub callback secrets: current and, during a rotation, the previous one. */
  callbackSecrets(): string[] { const c = this.config(); return c ? [c.secret, ...(c.previousSecret ? [c.previousSecret] : [])] : []; }
  static newId() { return randomUUID(); }
}
