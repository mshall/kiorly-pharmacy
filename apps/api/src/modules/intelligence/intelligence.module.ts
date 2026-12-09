import { Module } from "@nestjs/common";
import { PoMatchService } from "../purchasing/po-match.service";
import { IntelligenceController } from "./intelligence.controller";
import { FiController } from "./fi.controller";
import { FiStoreService } from "./fi-store";
import { PharmacyFiAdapter } from "./fi.adapter";
import { MetricsService } from "./metrics.service";
import { ActionsService } from "./actions.service";
import { ForecastEvaluationService } from "./forecast-eval.service";

/** V4.2 read models and the shared Financial Intelligence adapter. Reads other contexts' tables; writes only fi_action, fi_action_event and audit rows. */
@Module({ controllers: [IntelligenceController, FiController], providers: [MetricsService, ActionsService, ForecastEvaluationService, PoMatchService, FiStoreService, PharmacyFiAdapter] })
export class IntelligenceModule {}
