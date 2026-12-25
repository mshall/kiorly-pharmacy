import { Body, Controller, Delete, Get, Header, Headers, Inject, Param, Patch, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumberString, IsObject, IsOptional, IsString, Min, MinLength, ValidateNested } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { ApprovalDto } from "../../auth/approval.service";
import { PosService } from "./pos.service";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import { receiptLangParam } from "./receipt-template";
import { SalesService } from "./sales.service";
import { ShiftsService } from "./shifts.service";
import { CustomersService } from "./customers.service";
import { PromotionsService, PROMO_KINDS } from "./promotions.service";
import { HeldCartsService } from "./held-carts.service";
import { CashService } from "./cash.service";
import { PayLinksService } from "./paylinks.service";
import { InsuranceTenderDto } from "../insurance";
import { UomService } from "../inventory/uom.service";
import { resolveBranchId, branchFilter } from "../../common/branch-scope";
import { PrismaService } from "../../prisma/prisma.service";
import { pageArgs } from "../../common/pagination";

const METHODS = ["CASH", "CARD", "INSTAPAY", "FAWRY", "WALLET", "CUSTOMER_CREDIT", "LOYALTY_POINTS", "INSURANCE"] as const;
class CartLineDto {
  @IsString() drugId!: string;
  @IsInt() @Min(1) quantity!: number;
  @IsOptional() @IsString() lotId?: string;
  @IsOptional() @IsNumberString() discount?: string;
  /** Sell in a pack unit defined for the drug (box, carton): quantity is converted to base units. */
  @IsOptional() @IsString() uom?: string;
}
class PaymentDto {
  @IsIn(METHODS) method!: (typeof METHODS)[number];
  @IsNumberString() amount!: string;
  @IsOptional() @IsString() walletRef?: string;
  @IsOptional() @ValidateNested() @Type(() => InsuranceTenderDto) insurance?: InsuranceTenderDto;
}
class CheckoutDto {
  @IsOptional() @IsString() branchId?: string;
  @IsString() @MinLength(8) idempotencyKey!: string;
  @IsOptional() @IsString() shiftId?: string;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => CartLineDto) lines!: CartLineDto[];
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => PaymentDto) payments!: PaymentDto[];
  @IsOptional() @IsString() customerAccountId?: string;
  @IsOptional() @IsString() patientId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(5) @IsString({ each: true }) couponCodes?: string[];
  @IsOptional() @ValidateNested() @Type(() => ApprovalDto) approval?: ApprovalDto;
}
class QuoteDto {
  @IsOptional() @IsString() branchId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(5) @IsString({ each: true }) couponCodes?: string[];
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => CartLineDto) lines!: CartLineDto[];
}
class SyncSaleDto {
  @IsString() @MinLength(8) idempotencyKey!: string;
  @IsDateString() clientCreatedAt!: string;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => CartLineDto) lines!: CartLineDto[];
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => PaymentDto) payments!: PaymentDto[];
  @IsOptional() @IsString() customerAccountId?: string;
}
class SyncDto {
  @IsOptional() @IsString() branchId?: string;
  @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => SyncSaleDto) sales!: SyncSaleDto[];
  /** Keys of sales this device discarded (W424): the answer says, per key, whether the server holds that final decision, so the device can drop its local tombstone. */
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) @MinLength(8, { each: true }) discardedKeys?: string[];
}
class DiscardFailedDto {
  @IsOptional() @IsString() branchId?: string;
  @IsString() @MinLength(8) idempotencyKey!: string;
  @IsString() @MinLength(3) reason!: string;
  @IsOptional() @ValidateNested() @Type(() => ApprovalDto) approval?: ApprovalDto;
}
class ResolveDto {
  @IsIn(["FORCE", "DISCARD"]) action!: "FORCE" | "DISCARD";
  @IsOptional() @ValidateNested() @Type(() => ApprovalDto) approval?: ApprovalDto;
}
class ReturnLineDto { @IsString() saleLineId!: string; @IsInt() @Min(1) quantity!: number; }
class ReturnDto {
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => ReturnLineDto) lines!: ReturnLineDto[];
  @IsString() @MinLength(3) reason!: string;
  @IsIn(METHODS.filter((m) => m !== "LOYALTY_POINTS" && m !== "INSURANCE")) refundMethod!: Exclude<(typeof METHODS)[number], "LOYALTY_POINTS" | "INSURANCE">;
  @IsOptional() @ValidateNested() @Type(() => ApprovalDto) approval?: ApprovalDto;
  /** E30: optional; a retry with the same key replays the first return (no second refund or restock). */
  @IsOptional() @IsString() @MinLength(8) idempotencyKey?: string;
}
class ExchangeDto {
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => ReturnLineDto) returnLines!: ReturnLineDto[];
  @IsString() @MinLength(3) reason!: string;
  @IsIn(METHODS.filter((m) => m !== "LOYALTY_POINTS" && m !== "INSURANCE")) refundMethod!: Exclude<(typeof METHODS)[number], "LOYALTY_POINTS" | "INSURANCE">;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => CartLineDto) newLines!: CartLineDto[];
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => PaymentDto) payments!: PaymentDto[];
  @IsString() @MinLength(8) idempotencyKey!: string;
  @IsOptional() @IsArray() @IsString({ each: true }) couponCodes?: string[];
  @IsOptional() @ValidateNested() @Type(() => ApprovalDto) approval?: ApprovalDto;
}
class HoldDto { @IsOptional() @IsString() branchId?: string; @IsOptional() @IsString() label?: string; @IsOptional() @IsString() patientId?: string; @IsObject() payload!: Record<string, unknown>; }
class CashDto { @IsOptional() @IsString() branchId?: string; @IsIn(["IN", "OUT"]) kind!: "IN" | "OUT"; @IsString() category!: string; @IsNumberString() amount!: string; @IsString() @MinLength(3) reason!: string; }
class PromoDto {
  @IsString() @MinLength(2) name!: string; @IsOptional() @IsString() nameAr?: string; @IsIn(PROMO_KINDS) kind!: (typeof PROMO_KINDS)[number];
  @IsOptional() @IsString() couponCode?: string; @IsOptional() @IsArray() @IsString({ each: true }) drugIds?: string[]; @IsObject() params!: Record<string, unknown>;
  @IsOptional() @IsDateString() startsAt?: string; @IsOptional() @IsDateString() endsAt?: string; @IsOptional() @IsNumberString() minSubtotal?: string; @IsOptional() @IsInt() @Min(1) maxUses?: number;
  @IsOptional() @IsInt() priority?: number; @IsOptional() @IsBoolean() stackable?: boolean; @IsOptional() @IsString() branchId?: string; @IsOptional() @IsBoolean() active?: boolean;
}
class PromoPatchDto {
  @IsOptional() @IsString() name?: string; @IsOptional() @IsString() nameAr?: string; @IsOptional() @IsIn(PROMO_KINDS) kind?: (typeof PROMO_KINDS)[number]; @IsOptional() @IsObject() params?: Record<string, unknown>; @IsOptional() @IsArray() @IsString({ each: true }) drugIds?: string[];
  @IsOptional() @IsDateString() endsAt?: string; @IsOptional() @IsNumberString() minSubtotal?: string; @IsOptional() @IsInt() maxUses?: number; @IsOptional() @IsInt() priority?: number; @IsOptional() @IsBoolean() stackable?: boolean; @IsOptional() @IsBoolean() active?: boolean;
}
class VoidDto { @IsString() @MinLength(3) reason!: string; @IsOptional() @ValidateNested() @Type(() => ApprovalDto) approval?: ApprovalDto; }
class OpenShiftDto { @IsOptional() @IsString() branchId?: string; @IsNumberString() openingFloat!: string; }
class CloseShiftDto { @IsNumberString() countedCash!: string; }
class CustomerDto { @IsString() @MinLength(2) displayName!: string; @IsOptional() @IsString() phone?: string; @IsNumberString() creditLimit!: string; }
class LimitDto { @IsNumberString() creditLimit!: string; }
class SendViaDto { @IsIn(["SMS", "EMAIL", "WHATSAPP"]) channel!: "SMS" | "EMAIL" | "WHATSAPP"; @IsOptional() @IsString() @MinLength(3) to?: string; }
class PayLinkDto { @IsOptional() @IsNumberString() amount?: string; @IsOptional() @IsInt() @Min(1) expiresInHours?: number; @IsOptional() @IsObject() @ValidateNested() @Type(() => SendViaDto) sendVia?: SendViaDto; }
class PayLinkRefundDto { @IsOptional() @IsNumberString() amount?: string; @IsOptional() @IsString() reason?: string; }
class ReceiptSendDto { @IsIn(["SMS", "EMAIL", "WHATSAPP"]) channel!: "SMS" | "EMAIL" | "WHATSAPP"; @IsOptional() @IsString() @MinLength(3) to?: string; }
class CustPayDto { @IsNumberString() amount!: string; @IsOptional() @IsString() branchId?: string; /** Gate D: optional; a retry with the same key posts nothing. */ @IsOptional() @IsString() @MinLength(8) idempotencyKey?: string; }

