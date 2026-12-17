import { Module } from "@nestjs/common";
import { AuthModule } from "./auth/auth.module";
import { ApprovalModule } from "./auth/approval.module";
import { AuditModule } from "./audit/audit.module";
import { OutboxModule } from "./outbox/outbox.module";
import { CommsHubModule } from "./providers/comms/comms-hub.module";
import { LayeredConfigModule } from "./modules/config/config.module";
import { ObservabilityModule } from "./modules/observability/observability.module";
import { KernelAdapterModule } from "./kernel-adapter/kernel-adapter.module";
import { PlatformModule } from "./platform/platform.module";
import { HooksModule } from "./common/hooks.module";
import { FeatureFlagsModule } from "./feature-flags/feature-flags.module";
import { HealthModule } from "./health/health.module";
import { PrismaModule } from "./prisma/prisma.module";
import { TenancyModule } from "./tenancy/tenancy.module";
import { CatalogueModule } from "./modules/catalogue/catalogue.module";
import { InventoryModule } from "./modules/inventory/inventory.module";
import { IntelligenceModule } from "./modules/intelligence/intelligence.module";
import { PrescriptionsModule } from "./modules/prescriptions/prescriptions.module";
import { DispensingModule } from "./modules/dispensing/dispensing.module";
import { PosModule } from "./modules/pos/pos.module";
import { SuppliersModule } from "./modules/suppliers/suppliers.module";
import { MarketplaceModule } from "./modules/marketplace/marketplace.module";
import { ForecastingModule } from "./modules/forecasting/forecasting.module";
import { ProfitCenterModule } from "./modules/profit-center/profit-center.module";
import { ClaimsModule } from "./modules/claims/claims.module";
import { ReportsModule } from "./modules/reports/reports.module";
import { DashboardModule } from "./modules/dashboard/dashboard.module";
import { WebhooksModule } from "./webhooks/kiorly-webhook.controller";
import { JobsModule } from "./jobs/jobs.module";
import { WorkflowAutomationModule } from "./modules/workflow-automation/workflow-automation.module";
import { CustomersModule } from "./modules/customers/customers.module";
import { PatientIdentityModule } from "./modules/customers/patient-identity.module";
import { ClinicalModule } from "./modules/clinical/clinical.module";
import { ControlledModule } from "./modules/controlled/controlled.module";
import { PurchasingModule } from "./modules/purchasing/purchasing.module";
import { FinanceModule } from "./modules/finance/finance.module";
import { AdminModule } from "./modules/admin/admin.module";
import { MobileModule } from "./modules/mobile/mobile.module";
import { ProvidersModule } from "./providers/providers.module";
import { ProviderHostModule } from "./providers/host/provider-host.module";
import { SetupModule } from "./modules/setup/setup.module";
import { GrowthModule } from "./modules/growth/growth.module";
import { SubscriptionModule } from "./subscription/subscription.module";
import { PlanPricesModule } from "./plan-prices/plan-prices.module";
import { SerialsModule } from "./modules/serials/serials.module";
import { DeliveryModule } from "./modules/delivery/delivery.module";
import { InsuranceModule } from "./modules/insurance/insurance.module";
import { FormsModule } from "./modules/forms/forms.module";
import { AnalyticsModule } from "./modules/analytics/analytics.module";
import { WcJobsModule } from "./jobs/wc-jobs.module";
import { CredentialsModule } from "./modules/credentials/credentials.module";
import { DocumentsModule } from "./modules/documents/documents.module";
import { PrivacyModule } from "./modules/privacy/privacy.module";
import { CareModule } from "./modules/care/care.module";
import { FeedbackModule } from "./modules/feedback/feedback.module";
import { AccountingModule } from "./modules/accounting/accounting.module";
import { ReconciliationModule } from "./modules/reconciliation/reconciliation.module";
import { StorefrontModule } from "./modules/storefront/storefront.module";
import { PassportPortalModule } from "./modules/passport-portal/passport-portal.module";

@Module({
  imports: [
    PrismaModule, HooksModule, AuditModule, OutboxModule, CommsHubModule, ObservabilityModule, LayeredConfigModule, KernelAdapterModule, PlatformModule, FeatureFlagsModule, AuthModule, MobileModule, ApprovalModule, HealthModule, TenancyModule,
    CatalogueModule, InventoryModule, PrescriptionsModule, DispensingModule, PosModule, SuppliersModule, MarketplaceModule, ForecastingModule, ClaimsModule, ReportsModule, DashboardModule, WebhooksModule, JobsModule, WorkflowAutomationModule, CustomersModule, PatientIdentityModule, ClinicalModule, ControlledModule, PurchasingModule, FinanceModule, AdminModule, ProvidersModule, ProviderHostModule, SetupModule, GrowthModule, SubscriptionModule, PlanPricesModule, SerialsModule, DeliveryModule, InsuranceModule, FormsModule, AnalyticsModule, WcJobsModule, CredentialsModule, DocumentsModule, PrivacyModule, CareModule, FeedbackModule, AccountingModule, StorefrontModule, PassportPortalModule, ReconciliationModule, IntelligenceModule, ProfitCenterModule,
  ],
})
export class AppModule {}
