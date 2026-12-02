-- E27 three-way match acceptance (additive, nullable, no backfill): a second person accepts a PO whose ordered / received / invoiced values do not match.
ALTER TABLE "PurchaseOrder" ADD COLUMN "matchAcceptedBy" TEXT;
ALTER TABLE "PurchaseOrder" ADD COLUMN "matchAcceptedAt" TIMESTAMP(3);
ALTER TABLE "PurchaseOrder" ADD COLUMN "matchAcceptReason" TEXT;
