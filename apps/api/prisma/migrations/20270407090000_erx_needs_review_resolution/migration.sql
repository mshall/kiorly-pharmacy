-- eRx needs-review queue: a pharmacist resolves a flagged prescription with a note. Additive.
ALTER TABLE "Prescription" ADD COLUMN "reviewNote" TEXT;
ALTER TABLE "Prescription" ADD COLUMN "reviewResolvedAt" TIMESTAMP(3);
ALTER TABLE "Prescription" ADD COLUMN "reviewResolvedBy" TEXT;
CREATE INDEX "Prescription_orgId_needsReview_idx" ON "Prescription"("orgId", "needsReview");
