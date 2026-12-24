-- W256: purchase order and goods receipt lines were read without ORDER BY, so their order followed the physical row order (W229 pattern; the PO document, the receipt list, the supplier order page and the receiving cost-match all show or search them in order).
-- Additive only: the position of the line within the document as written. Existing rows get 0 and keep a deterministic order through the id tie-break.
ALTER TABLE "PurchaseOrderLine" ADD COLUMN "lineNo" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "GoodsReceiptLine" ADD COLUMN "lineNo" INTEGER NOT NULL DEFAULT 0;
