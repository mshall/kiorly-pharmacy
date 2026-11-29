-- eRx follow-up: a prescription line that arrives with a free-text drug and no ingredient is never matched by guess; a pharmacist identifies it. Additive.
ALTER TABLE "PrescriptionLine" ADD COLUMN "needsIdentification" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PrescriptionLine" ADD COLUMN "identifiedAt" TIMESTAMP(3);
ALTER TABLE "PrescriptionLine" ADD COLUMN "identifiedBy" TEXT;
