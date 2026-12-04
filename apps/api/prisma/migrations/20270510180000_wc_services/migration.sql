-- P05 pharmacy clinical service records (vertical world-class wave 2). Additive.
CREATE TABLE "ServiceRecord" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "branchId" TEXT NOT NULL, "patientId" TEXT NOT NULL, "kind" TEXT NOT NULL, "values" JSONB NOT NULL DEFAULT '{}', "notes" TEXT, "followUpOn" DATE, "recordedBy" TEXT NOT NULL, "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ServiceRecord_pkey" PRIMARY KEY ("id"), CONSTRAINT "ServiceRecord_kind_check" CHECK ("kind" IN ('MEDICATION_REVIEW', 'BLOOD_PRESSURE', 'GLUCOSE', 'COUNSELLING')));
CREATE INDEX "ServiceRecord_orgId_patientId_recordedAt_idx" ON "ServiceRecord"("orgId", "patientId", "recordedAt");
