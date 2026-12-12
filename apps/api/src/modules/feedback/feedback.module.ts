import { Module } from "@nestjs/common";
import { FeedbackController, KiorlyRatingsController, KiorlySurveyResponsesController, PublicFeedbackController } from "./feedback.controller";
import { MarketplaceHmacGuard } from "../marketplace";
import { FeedbackService } from "./feedback.service";

@Module({ controllers: [FeedbackController, PublicFeedbackController, KiorlySurveyResponsesController, KiorlyRatingsController], providers: [FeedbackService, MarketplaceHmacGuard], exports: [FeedbackService] })
export class FeedbackModule {}
