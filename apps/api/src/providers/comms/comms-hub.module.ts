import { Controller, Global, HttpCode, Inject, Module, Post, Req, UnauthorizedException } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { commsClient } from "@kiorex/engines";
import { validateEvent } from "@kiorex/contracts";
import { Public } from "../../auth/decorators";
import { DomainError } from "../../common/errors";
import { InboxService } from "../../outbox/inbox.service";
import { CommsHubService } from "./comms-hub.service";

/**
 * ADR-101 status callbacks from the Kiorex MessagingHub (CommunicationDelivered / Read / Failed / OptOutRecorded). HMAC-verified on the raw body with the current
 * and previous secret, contract-validated, de-duplicated on eventId through the shared inbox runner (consumer kiorex.comms), never logged with contact data.
 * Unknown event types are acknowledged and ignored (forward compatible). Works whatever the flag state: it only ever updates rows the hub was asked to send.
 */
@ApiTags("webhooks")
@Public()
@Controller("webhooks/kiorex/communications")
export class CommsCallbackController {
  constructor(@Inject(CommsHubService) private readonly hub: CommsHubService, @Inject(InboxService) private readonly inbox: InboxService) {}

  @Post() @HttpCode(200)
  async receive(@Req() req: { rawBody?: Buffer; body: unknown; headers: Record<string, string | string[] | undefined> }) {
    const raw = req.rawBody?.toString("utf8") ?? JSON.stringify(req.body ?? {});
    const secrets = this.hub.callbackSecrets();
    const v = commsClient.verifyCommsCallback({ secrets, rawBody: raw, headers: req.headers });
    if (!secrets.length || !v.ok) throw new UnauthorizedException({ statusCode: 401, code: "BAD_SIGNATURE", message: v.ok ? "not configured" : v.reason });
    const e = commsClient.parseCommsStatusEvent(raw);
    if (!e) return { accepted: true, ignored: true };
    const check = validateEvent(e.type, JSON.parse(raw));
    if (!check.valid) throw new DomainError("EVENT_CONTRACT_VIOLATION", `${e.type} does not match @kiorex/contracts`, 422, check.errors);
    const orgId = String((e.data as { orgId?: string }).orgId ?? "unknown");
    const r = await this.inbox.run({ orgId, consumer: "kiorex.comms", eventId: `${orgId}:${e.eventId}`, eventType: e.type, payload: { type: e.type } }, () => this.hub.applyStatus(e), { permanent: (x) => x instanceof DomainError && x.getStatus() < 500 });
    if (r.outcome === "APPLIED") return { accepted: true, ...r.value };
    if (r.outcome === "DUPLICATE_IGNORED") return { accepted: true, duplicate: true };
    throw new DomainError("INBOX_RETRY_LATER", "Temporary failure; retry the same eventId", 503);
  }
}

@Global()
@Module({ controllers: [CommsCallbackController], providers: [CommsHubService], exports: [CommsHubService] })
export class CommsHubModule {}
