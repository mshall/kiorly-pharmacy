import { Module } from "@nestjs/common";
import { FeedbackController, KiorexRatingsController, KiorexSurveyResponsesController, PublicFeedbackController } from "./feedback.controller";
import { MarketplaceHmacGuard } from "../marketplace";
import { FeedbackService } from "./feedback.service";

@Module({ controllers: [FeedbackController, PublicFeedbackController, KiorexSurveyResponsesController, KiorexRatingsController], providers: [FeedbackService, MarketplaceHmacGuard], exports: [FeedbackService] })
export class FeedbackModule {}
