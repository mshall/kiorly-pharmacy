-- Catalogue reset (soft delete with undo) and catalogue file import runs. Additive; nothing existing changes meaning.
ALTER TABLE "Drug" ADD COLUMN "archivedAt" TIMESTAMP(3);
ALTER TABLE "Drug" ADD COLUMN "archiveBatchId" TEXT;
ALTER TABLE "Drug" ADD COLUMN "archivedSourceKey" TEXT;
CREATE INDEX "Drug_orgId_archivedAt_idx" ON "Drug"("orgId", "archivedAt");
CREATE INDEX "Drug_archiveBatchId_idx" ON "Drug"("archiveBatchId") WHERE "archiveBatchId" IS NOT NULL;

-- an archived item must not block adopting or importing the same registration number / list entry again
DROP INDEX "Drug_org_edaRegNo_key";
DROP INDEX "Drug_org_referenceItem_key";
CREATE UNIQUE INDEX "Drug_org_edaRegNo_key" ON "Drug"("orgId", "edaRegNo") WHERE "edaRegNo" IS NOT NULL AND "orgId" IS NOT NULL AND "archivedAt" IS NULL;
CREATE UNIQUE INDEX "Drug_org_referenceItem_key" ON "Drug"("orgId", "referenceItemId") WHERE "referenceItemId" IS NOT NULL AND "orgId" IS NOT NULL AND "archivedAt" IS NULL;

CREATE TABLE "CatalogueResetBatch" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "actorId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "itemCount" INTEGER NOT NULL,
  "priceCount" INTEGER NOT NULL DEFAULT 0,
  "protectedCount" INTEGER NOT NULL DEFAULT 0,
  "reason" TEXT NOT NULL DEFAULT 'RESET',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "restoredAt" TIMESTAMP(3),
  "restoredBy" TEXT,
  "restoredCount" INTEGER,
  CONSTRAINT "CatalogueResetBatch_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CatalogueResetBatch_orgId_createdAt_idx" ON "CatalogueResetBatch"("orgId", "createdAt");

CREATE TABLE "CatalogueImportRun" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "actorId" TEXT,
  "idempotencyKey" TEXT NOT NULL,
  "fileName" TEXT NOT NULL,
  "fileHash" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'RUNNING',
  "totalRows" INTEGER NOT NULL,
  "processedRows" INTEGER NOT NULL DEFAULT 0,
  "created" INTEGER NOT NULL DEFAULT 0,
  "updated" INTEGER NOT NULL DEFAULT 0,
  "unchanged" INTEGER NOT NULL DEFAULT 0,
  "skipped" INTEGER NOT NULL DEFAULT 0,
  "resetBatchId" TEXT,
  "error" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "CatalogueImportRun_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CatalogueImportRun_orgId_idempotencyKey_key" ON "CatalogueImportRun"("orgId", "idempotencyKey");
CREATE INDEX "CatalogueImportRun_orgId_startedAt_idx" ON "CatalogueImportRun"("orgId", "startedAt");