@ApiTags("pos")
@ApiBearerAuth()
@Controller("pos")
export class PosController {
  constructor(
    @Inject(PosService) private readonly pos: PosService,
    @Inject(SalesService) private readonly sales: SalesService,
    @Inject(ShiftsService) private readonly shifts: ShiftsService,
    @Inject(CustomersService) private readonly customers: CustomersService,
    @Inject(PromotionsService) private readonly promos: PromotionsService,
    @Inject(HeldCartsService) private readonly held: HeldCartsService,
    @Inject(CashService) private readonly cash: CashService,
    @Inject(PayLinksService) private readonly payLinks: PayLinksService,
    @Inject(UomService) private readonly uoms: UomService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService,
  ) {}

  /** Converts pack-unit lines (uom) to base units; the line discount stays as given. */
  private async expand(u: AuthUser, lines: CartLineDto[]) {
    return Promise.all(lines.map(async (l) => { const f = await this.uoms.factor(u.orgId, l.drugId, l.uom); return { drugId: l.drugId, lotId: l.lotId, discount: l.discount, quantity: l.quantity * f }; }));
  }

  @Get("lookup") @Perm("pos.sell")
  async lookup(@CurrentUser() u: AuthUser, @Query("code") code: string, @Query("branchId") branchId?: string) { return this.pos.lookup(u, await resolveBranchId(this.prisma, u, branchId), code); }

