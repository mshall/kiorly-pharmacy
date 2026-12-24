-- G01 S06 (W317): wire the costing core into goods receipt. Additive only: new enum, new columns with defaults, no rewrite, no drop.
CREATE TYPE "LotOwnership" AS ENUM ('OWNED', 'CONSIGNED');

ALTER TABLE "Supplier" ADD COLUMN "rebatePct" DECIMAL(5,2) NOT NULL DEFAULT 0, ADD COLUMN "rebateInLotCost" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "StockLot" ADD COLUMN "ownership" "LotOwnership" NOT NULL DEFAULT 'OWNED', ADD COLUMN "settleUnitCost" DECIMAL(14,2);
ALTER TABLE "GoodsReceipt" ADD COLUMN "landedTotal" DECIMAL(14,2) NOT NULL DEFAULT 0, ADD COLUMN "costingApplied" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "landedCharges" JSONB;
ALTER TABLE "GoodsReceiptLine" ADD COLUMN "paidQty" INTEGER, ADD COLUMN "bonusQty" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "discountPct" DECIMAL(5,2), ADD COLUMN "rebateAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN "landedExtra" DECIMAL(14,2) NOT NULL DEFAULT 0, ADD COLUMN "capitalisedCost" DECIMAL(14,2), ADD COLUMN "weightKg" DECIMAL(12,3), ADD COLUMN "ownership" "LotOwnership" NOT NULL DEFAULT 'OWNED';
