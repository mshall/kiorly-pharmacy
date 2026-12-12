import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req, UnauthorizedException, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from "class-validator";
import { verifyWebhook, WEBHOOK_HEADERS } from "@kiorly/contracts";
import { CurrentUser, Perm, Public } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { Gated, RequiresFlag, RequiresFlagGuard } from "../../feature-flags/requires-flag.guard";
import { PrismaService } from "../../prisma/prisma.service";
import { open } from "../../common/secret-box";
import { DomainError } from "../../common/errors";
import { CareService } from "./care.service";
import { RefillRequestsService } from "./refill-requests.service";
import { ServiceRecordsService } from "./services.service";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
class ItemDto { @IsString() drugId!: string; @IsNumber() @Min(0.01) @Max(100) dailyUnits!: number }
class PlanDto { @IsString() patientId!: string; @IsOptional() @IsString() branchId?: string; @IsOptional() @IsInt() @Min(7) @Max(120) cycleDays?: number; @Matches(DATE) firstSyncOn!: string; @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ItemDto) items!: ItemDto[] }
class OutcomeDto { @IsString() subjectRef!: string; @Matches(DATE) dueOn!: string; @IsIn(["BOOKED", "DECLINED", "NO_RESPONSE", "UNREACHABLE"]) outcome!: "BOOKED" }
class RefillDto { @IsString() patientId!: string; @IsIn(["PHONE", "COUNTER"]) source!: "PHONE" | "COUNTER"; @IsOptional() @IsString() prescriptionId?: string; @IsOptional() @IsString() @MaxLength(300) note?: string }
class MoveDto { @IsIn(["PREPARING", "READY", "COLLECTED", "CANCELLED"]) to!: string }

/** P03 medication sync (pharmacy.med_sync). */
@ApiTags("care") @ApiBearerAuth()
@Gated("pharmacy.med_sync")
@Controller("med-sync")
export class MedSyncController {
  constructor(@Inject(CareService) private readonly svc: CareService) {}
  @Get("plans") @Perm("customer.read") plans(@CurrentUser() u: AuthUser) { return this.svc.plans(u); }
  @Post("plans") @Perm("rx.refill") @ApiOperation({ summary: "Sync a customer's chronic medicines to one collection date" }) create(@CurrentUser() u: AuthUser, @Body() d: PlanDto) { return this.svc.createPlan(u, d); }
  @Get("plans/:id") @Perm("customer.read") plan(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.plan(u, id); }
  @Post("plans/:id/collected") @HttpCode(200) @Perm("rx.refill") collected(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.collected(u, id); }
  @Post("plans/:id/stop") @HttpCode(200) @Perm("rx.refill") stop(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.stop(u, id); }
  @Get("adherence") @Perm("customer.read") @ApiOperation({ summary: "Plan medicines below 80% of days covered (180 days)" }) adherence(@CurrentUser() u: AuthUser) { return this.svc.adherence(u); }
}

/** S07 follow-up reminders (pharmacy.followup_reminders). */
@ApiTags("care") @ApiBearerAuth()
@Gated("pharmacy.followup_reminders")
@Controller("followups")
export class FollowupsController {
  constructor(@Inject(CareService) private readonly svc: CareService) {}
  @Get("due") @Perm("customer.read") due(@CurrentUser() u: AuthUser) { return this.svc.dueList(u); }
  @Post("run") @HttpCode(200) @Perm("rx.refill") run(@CurrentUser() u: AuthUser) { return this.svc.runReminders(u.orgId, u.userId); }
  @Post("outcomes") @HttpCode(200) @Perm("customer.write") outcome(@CurrentUser() u: AuthUser, @Body() d: OutcomeDto) { return this.svc.outcome(u, d); }
  @Get("stats") @Perm("reports.read") stats(@CurrentUser() u: AuthUser) { return this.svc.stats(u); }
}

