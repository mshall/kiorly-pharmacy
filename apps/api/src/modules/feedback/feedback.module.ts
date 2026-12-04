import { Module } from "@nestjs/common";
import { FeedbackController, KiorexSurveyResponsesController, PublicFeedbackController } from "./feedback.controller";
import { MarketplaceHmacGuard } from "../marketplace";
import { FeedbackService } from "./feedback.service";

@Module({ controllers: [FeedbackController, PublicFeedbackController, KiorexSurveyResponsesController], providers: [FeedbackService, MarketplaceHmacGuard], exports: [FeedbackService] })
export class FeedbackModule {}
