-- E30 return idempotency (additive, nullable, no backfill): the client's idempotency key of the return request; rows of one request share it.
ALTER TABLE "SaleReturn" ADD COLUMN "requestKey" TEXT;
CREATE INDEX "SaleReturn_saleId_requestKey_idx" ON "SaleReturn"("saleId", "requestKey");
