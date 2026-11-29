-- eRx P0-3 / P0-5 (additive). Nothing existing changes meaning.
-- P0-3: a prescription line can never be dispensed beyond its authorised quantity. NOT VALID keeps legacy rows
-- (if any were ever over-dispensed) untouched and enforces the rule on every new write; run VALIDATE CONSTRAINT after a data review.
ALTER TABLE "PrescriptionLine" ADD CONSTRAINT "PrescriptionLine_qty_balance_chk" CHECK ("qtyDispensed" >= 0 AND "qtyDispensed" <= "quantity") NOT VALID;

-- P0-5: real prescriber identity, quantity provenance and validity provenance from the PrescriptionIssued event (contracts 1.15.0).
ALTER TABLE "Prescription" ADD COLUMN "prescriberFacility" TEXT;
ALTER TABLE "Prescription" ADD COLUMN "prescriberMeta" JSONB;
ALTER TABLE "Prescription" ADD COLUMN "validUntilSource" TEXT;
ALTER TABLE "PrescriptionLine" ADD COLUMN "quantitySource" TEXT;
ALTER TABLE "PrescriptionLine" ADD COLUMN "quantityConfirmedAt" TIMESTAMP(3);
ALTER TABLE "PrescriptionLine" ADD COLUMN "quantityConfirmedBy" TEXT;
