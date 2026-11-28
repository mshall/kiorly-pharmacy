-- National reference list (ADR-063). ADDITIVE: new columns with defaults, new tables. No price, stock or tenant row changes except the origin marker below.

-- CreateEnum
CREATE TYPE "DrugOrigin" AS ENUM ('REFERENCE', 'OWN', 'LEGACY_SEED');

-- AlterTable
ALTER TABLE "Drug" ADD COLUMN     "edaRegNo" TEXT,
ADD COLUMN     "origin" "DrugOrigin" NOT NULL DEFAULT 'OWN',
ADD COLUMN     "referenceItemId" TEXT,
ADD COLUMN     "referenceVersionAtAdoption" INTEGER;

-- CreateTable
CREATE TABLE "ReferenceCatalogueState" (
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT,
    "licenceCode" TEXT,
    "attributionText" TEXT NOT NULL,
    "exportAllowed" BOOLEAN NOT NULL DEFAULT false,
    "snapshotSeq" INTEGER NOT NULL DEFAULT 0,
    "asOf" DATE,
    "sourceName" TEXT,
    "sourceVersion" TEXT,
    "itemCount" INTEGER NOT NULL DEFAULT 0,
    "lastSyncAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "lastStatus" TEXT NOT NULL DEFAULT 'NEVER',
    "lastError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReferenceCatalogueState_pkey" PRIMARY KEY ("kind")
);

-- CreateTable
CREATE TABLE "ReferenceDrug" (
    "itemKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "edaRegNo" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT,
    "genericName" TEXT,
    "strength" TEXT,
    "dosageForm" TEXT,
    "packDetails" TEXT,
    "gtin" TEXT,
    "applicant" TEXT,
    "manufacturer" TEXT,
    "productType" TEXT,
    "registrationStatus" TEXT,
    "sortKey" TEXT NOT NULL,
    "searchText" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "snapshotSeq" INTEGER NOT NULL,
    "sourceName" TEXT NOT NULL,
    "sourceAsOf" DATE NOT NULL,
    "sourceVersion" TEXT,
    "licenceCode" TEXT NOT NULL,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReferenceDrug_pkey" PRIMARY KEY ("itemKey")
);

-- CreateTable
CREATE TABLE "ReferenceMatch" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "drugId" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "matchedBy" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReferenceMatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReferenceDrug_edaRegNo_idx" ON "ReferenceDrug"("edaRegNo");
CREATE INDEX "ReferenceDrug_sort_idx" ON "ReferenceDrug"("sortKey", "itemKey");

-- CreateIndex
CREATE INDEX "ReferenceDrug_gtin_idx" ON "ReferenceDrug"("gtin");

-- CreateIndex
CREATE INDEX "ReferenceMatch_orgId_status_idx" ON "ReferenceMatch"("orgId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ReferenceMatch_orgId_drugId_itemKey_key" ON "ReferenceMatch"("orgId", "drugId", "itemKey");


-- ───────────── marker of the shared synthetic seed ─────────────
-- Rows with no organisation are the synthetic DEMO catalogue of the seed (never the national list). They stay usable but are marked, and the product shows a DEMO badge on them.
UPDATE "Drug" SET "origin" = 'LEGACY_SEED' WHERE "orgId" IS NULL AND "origin" = 'OWN';

-- one pharmacy cannot hold the same registration number or adopt the same list entry twice
CREATE UNIQUE INDEX "Drug_org_edaRegNo_key" ON "Drug"("orgId", "edaRegNo") WHERE "edaRegNo" IS NOT NULL AND "orgId" IS NOT NULL;
CREATE UNIQUE INDEX "Drug_org_referenceItem_key" ON "Drug"("orgId", "referenceItemId") WHERE "referenceItemId" IS NOT NULL AND "orgId" IS NOT NULL;
CREATE INDEX "Drug_referenceItemId_idx" ON "Drug"("referenceItemId") WHERE "referenceItemId" IS NOT NULL;
CREATE INDEX "ReferenceDrug_search_trgm" ON "ReferenceDrug" USING gin ("searchText" gin_trgm_ops);
ALTER TABLE "ReferenceDrug" ADD CONSTRAINT "ReferenceDrug_status_chk" CHECK ("status" IN ('ACTIVE', 'WITHDRAWN'));
ALTER TABLE "ReferenceMatch" ADD CONSTRAINT "ReferenceMatch_status_chk" CHECK ("status" IN ('PROPOSED', 'CONFIRMED', 'DISMISSED'));
ALTER TABLE "ReferenceMatch" ADD CONSTRAINT "ReferenceMatch_by_chk" CHECK ("matchedBy" IN ('EDA_REG_NO', 'GTIN'));

-- ───────────── the mirror is read-only for every request path ─────────────
-- Only the sync writes: it runs `SET LOCAL kiorly.reference_sync = 'on'` inside its own transaction. Any other INSERT, UPDATE, DELETE or TRUNCATE on the mirror is refused by the database.
CREATE OR REPLACE FUNCTION kiorly_reference_mirror_guard() RETURNS trigger AS $$
BEGIN
  IF current_setting('kiorly.reference_sync', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'The national reference list is read-only: only the signed sync may write it';
  END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'The national reference list is never deleted: a withdrawn entry is a new version'; END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS kiorly_reference_mirror_guard ON "ReferenceDrug";
CREATE TRIGGER kiorly_reference_mirror_guard BEFORE INSERT OR UPDATE OR DELETE ON "ReferenceDrug" FOR EACH ROW EXECUTE FUNCTION kiorly_reference_mirror_guard();
DROP TRIGGER IF EXISTS kiorly_reference_mirror_guard_truncate ON "ReferenceDrug";
CREATE TRIGGER kiorly_reference_mirror_guard_truncate BEFORE TRUNCATE ON "ReferenceDrug" FOR EACH STATEMENT EXECUTE FUNCTION kiorly_reference_mirror_guard();
