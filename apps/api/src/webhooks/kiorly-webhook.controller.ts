import { Controller, Headers, HttpCode, HttpException, Inject, Module, OnModuleInit, Post, Req, UnauthorizedException, UseGuards, BadRequestException } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { verifyWebhook, WEBHOOK_HEADERS } from "@kiorly/contracts";
import { open } from "../common/secret-box";
import { Public } from "../auth/decorators";
import { PrismaService } from "../prisma/prisma.service";
import { PrescriptionsService } from "../modules/prescriptions/prescriptions.service";
import { PrescriptionsModule } from "../modules/prescriptions/prescriptions.module";
import { DispensingModule } from "../modules/dispensing/dispensing.module";
import { RequiresFlag, RequiresFlagGuard } from "../feature-flags/requires-flag.guard";
import { FeatureFlagsService } from "../feature-flags/feature-flags.service";
import { DomainError } from "../common/errors";
import { TenantModeService } from "../tenancy/tenant-mode.service";
import { InboxService } from "../outbox/inbox.service";
import { ErxWorkstationService } from "../modules/dispensing/erx-workstation.service";

/** The inbox consumer name for inbound eRx events (one consumer: the three event types share the eventId space of the issuing clinic). */
export const ERX_CONSUMER = "kiorex.erx";
type ErxType = "PrescriptionIssued" | "PrescriptionCancelled" | "PrescriptionSuperseded";
/** What the inbox stores to re-apply a dead-lettered eRx event (branch chosen at receipt; the envelope as received). No secrets. */
interface ErxInboxPayload { type: ErxType; branchId: string | null; envelope: Record<string, unknown> }

/**
 * Inbound Kiorly events (Kiorly -> pharmacy), signed with the webhook scheme (X-Kiorly-Timestamp seconds + X-Kiorly-Signature sha256=HMAC(ts.body)).
 * Handles PrescriptionIssued (KPRX01) and, from contracts 1.16.0, PrescriptionCancelled and PrescriptionSuperseded (eRx P3-1). At-least-once delivery: de-duplicated on eventId. Unknown types are acknowledged (forward compatibility).
 * Addressing (NH-PH-024 resolved, kiorex-contracts 1.4.0): Kiorly sends X-Kiorly-Client-Key (the tenant's integration client key), which
 * selects the tenant AND the per-tenant webhook secret; the branch is optional via X-Kiorly-Branch-Id, legacy X-Kiorly-Branch-Id accepted (default: first active branch).
 * E46 (G-P1-05): with `pharmacy.inbound_inbox_erx` ON the three eRx types go through the shared inbox runner (consumer `kiorex.erx`): a business rejection (4xx)
 * passes through untouched and leaves no trace, a transient failure (5xx, e.g. consent registry down) is recorded with backoff and answers 503, after the
 * maximum attempts it is dead-lettered (409 EVENT_DEAD_LETTERED) and only an org-scoped, permissioned, audited replay (`POST /ops/inbox/replay`) re-applies it.
 */
