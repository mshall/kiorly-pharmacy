-- The supplier's own credit note for a return, recorded when it arrives. Additive.
ALTER TABLE "SupplierReturn" ADD COLUMN "creditNoteNo" TEXT, ADD COLUMN "creditNoteDate" TIMESTAMP(3), ADD COLUMN "creditNoteAmount" DECIMAL(14,2);
CREATE UNIQUE INDEX "SupplierReturn_orgId_supplierId_creditNoteNo_key" ON "SupplierReturn"("orgId", "supplierId", "creditNoteNo");
