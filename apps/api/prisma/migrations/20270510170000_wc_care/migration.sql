-- P03 medication sync, S07 follow-up reminders, P04 refill requests (vertical world-class wave 2). Additive.
CREATE TABLE "MedSyncPlan" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "branchId" TEXT NOT NULL, "patientId" TEXT NOT NULL, "cycleDays" INTEGER NOT NULL DEFAULT 30, "nextSyncOn" DATE NOT NULL, "lastSyncOn" DATE, "active" BOOLEAN NOT NULL DEFAULT true, "createdBy" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MedSyncPlan_pkey" PRIMARY KEY ("id"), CONSTRAINT "MedSyncPlan_cycle" CHECK ("cycleDays" BETWEEN 7 AND 120));
CREATE UNIQUE INDEX "MedSyncPlan_orgId_patientId_key" ON "MedSyncPlan"("orgId", "patientId");
CREATE INDEX "MedSyncPlan_orgId_nextSyncOn_idx" ON "MedSyncPlan"("orgId", "nextSyncOn");
CREATE TABLE "MedSyncItem" ("id" TEXT NOT NULL, "planId" TEXT NOT NULL, "drugId" TEXT NOT NULL, "dailyUnits" DECIMAL(8,2) NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MedSyncItem_pkey" PRIMARY KEY ("id"), CONSTRAINT "MedSyncItem_plan_fkey" FOREIGN KEY ("planId") REFERENCES "MedSyncPlan"("id") ON DELETE CASCADE, CONSTRAINT "MedSyncItem_units" CHECK ("dailyUnits" > 0));
CREATE UNIQUE INDEX "MedSyncItem_planId_drugId_key" ON "MedSyncItem"("planId", "drugId");
CREATE TABLE "FollowupAttempt" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "ruleId" TEXT NOT NULL, "subjectRef" TEXT NOT NULL, "dueOn" DATE NOT NULL, "sentOn" DATE NOT NULL, "idempotencyKey" TEXT NOT NULL, "notificationId" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FollowupAttempt_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "FollowupAttempt_idempotencyKey_key" ON "FollowupAttempt"("idempotencyKey");
CREATE INDEX "FollowupAttempt_orgId_ruleId_subjectRef_idx" ON "FollowupAttempt"("orgId", "ruleId", "subjectRef");
CREATE TABLE "FollowupOutcome" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "ruleId" TEXT NOT NULL, "subjectRef" TEXT NOT NULL, "dueOn" DATE NOT NULL, "outcome" TEXT NOT NULL, "recordedBy" TEXT, "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FollowupOutcome_pkey" PRIMARY KEY ("id"), CONSTRAINT "FollowupOutcome_check" CHECK ("outcome" IN ('BOOKED', 'DECLINED', 'NO_RESPONSE', 'UNREACHABLE')));
CREATE UNIQUE INDEX "FollowupOutcome_orgId_ruleId_subjectRef_dueOn_key" ON "FollowupOutcome"("orgId", "ruleId", "subjectRef", "dueOn");
CREATE TABLE "RefillRequest" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "branchId" TEXT, "patientId" TEXT NOT NULL, "source" TEXT NOT NULL, "prescriptionId" TEXT, "note" TEXT, "status" TEXT NOT NULL DEFAULT 'NEW', "externalRef" TEXT, "handledBy" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RefillRequest_pkey" PRIMARY KEY ("id"), CONSTRAINT "RefillRequest_source_check" CHECK ("source" IN ('WHATSAPP_REPLY', 'PATIENT_APP', 'PHONE', 'COUNTER')), CONSTRAINT "RefillRequest_status_check" CHECK ("status" IN ('NEW', 'PREPARING', 'READY', 'COLLECTED', 'CANCELLED')));
CREATE UNIQUE INDEX "RefillRequest_orgId_source_externalRef_key" ON "RefillRequest"("orgId", "source", "externalRef");
CREATE INDEX "RefillRequest_orgId_status_idx" ON "RefillRequest"("orgId", "status");
