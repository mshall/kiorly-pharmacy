import { Body, Controller, Get, HttpCode, HttpException, Inject, Param, Post, Put, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsNumberString, IsObject, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateNested } from "class-validator";
import { CurrentUser, Perm, Public } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { RequiresFlag, RequiresFlagGuard } from "../../feature-flags/requires-flag.guard";
import { MarketplaceService, ORDER_CANCEL_CONSUMER } from "./marketplace.service";
import { CommissionRateService } from "../growth/commission-rate.service";
import { RequiresIntegrationGuard } from "../../tenancy/requires-integration.guard";
import { MarketplaceHmacGuard } from "./marketplace-hmac.guard";
import { resolveBranchId } from "../../common/branch-scope";
import { PrismaService } from "../../prisma/prisma.service";
import { InboxService } from "../../outbox/inbox.service";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";

class SettingDto {
  @IsBoolean() optedIn!: boolean;
  @IsOptional() @IsNumberString() deliveryRadiusKm?: string;
  @IsOptional() @IsObject() openingHours?: Record<string, string[]>;
  @IsOptional() @IsInt() @Min(0) prepMinutes?: number;
  @IsOptional() @IsInt() @Min(1) slaMinutes?: number;
  @IsOptional() @IsNumberString() latitude?: string;
  @IsOptional() @IsNumberString() longitude?: string;
}
class ClientDto { @IsOptional() @IsString() kiorexBaseUrl?: string; @IsOptional() @IsString() @MinLength(8) webhookSecret?: string; }
class AcceptLineDto { @IsString() lineId!: string; @IsInt() @Min(0) qtyAccepted!: number; }
class AcceptDto { @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => AcceptLineDto) lines?: AcceptLineDto[]; }
class OutForDeliveryDto { @IsOptional() @IsInt() @Min(1) @Max(1440) estimatedMinutes?: number; }
class RejectDto { @IsString() @MinLength(3) reason!: string; @IsOptional() @IsString() reasonCode?: string; }

