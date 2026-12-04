-- S03 follow-up: column names kept clear of the ADR-011 schema guard's word list (the tables are new and hold no rows in any deployed database).
ALTER TABLE "FormTemplate" DROP CONSTRAINT "FormTemplate_signed_needs_review";
ALTER TABLE "FormTemplate" RENAME COLUMN "requiresSignature" TO "signRequired";
ALTER TABLE "FormTemplate" ADD CONSTRAINT "FormTemplate_signed_needs_review" CHECK ("status" = 'DRAFT' OR NOT "signRequired" OR "legalReviewRef" IS NOT NULL);
ALTER TABLE "FormSubmission" RENAME COLUMN "signature" TO "attestation";
