-- Provider-side Kiorex Passport scan + collector at dispensing. Additive and nullable only.
ALTER TABLE "PatientRef" ADD COLUMN "kiorexPassportRef" TEXT;
CREATE UNIQUE INDEX "PatientRef_orgId_kiorexPassportRef_key" ON "PatientRef"("orgId", "kiorexPassportRef");

ALTER TABLE "Dispensing" ADD COLUMN "recipientKind" TEXT,
  ADD COLUMN "collectorName" TEXT,
  ADD COLUMN "collectorRelationship" TEXT,
  ADD COLUMN "collectorIdLast4" TEXT;
ALTER TABLE "Dispensing" ADD CONSTRAINT "Dispensing_recipientKind_chk" CHECK ("recipientKind" IS NULL OR "recipientKind" IN ('PATIENT','COLLECTOR','DELIVERY_RECIPIENT'));
ALTER TABLE "Dispensing" ADD CONSTRAINT "Dispensing_collectorIdLast4_chk" CHECK ("collectorIdLast4" IS NULL OR "collectorIdLast4" ~ '^[A-Za-z0-9]{4}$');
