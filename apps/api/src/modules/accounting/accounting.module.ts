import { Module } from "@nestjs/common";
import { AccountingController } from "./accounting.controller";
import { AccountingService } from "./accounting.service";
import { AccountingPeriodController } from "./period.controller";
import { AccountingPeriodService } from "./period.service";

@Module({ controllers: [AccountingController, AccountingPeriodController], providers: [AccountingService, AccountingPeriodService] })
export class AccountingModule {}
