-- Gate D idempotent posting (additive, nullable, no backfill): the client's idempotency key of a customer credit payment; a retry with the same key posts nothing.
ALTER TABLE "CustomerCreditEntry" ADD COLUMN "requestKey" TEXT;
CREATE UNIQUE INDEX "CustomerCreditEntry_accountId_requestKey_key" ON "CustomerCreditEntry"("accountId", "requestKey");
