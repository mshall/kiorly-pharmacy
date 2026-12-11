import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import { CurrentUser, Perm, Public } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { Gated, RequiresFlag, RequiresFlagGuard } from "../../feature-flags/requires-flag.guard";
import { DomainError } from "../../common/errors";
import { MarketplaceHmacGuard } from "../marketplace";
import { FeedbackService } from "./feedback.service";

class DirectDto { @IsString() patientId!: string; @IsString() @MinLength(3) @MaxLength(1000) summary!: string; @IsOptional() @IsString() saleId?: string }
class MoveDto { @IsIn(["ACKNOWLEDGED", "RESOLVED", "CLOSED", "OPEN"]) to!: string; @IsOptional() @IsString() @MaxLength(1000) note?: string }

/** S08 feedback and complaints (pharmacy.feedback). */
@ApiTags("feedback") @ApiBearerAuth()
@Gated("pharmacy.feedback")
@Controller("feedback")
export class FeedbackController {
  constructor(@Inject(FeedbackService) private readonly svc: FeedbackService) {}
  @Get("summary") @Perm("reports.read") summary(@CurrentUser() u: AuthUser, @Query("days") days?: string) { return this.svc.summary(u, Math.min(Math.max(Number(days) || 90, 7), 365)); }
  @Post("invite") @HttpCode(200) @Perm("customer.write") invite(@CurrentUser() u: AuthUser) { return this.svc.inviteRecent(u.orgId); }
  @Get("public-ratings") @Perm("reports.read") publicRatings(@CurrentUser() u: AuthUser) { return this.svc.publicRatings(u); }
  @Get("complaints") @Perm("customer.read") tickets(@CurrentUser() u: AuthUser, @Query("state") state?: string) { return this.svc.tickets(u, state); }
  @Post("complaints") @Perm("customer.write") direct(@CurrentUser() u: AuthUser, @Body() d: DirectDto) { return this.svc.direct(u, d); }
  @Post("complaints/:id/move") @HttpCode(200) @Perm("customer.write") move(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: MoveDto) { return this.svc.move(u, id, d.to, d.note); }
}

/** S08 retired public page: answers are given on the shared Kiorex review page now; old links answer 410 so nothing is collected twice. */
@ApiTags("feedback")
@Controller("public/feedback")
export class PublicFeedbackController {
  @Public() @Get(":token") gone(@Param("token") _token: string) { return moved(); }
  @Public() @Post(":token") goneToo(@Param("token") _token: string) { return moved(); }
}
const moved = () => { throw new DomainError("FEEDBACK_MOVED", "Ratings are given on the Kiorex review page; this link is no longer used", 410); };

/**
 * S08: the answer a patient gave on the shared Kiorex survey/review page (contracts 1.63.0, verticals 0.3.0). Signed like the marketplace API with this
 * organisation's integration client; X-Kiorly-Org-Ref must be the same organisation. Unknown extra fields (star dimensions, additive) are accepted.
 */
@ApiTags("feedback")
@Controller("vertical/v1/surveys")
export class MarketplaceSurveyResponsesController {
  constructor(@Inject(FeedbackService) private readonly svc: FeedbackService) {}
  @Public() @Post(":surveyRef/responses") @HttpCode(200) @UseGuards(MarketplaceHmacGuard, RequiresFlagGuard) @RequiresFlag("pharmacy.feedback")
  respond(@Param("surveyRef") surveyRef: string, @Req() req: { tenant?: { id: string }; body: Record<string, unknown> }, @Headers("x-kiorly-org-ref") orgRef?: string) {
    if (!req.tenant || !orgRef || orgRef !== req.tenant.id) throw new DomainError("NOT_FOUND", "Survey not found", 404);
    return this.svc.receiveKiorexResponse(req.tenant.id, surveyRef.slice(0, 64), (req.body ?? {}) as Record<string, unknown>);
  }
}

/** S08: the provider's public Kiorex rating (ProviderRatingUpdated, contracts 1.67.0), signed like the marketplace API; X-Kiorly-Org-Ref must match. */
@ApiTags("feedback")
@Controller("vertical/v1/ratings")
export class MarketplaceRatingsController {
  constructor(@Inject(FeedbackService) private readonly svc: FeedbackService) {}
  @Public() @Post() @HttpCode(200) @UseGuards(MarketplaceHmacGuard, RequiresFlagGuard) @RequiresFlag("pharmacy.feedback")
  receive(@Req() req: { tenant?: { id: string }; body: Record<string, unknown> }, @Headers("x-kiorly-org-ref") orgRef?: string) {
    if (!req.tenant || !orgRef || orgRef !== req.tenant.id) throw new DomainError("NOT_FOUND", "Organisation not found", 404);
    return this.svc.receiveRating(req.tenant.id, (req.body ?? {}) as Record<string, unknown>);
  }
}
