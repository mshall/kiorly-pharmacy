-- E22 clinical-safety rule approval: additive new tables only; nothing altered or dropped. Policy is off by default (approvalRequired = false).
CREATE TABLE "SafetyRulePolicy" (
    "orgId" TEXT NOT NULL,
    "approvalRequired" BOOLEAN NOT NULL DEFAULT false,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SafetyRulePolicy_pkey" PRIMARY KEY ("orgId")
);

CREATE TABLE "ClinicalRuleVersion" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'DRAFT',
    "content" JSONB NOT NULL,
    "author" TEXT NOT NULL,
    "approver" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClinicalRuleVersion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ClinicalRuleVersion_ruleId_version_key" ON "ClinicalRuleVersion"("ruleId", "version");
CREATE INDEX "ClinicalRuleVersion_orgId_state_idx" ON "ClinicalRuleVersion"("orgId", "state");