  @Post("cart/quote") @Perm("pos.sell")
  async quote(@CurrentUser() u: AuthUser, @Body() d: QuoteDto) { return this.pos.quote(u, await resolveBranchId(this.prisma, u, d.branchId), await this.expand(u, d.lines), d.couponCodes); }

  @Get("offline-bundle") @Perm("pos.sell")
  async bundle(@CurrentUser() u: AuthUser, @Query("branchId") branchId?: string) { return this.pos.offlineBundle(u, await resolveBranchId(this.prisma, u, branchId)); }

  @Post("sales") @Perm("pos.sell")
  async checkout(@CurrentUser() u: AuthUser, @Body() d: CheckoutDto) { return this.sales.checkout(u, { ...d, lines: await this.expand(u, d.lines), branchId: await resolveBranchId(this.prisma, u, d.branchId) }); }

  @Get("sales") @Perm("pos.sell")
  list(@CurrentUser() u: AuthUser, @Query() q: { branchId?: string; shiftId?: string; page?: string; pageSize?: string }) { const { skip, take } = pageArgs(q); return this.pos.listSales(u.orgId, { ...branchFilter(u, q.branchId), shiftId: q.shiftId, skip, take }); }

  @Get("sales/:id") @Perm("pos.sell")
  get(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.pos.getSale(u.orgId, id); }

  @Get("sales/:id/receipt") @Perm("pos.sell")
  receipt(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.pos.receipt(u.orgId, id); }

  @Get("sales/:id/receipt.html") @Header("Content-Type", "text/html; charset=utf-8") @Perm("pos.sell")
  receiptHtml(@CurrentUser() u: AuthUser, @Param("id") id: string, @Query("lang") lang?: string, @Query("format") format?: string) { return this.pos.receiptHtml(u.orgId, id, receiptLangParam(lang, (l) => this.flags.isEnabled(`pharmacy.i18n_${l}`, { orgId: u.orgId, market: u.market })), format === "a4" ? "a4" : format === "thermal" ? "thermal" : undefined); }

  @Post("sales/:id/returns") @Perm("pos.sell")
  ret(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: ReturnDto) { return this.pos.returnItems(u, id, d); }

  @Post("sales/:id/exchange") @Perm("pos.sell")
  exchange(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: ExchangeDto) { return this.pos.exchange(u, id, d); }

  @Post("sales/:id/void") @Perm("pos.sell")
  void(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: VoidDto) { return this.pos.voidSale(u, id, d.reason, d.approval); }

  @Post("sync") @Perm("pos.sell")
  async sync(@CurrentUser() u: AuthUser, @Body() d: SyncDto) {
    const results = await this.pos.sync(u, await resolveBranchId(this.prisma, u, d.branchId), d.sales);
    return d.discardedKeys?.length ? { results, discardAcks: await this.pos.acknowledgeDiscards(u.orgId, d.discardedKeys) } : { results };
  }

  /** W424: the till could not get this offline sale accepted (a 4xx). A manager's approval makes the discard final on the server; a later replay of the key is never applied. */
  @Post("sync/discard-failed") @Perm("pos.sell")
  async discardFailed(@CurrentUser() u: AuthUser, @Body() d: DiscardFailedDto) { return this.pos.discardFailedSale(u, await resolveBranchId(this.prisma, u, d.branchId), d.idempotencyKey, d.reason, d.approval); }

  @Get("sync/conflicts") @Perm("pos.refund_approve")
  conflicts(@CurrentUser() u: AuthUser) { return this.pos.conflicts(u.orgId); }

  @Post("sync/conflicts/:id/resolve") @Perm("pos.refund_approve")
  resolve(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: ResolveDto) { return this.pos.resolveConflict(u, id, d.action, d.approval); }

