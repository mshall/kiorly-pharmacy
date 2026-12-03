import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import { CurrentUser, Perm, Public } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { RequiresEntitlement, RequiresEntitlementGuard } from "../../kernel-adapter/requires-entitlement.guard";
import { SupplierLinkService } from "./supplier-link.service";

class IssueLinkDto { @IsOptional() @IsIn(["WHATSAPP", "EMAIL"]) via?: "WHATSAPP" | "EMAIL"; }
class RevokeLinkDto { @IsString() @MinLength(3) @MaxLength(200) reason!: string; }
class DecisionDto { @IsIn(["APPROVE", "REJECT"]) decision!: "APPROVE" | "REJECT"; @IsOptional() @IsString() @MaxLength(500) reason?: string; }

/** Buyer side of the supplier order link (contracts 1.43.0, flag pharmacy.supplier_order_link). */
@ApiTags("suppliers")
@ApiBearerAuth()
@Controller("purchase-orders")
export class SupplierLinkController {
  constructor(@Inject(SupplierLinkService) private readonly links: SupplierLinkService) {}

  @Get(":id/supplier-link") @UseGuards(RequiresEntitlementGuard) @RequiresEntitlement("purchasing") @Perm("supplier.read")
  status(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.links.status(u.orgId, id); }
  /** Issue, or reissue (the previous link answers LINK_REVOKED from now on), and send it to the supplier. */
  @Post(":id/supplier-link") @UseGuards(RequiresEntitlementGuard) @RequiresEntitlement("purchasing") @Perm("po.write")
  issue(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: IssueLinkDto) { return this.links.issue(u, id, d.via, { reissue: true }); }
  @Post(":id/supplier-link/revoke") @HttpCode(200) @UseGuards(RequiresEntitlementGuard) @RequiresEntitlement("purchasing") @Perm("po.write")
  revoke(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: RevokeLinkDto) { return this.links.revoke(u, id, d.reason); }
  /** A change proposal is approved or rejected by someone allowed to approve purchase orders. */
  @Post("supplier-responses/:responseId/decision") @HttpCode(200) @UseGuards(RequiresEntitlementGuard) @RequiresEntitlement("purchasing") @Perm("po.approve")
  decide(@CurrentUser() u: AuthUser, @Param("responseId") id: string, @Body() d: DecisionDto) { return this.links.decide(u, id, d.decision, d.reason); }
}

/**
 * Supplier side (contracts 1.43.0 openapi/kiorly-supplier-order-link.v1.openapi.json): no session, the signed token is the only credential.
 * Responses are never cached and never leak the URL to another site (the token is in the path).
 */
@ApiTags("public")
@Public()
@Controller("public/supplier-orders")
export class SupplierLinkPublicController {
  constructor(@Inject(SupplierLinkService) private readonly links: SupplierLinkService) {}

  @Get(":token") @Header("Cache-Control", "no-store") @Header("Referrer-Policy", "no-referrer")
  view(@Param("token") token: string) { return this.links.view(token); }

  @Post(":token/responses") @HttpCode(200) @Header("Cache-Control", "no-store") @Header("Referrer-Policy", "no-referrer")
  respond(@Param("token") token: string, @Body() body: unknown) { return this.links.respond(token, body); }
}
