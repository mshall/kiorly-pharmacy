import { Module } from "@nestjs/common";
import { SuppliersModule } from "../suppliers/suppliers.module";
import { WorkflowAutomationController } from "./workflow-automation.controller";
import { WorkflowAutomationService } from "./workflow-automation.service";

@Module({ imports: [SuppliersModule], controllers: [WorkflowAutomationController], providers: [WorkflowAutomationService], exports: [WorkflowAutomationService] })
export class WorkflowAutomationModule {}
