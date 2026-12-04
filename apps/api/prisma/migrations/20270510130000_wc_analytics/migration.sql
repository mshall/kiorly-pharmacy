-- S09 analytics: scheduled report e-mails (vertical world-class wave 2). Additive.
CREATE TABLE "ReportSchedule" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "frequency" TEXT NOT NULL, "recipients" TEXT[], "locale" TEXT NOT NULL DEFAULT 'ar', "active" BOOLEAN NOT NULL DEFAULT true, "nextRunAt" TIMESTAMP(3) NOT NULL, "lastRunAt" TIMESTAMP(3), "createdBy" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReportSchedule_pkey" PRIMARY KEY ("id"), CONSTRAINT "ReportSchedule_frequency_check" CHECK ("frequency" IN ('WEEKLY', 'MONTHLY')), CONSTRAINT "ReportSchedule_recipients" CHECK (cardinality("recipients") BETWEEN 1 AND 10));
CREATE INDEX "ReportSchedule_active_nextRunAt_idx" ON "ReportSchedule"("active", "nextRunAt");
CREATE INDEX "ReportSchedule_orgId_idx" ON "ReportSchedule"("orgId");
