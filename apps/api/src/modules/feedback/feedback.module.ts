import { Module } from "@nestjs/common";
import { FeedbackController, MarketplaceRatingsController, MarketplaceSurveyResponsesController, PublicFeedbackController } from "./feedback.controller";
import { MarketplaceHmacGuard } from "../marketplace";
import { FeedbackService } from "./feedback.service";

@Module({ controllers: [FeedbackController, PublicFeedbackController, MarketplaceSurveyResponsesController, MarketplaceRatingsController], providers: [FeedbackService, MarketplaceHmacGuard], exports: [FeedbackService] })
export class FeedbackModule {}
