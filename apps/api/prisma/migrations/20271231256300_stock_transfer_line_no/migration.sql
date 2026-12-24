-- W256: stock transfer lines were read without ORDER BY (request, list, dispatch and receive responses; the movements are posted line by line in the order read).
-- Additive only: the position of the line within the transfer as requested. Existing rows get 0 and keep a deterministic order through the id tie-break.
ALTER TABLE "StockTransferLine" ADD COLUMN "lineNo" INTEGER NOT NULL DEFAULT 0;
