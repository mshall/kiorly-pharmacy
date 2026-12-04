-- S03 digital forms on KVF forms (vertical world-class wave 2). Additive.
CREATE TABLE "FormTemplate" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "templateRef" TEXT NOT NULL, "version" INTEGER NOT NULL, "kind" TEXT NOT NULL, "title" JSONB NOT NULL, "fields" JSONB NOT NULL, "requiresSignature" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT NOT NULL DEFAULT 'DRAFT', "approvedBy" TEXT, "legalReviewRef" TEXT, "publishedAt" TIMESTAMP(3), "createdBy" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FormTemplate_pkey" PRIMARY KEY ("id"), CONSTRAINT "FormTemplate_status_check" CHECK ("status" IN ('DRAFT', 'PUBLISHED', 'RETIRED')), CONSTRAINT "FormTemplate_signed_needs_review" CHECK ("status" = 'DRAFT' OR NOT "requiresSignature" OR "legalReviewRef" IS NOT NULL));
CREATE UNIQUE INDEX "FormTemplate_orgId_templateRef_version_key" ON "FormTemplate"("orgId", "templateRef", "version");
CREATE INDEX "FormTemplate_orgId_status_idx" ON "FormTemplate"("orgId", "status");
CREATE TABLE "FormSubmission" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "templateId" TEXT NOT NULL, "templateRef" TEXT NOT NULL, "templateVersion" INTEGER NOT NULL, "patientId" TEXT NOT NULL, "channel" TEXT NOT NULL, "answers" JSONB NOT NULL, "answersSha256" TEXT NOT NULL, "signature" JSONB,
  "supersedes" TEXT, "submittedBy" TEXT, "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "reviewedBy" TEXT, "reviewedAt" TIMESTAMP(3),
  CONSTRAINT "FormSubmission_pkey" PRIMARY KEY ("id"));
CREATE INDEX "FormSubmission_orgId_patientId_templateRef_idx" ON "FormSubmission"("orgId", "patientId", "templateRef");