  // shifts
  @Post("shifts/open") @Perm("pos.shift")
  async open(@CurrentUser() u: AuthUser, @Body() d: OpenShiftDto) { return this.shifts.open(u, await resolveBranchId(this.prisma, u, d.branchId), d.openingFloat); }
  @Get("shifts/current") @Perm("pos.sell")
  async current(@CurrentUser() u: AuthUser, @Query("branchId") branchId?: string) { return (await this.shifts.current(u.orgId, await resolveBranchId(this.prisma, u, branchId))) ?? null; }
  @Get("shifts") @Perm("pos.shift")
  shiftList(@CurrentUser() u: AuthUser, @Query("branchId") branchId?: string) { return this.shifts.list(u.orgId, branchFilter(u, branchId).branchId); }
  @Get("shifts/:id/x-report") @Perm("pos.shift")
  x(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.shifts.zReport(u.orgId, id); }
  @Get("shifts/:id/z-report") @Perm("pos.shift")
  z(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.shifts.zReport(u.orgId, id); }
  @Post("shifts/:id/close") @Perm("pos.shift")
  close(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: CloseShiftDto) { return this.shifts.close(u, id, d.countedCash); }

  // customers (credit)
  @Get("customers") @Perm("customer.credit")
  custList(@CurrentUser() u: AuthUser, @Query("q") q?: string) { return this.customers.list(u.orgId, q); }
  @Post("customers") @Perm("customer.credit")
  custCreate(@CurrentUser() u: AuthUser, @Body() d: CustomerDto) { return this.customers.create(u, d); }
  @Get("customers/:id") @Perm("customer.credit")
  custGet(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.customers.get(u.orgId, id); }
  @Post("customers/:id/limit") @Perm("pos.refund_approve")
  custLimit(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: LimitDto) { return this.customers.setLimit(u, id, d.creditLimit); }
  @Post("customers/:id/pay-link") @Perm("customer.credit")
  payLink(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: PayLinkDto, @Headers("idempotency-key") key?: string) { return this.payLinks.create(u, id, d, key); }
  @Get("customers/:id/pay-links") @Perm("customer.credit")
  payLinksFor(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.payLinks.list(u.orgId, id); }
  @Post("pay-links/:id/refund") @Perm("pos.refund_approve")
  refundPayLink(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: PayLinkRefundDto) { return this.payLinks.refund(u, id, d); }
  @Post("sales/:id/receipt/send") @Perm("pos.sell")
  sendReceipt(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: ReceiptSendDto) { return this.payLinks.sendReceipt(u, id, d); }
  @Post("customers/:id/payments") @Perm("customer.credit")
  async custPay(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: CustPayDto) { return this.customers.pay(u, id, d.amount, await resolveBranchId(this.prisma, u, d.branchId), d.idempotencyKey); }

  // ---- held carts
  @Post("held") @Perm("pos.sell")
  async hold(@CurrentUser() u: AuthUser, @Body() d: HoldDto) { return this.held.hold(u, await resolveBranchId(this.prisma, u, d.branchId), { label: d.label, patientId: d.patientId, payload: d.payload as never }); }
  @Get("held") @Perm("pos.sell")
  async heldList(@CurrentUser() u: AuthUser, @Query("branchId") branchId?: string) { return this.held.list(u.orgId, await resolveBranchId(this.prisma, u, branchId)); }
  @Post("held/:id/resume") @Perm("pos.sell")
  resume(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.held.resume(u, id); }
  @Delete("held/:id") @Perm("pos.sell")
  discard(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.held.discard(u, id); }

  // ---- cash drawer
  @Post("cash-movements") @Perm("pos.cash_drawer")
  async cashMove(@CurrentUser() u: AuthUser, @Body() d: CashDto) { return this.cash.record(u, await resolveBranchId(this.prisma, u, d.branchId), d); }
  @Get("cash-movements") @Perm("pos.cash_drawer")
  cashList(@CurrentUser() u: AuthUser, @Query() q: { shiftId?: string; branchId?: string }) { return this.cash.list(u.orgId, { shiftId: q.shiftId, ...branchFilter(u, q.branchId) }); }

  // ---- promotions & coupons
  @Get("promotions") @Perm("pos.sell")
  promoList(@CurrentUser() u: AuthUser, @Query() q: { active?: string; q?: string }) { return this.promos.list(u.orgId, { active: q.active === undefined ? undefined : q.active === "true", q: q.q }); }
  @Post("promotions") @Perm("promo.manage")
  promoCreate(@CurrentUser() u: AuthUser, @Body() d: PromoDto) { return this.promos.create(u, d); }
  @Patch("promotions/:id") @Perm("promo.manage")
  promoUpdate(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: PromoPatchDto) { return this.promos.update(u, id, d); }
}
