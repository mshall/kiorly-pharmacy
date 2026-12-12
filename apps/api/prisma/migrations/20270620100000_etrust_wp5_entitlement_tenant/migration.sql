-- WP5: reservations and journal rows carry the acting pharmacy tenant. Additive and nullable; backfilled from pharmacyRef ("<orgId>:<branchId>").
ALTER TABLE "EntitlementReservation" ADD COLUMN "tenantId" TEXT;
ALTER TABLE "EntitlementJournal" ADD COLUMN "tenantId" TEXT;
UPDATE "EntitlementReservation" SET "tenantId" = split_part("pharmacyRef", ':', 1) WHERE position(':' in "pharmacyRef") > 0;
CREATE INDEX "EntitlementReservation_tenantId_idx" ON "EntitlementReservation"("tenantId");
CREATE INDEX "EntitlementJournal_tenantId_idx" ON "EntitlementJournal"("tenantId");
