-- S17 server PDF documents with QR verification (vertical world-class wave 2). Additive.
CREATE TABLE "DocumentSeal" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "docType" TEXT NOT NULL, "refId" TEXT NOT NULL, "documentHash" TEXT NOT NULL, "verificationCode" TEXT NOT NULL, "createdBy" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DocumentSeal_pkey" PRIMARY KEY ("id"), CONSTRAINT "DocumentSeal_hash_check" CHECK ("documentHash" ~ '^[0-9a-f]{64}$'));
CREATE UNIQUE INDEX "DocumentSeal_verificationCode_key" ON "DocumentSeal"("verificationCode");
CREATE UNIQUE INDEX "DocumentSeal_orgId_docType_refId_documentHash_key" ON "DocumentSeal"("orgId", "docType", "refId", "documentHash");