/** P04 refill requests (pharmacy.refill_requests). */
@ApiTags("care") @ApiBearerAuth()
@Gated("pharmacy.refill_requests")
@Controller("refill-requests")
export class RefillRequestsController {
  constructor(@Inject(RefillRequestsService) private readonly svc: RefillRequestsService) {}
  @Get() @Perm("rx.read") list(@CurrentUser() u: AuthUser, @Query("status") status?: string) { return this.svc.list(u, status); }
  @Post() @Perm("customer.write") create(@CurrentUser() u: AuthUser, @Body() d: RefillDto) { return this.svc.create(u, d); }
  @Post(":id/move") @HttpCode(200) @Perm("rx.refill") move(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: MoveDto) { return this.svc.move(u, id, d.to); }
}

/** P04 inbound from Kiorly: patient-app refill requests and WhatsApp replies routed by the hub (kiorex.comms_ingress is OFF on the platform until enabled). */
@ApiTags("care")
@Controller("integration/v1/refill-requests")
export class RefillRequestsIngressController {
  constructor(@Inject(RefillRequestsService) private readonly svc: RefillRequestsService, @Inject(PrismaService) private readonly prisma: PrismaService) {}
  @Public() @Post() @HttpCode(202) @UseGuards(RequiresFlagGuard) @RequiresFlag("pharmacy.module")
  async receive(@Req() req: { rawBody?: Buffer; body: Record<string, unknown> }, @Headers() h: Record<string, string>) {
    const key = h[WEBHOOK_HEADERS.clientKey.toLowerCase()];
    const client = key ? await this.prisma.integrationClient.findUnique({ where: { key } }) : null;
    if (!client || !client.active || !client.webhookSecretEnc) throw new UnauthorizedException({ statusCode: 401, code: "INVALID_CLIENT", message: "unknown client key" });
    const v = verifyWebhook({ secret: open(client.webhookSecretEnc), body: req.rawBody ?? Buffer.from(JSON.stringify(req.body)), timestamp: h["x-kiorly-timestamp"], signature: h["x-kiorly-signature"] });
    if (!v.ok) throw new UnauthorizedException({ statusCode: 401, code: "BAD_SIGNATURE", message: v.reason });
    const b = req.body as { eventId?: string; source?: string; passportRef?: string; phone?: string; text?: string };
    if (!b.eventId || (b.source !== "PATIENT_APP" && b.source !== "WHATSAPP_REPLY")) throw new DomainError("VALIDATION_FAILED", "eventId and source (PATIENT_APP or WHATSAPP_REPLY) are required", 400);
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: client.orgId }, select: { id: true } });
    return this.svc.inbound(t.id, { eventId: String(b.eventId), source: b.source, passportRef: b.passportRef, phone: b.phone, text: typeof b.text === "string" ? b.text : undefined });
  }
}

class ServiceDto { @IsString() patientId!: string; @IsOptional() @IsString() branchId?: string; @IsIn(["MEDICATION_REVIEW", "BLOOD_PRESSURE", "GLUCOSE", "COUNSELLING"]) kind!: "GLUCOSE"; @IsObject() values!: Record<string, unknown>; @IsOptional() @IsString() @MaxLength(2000) notes?: string; @IsOptional() @Matches(DATE) followUpOn?: string }

/** P05 clinical service records (pharmacy.clinical_services). */
@ApiTags("care") @ApiBearerAuth()
@Gated("pharmacy.clinical_services")
@Controller("services")
export class ServiceRecordsController {
  constructor(@Inject(ServiceRecordsService) private readonly svc: ServiceRecordsService) {}
  @Get() @Perm("customer.read") list(@CurrentUser() u: AuthUser, @Query("patientId") patientId?: string, @Query("kind") kind?: string) { return this.svc.list(u, { patientId, kind }); }
  @Post() @Perm("rx.validate") @ApiOperation({ summary: "Record a medication review, blood pressure, glucose or counselling (licensed pharmacist; values checked for plausibility only)" }) create(@CurrentUser() u: AuthUser, @Body() d: ServiceDto) { return this.svc.create(u, d); }
}