/** Staff-facing order inbox (pharmacy.kiorex_orders: OFF => 403 FEATURE_DISABLED; data is never hidden or deleted). */
@ApiTags("kiorex-orders")
@ApiBearerAuth()
@UseGuards(RequiresFlagGuard, RequiresIntegrationGuard)
@RequiresFlag("pharmacy.kiorex_orders")
@Controller("kiorex-orders")
export class MarketplaceOrdersController {
  constructor(@Inject(MarketplaceService) private readonly svc: MarketplaceService, @Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Get() @Perm("orders.read")
  inbox(@CurrentUser() u: AuthUser, @Query() q: { branchId?: string; status?: string }) { return this.svc.inbox(u.orgId, { branchId: u.branchId ?? q.branchId, status: q.status }); }

  @Get("settings") @Perm("orders.read")
  settings(@CurrentUser() u: AuthUser) { return this.svc.listSettings(u.orgId); }

  @Put("settings/:branchId") @Perm("settings.write")
  put(@CurrentUser() u: AuthUser, @Param("branchId") branchId: string, @Body() d: SettingDto) { return this.svc.putSetting(u, branchId, d); }

  @Get("integration/clients") @Perm("settings.write")
  clients(@CurrentUser() u: AuthUser) { return this.svc.listClients(u.orgId); }

  @Post("integration/clients") @Perm("settings.write")
  createClient(@CurrentUser() u: AuthUser, @Body() d: ClientDto) { return this.svc.createClient(u, d); }

  @Get(":id") @Perm("orders.read")
  get(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.get(u.orgId, id); }

  @Post(":id/accept") @Perm("orders.respond", "dispense.create")
  accept(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: AcceptDto) { return this.svc.accept(u, id, d.lines); }

  @Post(":id/reject") @Perm("orders.respond")
  reject(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: RejectDto) { return this.svc.reject(u, id, d.reason, d.reasonCode); }

  @Post(":id/ready") @Perm("orders.respond")
  ready(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.markReady(u, id); }

  @Post(":id/out-for-delivery") @Perm("orders.respond")
  outForDelivery(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: OutForDeliveryDto) { return this.svc.markOutForDelivery(u, id, d); }

  @Post("jobs/expire-overdue") @Perm("orders.respond")
  expire(@CurrentUser() u: AuthUser) { return this.svc.expireOverdue(u.orgId); }
}

class IngestLineDto { @IsString() sku!: string; @IsInt() @Min(1) quantity!: number; @IsNumberString() unitPrice!: string; }
class CustomerDto { @IsOptional() @IsString() name?: string; @IsOptional() @IsString() phone?: string; @IsOptional() @IsString() address?: string; }
class SignedRxLineDto {
  @IsString() @MinLength(1) @MaxLength(300) name!: string;
  @IsOptional() @IsString() activeIngredient?: string; @IsOptional() @IsString() strength?: string; @IsOptional() @IsString() form?: string; @IsOptional() @IsString() route?: string;
  @IsOptional() @IsString() dose?: string; @IsOptional() @IsString() frequency?: string; @IsOptional() @IsInt() durationDays?: number;
  @IsOptional() @IsNumber() quantity?: number; @IsOptional() @IsString() quantityUnit?: string; @IsOptional() @IsInt() refills?: number;
  @IsOptional() @IsIn(["PRESCRIBER", "DERIVED", "UNSPECIFIED"]) quantitySource?: "PRESCRIBER" | "DERIVED" | "UNSPECIFIED";
}
class PrescriptionDto {
  @IsOptional() @IsString() patientRef?: string;
  @IsOptional() @IsString() recordRef?: string;
  @IsOptional() @IsString() verificationToken?: string;
  @IsOptional() @IsString() prescriberName?: string;
  @IsOptional() @IsString() prescriberLicenceNo?: string;
  @IsOptional() @IsString() issuedAt?: string;
  @IsOptional() @IsString() scanRef?: string;
  /** P0-6 (contracts 1.15.0): the signed prescription as the Kiorex vault holds it. */
  @IsOptional() @IsString() validUntil?: string;
  @IsOptional() @IsString() source?: string;
  @IsOptional() @IsObject() prescriber?: Record<string, unknown>;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => SignedRxLineDto) lines?: SignedRxLineDto[];
}
class DeliveryDto { @IsIn(["PICKUP", "DELIVERY"]) method!: "PICKUP" | "DELIVERY"; @IsOptional() @IsObject() address?: Record<string, unknown>; }
class PaymentDto { @IsOptional() @IsString() reference?: string; @IsOptional() @IsInt() totalMinor?: number; @IsOptional() @IsString() currency?: string; }
class IngestDto {
  @IsString() @MinLength(1) orderId!: string;
  @IsString() branchId!: string;
  @IsOptional() @IsString() patientRef?: string;
  @IsOptional() @ValidateNested() @Type(() => CustomerDto) customer?: CustomerDto;
  @IsOptional() @IsBoolean() prepaid?: boolean;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => IngestLineDto) lines!: IngestLineDto[];
  @IsOptional() @ValidateNested() @Type(() => DeliveryDto) delivery?: DeliveryDto;
  @IsOptional() @ValidateNested() @Type(() => PaymentDto) payment?: PaymentDto;
  @IsOptional() @ValidateNested() @Type(() => PrescriptionDto) prescription?: PrescriptionDto;
  /** GRW-P4-B2: validated leniently in the service (a malformed block is ignored, never a 400). */
  @IsOptional() @IsObject() acquisition?: Record<string, unknown>;
}
class QuoteItemDto { @IsString() sku!: string; @IsInt() @Min(1) @Max(50) qty!: number; }
class QuoteDeliveryDto { @IsOptional() @IsString() method?: string; }
class QuoteDto {
  @IsString() pharmacyId!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => QuoteItemDto) items!: QuoteItemDto[];
  @IsOptional() @ValidateNested() @Type(() => QuoteDeliveryDto) delivery?: QuoteDeliveryDto;
}
class RxValidateDto { @IsString() orderId!: string; @IsString() prescriptionRef!: string; @IsString() verificationToken!: string; @IsOptional() @IsString() patientRef?: string; }
class HandoffStateDto { @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @IsString({ each: true }) prescriptionIds!: string[]; }
class CancelDto { @IsOptional() @IsString() reason?: string; }

/** Kiorex -> pharmacy machine API at /marketplace/v1 (outside the /api/v1 prefix, like Kiorly's marketplace API). HMAC-authenticated; the client key addresses the tenant. Contract: kiorex-contracts openapi/kiorly-pharmacy.v1.openapi.json. */
@ApiTags("marketplace-v1")
@Public()
@UseGuards(MarketplaceHmacGuard, RequiresFlagGuard, RequiresIntegrationGuard)
@RequiresFlag("pharmacy.kiorex_orders")
@Controller("marketplace/v1")
export class MarketplaceMachineController {
  constructor(@Inject(MarketplaceService) private readonly svc: MarketplaceService, @Inject(CommissionRateService) private readonly rates: CommissionRateService, @Inject(InboxService) private readonly inbox: InboxService, @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService) {}

  /** COM-2 (additive, contracts 1.13.0): Kiorex reports this pharmacy's commission rate view; idempotent, newest version wins, a view addressed to another organisation is refused. */
  @Post("commission-rates") @HttpCode(200)
  commissionRate(@Req() req: { tenant: { id: string } }, @Body() d: Record<string, unknown>) { return this.rates.ingest(req.tenant.id, d); }

