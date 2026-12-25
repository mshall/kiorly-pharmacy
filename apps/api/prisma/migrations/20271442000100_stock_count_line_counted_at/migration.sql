-- G01 S06 R040 (W442): a count taken while the pharmacy keeps selling. Each counted line records WHEN the shelf was counted, so approval compares the counted
-- figure with what the lot held at that moment (snapshot plus the movements posted since the count started, up to that moment) and never double-adjusts a sale or a receipt.
-- Additive only: nullable column. Lines counted before this migration keep the old rule (counted minus the snapshot).
ALTER TABLE "StockCountLine" ADD COLUMN "countedAt" TIMESTAMP(3);