@ApiTags("webhooks")
@Public()
@Controller("webhooks")
export class KiorlyWebhookController implements OnModuleInit {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService, @Inject(PrescriptionsService) private readonly rx: PrescriptionsService, @Inject(TenantModeService) private readonly mode: TenantModeService,
    @Inject(InboxService) private readonly inbox: InboxService, @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService,
    @Inject(ErxWorkstationService) private readonly workstation: ErxWorkstationService,
  ) {}

  onModuleInit() {
    // operator replay re-applies a dead-lettered eRx event; both effects are idempotent by eventId (InboundEvent) and (orgId, sourceEventId)
    this.inbox.register(ERX_CONSUMER, async (orgId, payload) => {
      const p = payload as ErxInboxPayload;
      const branchId = p.branchId ?? (await this.defaultBranch(orgId));
      return this.apply(orgId, p.type, branchId, p.envelope);
    });
  }

  private async defaultBranch(orgId: string) {
    return (await this.prisma.branch.findFirst({ where: { orgId, active: true }, orderBy: { createdAt: "asc" } }))?.id ?? null;
  }

  private async apply(orgId: string, type: ErxType, branchId: string | null, body: Record<string, unknown>) {
    if (type === "PrescriptionCancelled" || type === "PrescriptionSuperseded") {
      const done = await this.rx.applyLifecycleEvent(orgId, type, body);
      return { accepted: true, ...(done.status === "duplicate" ? { duplicate: true } : {}), ...done };
    }
    if (!branchId) throw new DomainError("NO_BRANCH", "Tenant has no branch", 409);
    const dup = await this.prisma.inboundEvent.findUnique({ where: { orgId_eventId: { orgId, eventId: String(body.eventId) } } });
    if (dup) return { accepted: true, duplicate: true };
    const r = await this.rx.intakeEvent(orgId, branchId, body);
    return { accepted: true, ...r };
  }

  @Post("kiorex")
  @HttpCode(200)
  @UseGuards(RequiresFlagGuard)
  @RequiresFlag("pharmacy.module")
  async receive(@Req() req: { rawBody?: Buffer; body: Record<string, unknown>; flagContext?: { orgId?: string; market?: string } }, @Headers() h: Record<string, string>) {
    const key = h[WEBHOOK_HEADERS.clientKey.toLowerCase()];
    const client = key ? await this.prisma.integrationClient.findUnique({ where: { key } }) : null;
    if (!client || !client.active || !client.webhookSecretEnc) throw new UnauthorizedException({ statusCode: 401, code: "INVALID_CLIENT", message: "unknown client key" });
    if (await this.mode.isStandalone(client.orgId)) throw new DomainError("STANDALONE_MODE", "This pharmacy runs in standalone mode; Kiorly integration is off", 403);
    const secret = open(client.webhookSecretEnc);
    const raw = req.rawBody ?? Buffer.from(JSON.stringify(req.body));
    const v = verifyWebhook({ secret, body: raw, timestamp: h["x-kiorly-timestamp"], signature: h["x-kiorly-signature"] });
    if (!v.ok) throw new UnauthorizedException({ statusCode: 401, code: "BAD_SIGNATURE", message: v.reason });
    const type = String(req.body.type ?? "");
    const eventId = String(req.body.eventId ?? "");
    if (!eventId) throw new BadRequestException({ statusCode: 400, code: "EVENT_ID_REQUIRED", message: "eventId required" });
    if (type === "PrescriptionClarificationAnswered") { // Depth Master 06.06: the Clinic's closed answer to a request this pharmacy made; OFF (pharmacy.rx_clarification) => acknowledged and ignored
      const t = await this.prisma.tenant.findUnique({ where: { id: client.orgId }, select: { id: true, marketCode: true } });
      if (!t || !this.flags.evaluate("pharmacy.rx_clarification", { orgId: t.id, market: t.marketCode }).enabled) return { accepted: true, ignored: true, type };
      return this.workstation.onClarificationAnswered(t.id, req.body);
    }
    if (type !== "PrescriptionIssued" && type !== "PrescriptionCancelled" && type !== "PrescriptionSuperseded") return { accepted: true, ignored: true, type };
    const tenant = await this.prisma.tenant.findUnique({ where: { id: client.orgId }, select: { id: true, marketCode: true } });
    if (!tenant) throw new DomainError("UNKNOWN_ORG", "client key is not bound to a pharmacy tenant", 404);
    // a branch header naming another organisation's branch is refused (cross-tenant addressing), never silently used
    const headerBranch = h["x-kiorly-branch-id"] ?? h["x-kiorex-branch-id"];
    if (headerBranch && !(await this.prisma.branch.findFirst({ where: { id: headerBranch, orgId: tenant.id }, select: { id: true } }))) throw new DomainError("UNKNOWN_BRANCH", "branch is not part of this pharmacy", 404);
    const branchId = type === "PrescriptionIssued" ? headerBranch ?? (await this.defaultBranch(tenant.id)) : null;

    if (!this.flags.evaluate("pharmacy.inbound_inbox_erx", { orgId: tenant.id, market: tenant.marketCode }).enabled) return this.apply(tenant.id, type, branchId, req.body);
    const payload: ErxInboxPayload = { type, branchId, envelope: req.body };
    // the stored key is org-qualified: Pharmacy's inbox unique index is (consumer, eventId), so a bare id reused by another organisation would be ignored as a duplicate
    const r = await this.inbox.run({ orgId: tenant.id, consumer: ERX_CONSUMER, eventId: `${tenant.id}:${eventId}`, eventType: type, payload }, () => this.apply(tenant.id, type, branchId, req.body), { permanent: (e) => e instanceof HttpException && e.getStatus() < 500 });
    if (r.outcome === "APPLIED") return r.value;
    if (r.outcome === "DUPLICATE_IGNORED") return r.value ?? { accepted: true, duplicate: true };
    if (r.outcome === "DEAD_LETTERED") throw new DomainError("EVENT_DEAD_LETTERED", "This eRx event failed repeatedly and waits for an operator replay", 409);
    throw new DomainError("INBOX_RETRY_LATER", "Temporary failure; retry the same eventId", 503, { retryAfterMs: r.retryAfterMs });
  }
}

@Module({ imports: [PrescriptionsModule, DispensingModule], controllers: [KiorlyWebhookController] })
export class WebhooksModule {}