  @Get("pharmacies")
  pharmacies(@Req() req: { tenant: { id: string } }) { return this.svc.pharmacies(req.tenant.id); }

  @Get("catalogue")
  catalogue(@Req() req: { tenant: { id: string } }, @Query() q: { q?: string; pharmacyId?: string }) { return this.svc.catalogue(req.tenant.id, { q: q.q, branchId: q.pharmacyId }); }

  @Post("catalogue/quote") @HttpCode(200)
  quote(@Req() req: { tenant: { id: string } }, @Body() d: QuoteDto) { return this.svc.quote(req.tenant.id, d); }

  @Get("availability")
  availability(@Req() req: { tenant: { id: string } }) { return this.svc.availability(req.tenant.id); }

  @Post("orders")
  async order(@Req() req: { tenant: { id: string; marketCode?: string } }, @Body() d: IngestDto) {
    const shape = (r: { order: { externalOrderId: string; status: string; slaDueAt: Date | null }; replayed: boolean }) => ({ orderId: r.order.externalOrderId, status: r.order.status, slaDueAt: r.order.slaDueAt, replayed: r.replayed });
    if (!this.flags.evaluate("pharmacy.inbound_inbox", { orgId: req.tenant.id, market: req.tenant.marketCode }).enabled) return shape(await this.svc.ingest(req.tenant.id, d));
    // E46: record retry state and dead-letter transient failures; business rejections (4xx) pass through untouched
    const r = await this.inbox.run({ orgId: req.tenant.id, consumer: "kiorex.order", eventId: d.orderId, eventType: "OrderPlaced", payload: d }, () => this.svc.ingest(req.tenant.id, d), { passThrough: (e) => e instanceof HttpException });
    if (r.outcome === "APPLIED" || r.outcome === "DUPLICATE_IGNORED") return shape(r.value!);
    if (r.outcome === "DEAD_LETTERED") throw new HttpException({ statusCode: 409, code: "EVENT_DEAD_LETTERED", message: "This order event failed repeatedly and waits for an operator replay" }, 409);
    throw new HttpException({ statusCode: 503, code: "INBOX_RETRY_LATER", message: "Temporary failure; retry the same orderId", retryAfterMs: r.retryAfterMs }, 503);
  }

  @Post("prescriptions/validate") @HttpCode(200)
  validateRx(@Req() req: { tenant: { id: string } }, @Body() d: RxValidateDto) { return this.svc.validatePrescription(req.tenant.id, d); }

  /** eRx (patient changes pharmacy): read-only hand-off state per prescription id; Kiorex refuses the change when anything was dispensed. */
  @Post("erx/handoff-state") @HttpCode(200)
  erxHandoffState(@Req() req: { tenant: { id: string } }, @Body() d: HandoffStateDto) { return this.svc.erxHandoffState(req.tenant.id, d.prescriptionIds); }

  /**
   * E46 (G-P1-05): with `pharmacy.inbound_inbox` ON the cancel goes through the shared inbox runner like the order itself (consumer `kiorex.order.cancel`,
   * org-qualified key): a duplicate is answered from the inbox, a transient failure is retried and dead-lettered for the org-scoped audited replay,
   * a business answer (4xx, e.g. ALREADY_DISPENSED) passes through untouched. OFF = exactly as before (cancelByKiorex is idempotent on the order state).
   */
  @Post("orders/:orderId/cancel")
  async cancel(@Req() req: { tenant: { id: string; marketCode?: string } }, @Param("orderId") orderId: string, @Body() _d: CancelDto) {
    if (!this.flags.evaluate("pharmacy.inbound_inbox", { orgId: req.tenant.id, market: req.tenant.marketCode }).enabled) return this.svc.cancelByKiorex(req.tenant.id, orderId);
    const r = await this.inbox.run({ orgId: req.tenant.id, consumer: ORDER_CANCEL_CONSUMER, eventId: `${req.tenant.id}:${orderId}`, eventType: "OrderCancelled", payload: { orderId } }, () => this.svc.cancelByKiorex(req.tenant.id, orderId), { passThrough: (e) => e instanceof HttpException });
    if (r.outcome === "APPLIED") return r.value;
    if (r.outcome === "DUPLICATE_IGNORED") return { status: "CANCELLED", replayed: true };
    if (r.outcome === "DEAD_LETTERED") throw new HttpException({ statusCode: 409, code: "EVENT_DEAD_LETTERED", message: "This cancel failed repeatedly and waits for an operator replay" }, 409);
    throw new HttpException({ statusCode: 503, code: "INBOX_RETRY_LATER", message: "Temporary failure; retry the same cancel", retryAfterMs: r.retryAfterMs }, 503);
  }
}
