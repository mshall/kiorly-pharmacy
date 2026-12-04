-- S06 insurance core and P07 formularies, contracted prices and TPA batches (vertical world-class wave 2). Additive.
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'INSURANCE';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'IN_REVIEW';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'PARTIALLY_APPROVED';
ALTER TYPE "ClaimStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';
ALTER TABLE "InsurerClaim" ADD COLUMN "payerId" TEXT, ADD COLUMN "planId" TEXT, ADD COLUMN "patientId" TEXT, ADD COLUMN "eligibilityId" TEXT, ADD COLUMN "preauthId" TEXT, ADD COLUMN "batchId" TEXT,
  ADD COLUMN "items" JSONB, ADD COLUMN "rejectionCode" TEXT, ADD COLUMN "resubmissionOf" TEXT, ADD COLUMN "history" JSONB NOT NULL DEFAULT '[]';
CREATE INDEX "InsurerClaim_orgId_payerId_status_idx" ON "InsurerClaim"("orgId", "payerId", "status");
CREATE INDEX "InsurerClaim_batchId_idx" ON "InsurerClaim"("batchId");
CREATE UNIQUE INDEX "InsurerClaim_saleId_payerId_key" ON "InsurerClaim"("saleId", "payerId") WHERE "saleId" IS NOT NULL AND "payerId" IS NOT NULL;
CREATE TABLE "Payer" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "code" TEXT NOT NULL, "name" TEXT NOT NULL, "kind" TEXT NOT NULL DEFAULT 'INSURER', "mode" TEXT NOT NULL DEFAULT 'MANUAL', "currency" TEXT NOT NULL DEFAULT 'EGP', "active" BOOLEAN NOT NULL DEFAULT true, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Payer_pkey" PRIMARY KEY ("id"), CONSTRAINT "Payer_mode_check" CHECK ("mode" IN ('MANUAL', 'MOCK')), CONSTRAINT "Payer_kind_check" CHECK ("kind" IN ('INSURER', 'TPA')));
CREATE UNIQUE INDEX "Payer_orgId_code_key" ON "Payer"("orgId", "code");
CREATE TABLE "PayerPlan" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "payerId" TEXT NOT NULL, "code" TEXT NOT NULL, "name" TEXT NOT NULL, "coverageBps" INTEGER NOT NULL, "copay" DECIMAL(14,2) NOT NULL DEFAULT 0, "annualLimit" DECIMAL(14,2), "active" BOOLEAN NOT NULL DEFAULT true, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PayerPlan_pkey" PRIMARY KEY ("id"), CONSTRAINT "PayerPlan_coverage" CHECK ("coverageBps" BETWEEN 0 AND 10000), CONSTRAINT "PayerPlan_money" CHECK ("copay" >= 0 AND ("annualLimit" IS NULL OR "annualLimit" >= 0)));
CREATE UNIQUE INDEX "PayerPlan_payerId_code_key" ON "PayerPlan"("payerId", "code");
CREATE INDEX "PayerPlan_orgId_payerId_idx" ON "PayerPlan"("orgId", "payerId");
CREATE TABLE "FormularyEntry" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "payerId" TEXT NOT NULL, "planId" TEXT, "drugId" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'COVERED', "contractedPrice" DECIMAL(14,2), "validFrom" DATE NOT NULL, "validTo" DATE, "createdBy" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FormularyEntry_pkey" PRIMARY KEY ("id"), CONSTRAINT "FormularyEntry_status_check" CHECK ("status" IN ('COVERED', 'PREAUTH', 'EXCLUDED')), CONSTRAINT "FormularyEntry_price" CHECK ("contractedPrice" IS NULL OR "contractedPrice" > 0), CONSTRAINT "FormularyEntry_dates" CHECK ("validTo" IS NULL OR "validTo" >= "validFrom"));
CREATE INDEX "FormularyEntry_orgId_payerId_drugId_idx" ON "FormularyEntry"("orgId", "payerId", "drugId");
CREATE TABLE "InsuranceEligibility" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "patientId" TEXT NOT NULL, "payerId" TEXT NOT NULL, "planId" TEXT NOT NULL, "memberRef" TEXT NOT NULL, "status" TEXT NOT NULL, "coveragePercent" INTEGER, "copay" DECIMAL(14,2), "validUntil" DATE, "mode" TEXT NOT NULL, "checkedBy" TEXT NOT NULL, "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InsuranceEligibility_pkey" PRIMARY KEY ("id"));
CREATE INDEX "InsuranceEligibility_orgId_patientId_payerId_idx" ON "InsuranceEligibility"("orgId", "patientId", "payerId");
CREATE TABLE "InsurancePreauth" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "patientId" TEXT NOT NULL, "payerId" TEXT NOT NULL, "planId" TEXT NOT NULL, "memberRef" TEXT NOT NULL, "items" JSONB NOT NULL, "status" TEXT NOT NULL DEFAULT 'DRAFT', "payerReference" TEXT, "validUntil" DATE, "history" JSONB NOT NULL DEFAULT '[]', "createdBy" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "InsurancePreauth_pkey" PRIMARY KEY ("id"));
CREATE INDEX "InsurancePreauth_orgId_patientId_payerId_status_idx" ON "InsurancePreauth"("orgId", "patientId", "payerId", "status");
CREATE TABLE "ClaimBatch" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "payerId" TEXT NOT NULL, "periodFrom" DATE NOT NULL, "periodTo" DATE NOT NULL, "status" TEXT NOT NULL DEFAULT 'SUBMITTED', "reference" TEXT NOT NULL, "claimCount" INTEGER NOT NULL, "total" DECIMAL(14,2) NOT NULL, "createdBy" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ClaimBatch_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "ClaimBatch_orgId_payerId_reference_key" ON "ClaimBatch"("orgId", "payerId", "reference");
CREATE INDEX "ClaimBatch_orgId_payerId_idx" ON "ClaimBatch"("orgId", "payerId");
