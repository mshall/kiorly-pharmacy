-- P01 track-and-trace (vertical world-class wave 2): serialised packs. Additive.
CREATE TYPE "SerialState" AS ENUM ('RECEIVED', 'IN_STOCK', 'DISPENSED', 'RETURNED', 'QUARANTINED', 'DESTROYED');
CREATE TYPE "SerialVerification" AS ENUM ('NOT_CHECKED', 'VERIFIED_MOCK', 'VERIFIED', 'FAILED');
CREATE TABLE "SerialisedPack" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "drugId" TEXT,
  "lotId" TEXT,
  "gtin" TEXT NOT NULL,
  "serial" TEXT NOT NULL,
  "lot" TEXT NOT NULL,
  "expiry" DATE NOT NULL,
  "state" "SerialState" NOT NULL DEFAULT 'IN_STOCK',
  "verification" "SerialVerification" NOT NULL DEFAULT 'NOT_CHECKED',
  "verifiedVia" TEXT NOT NULL DEFAULT 'none',
  "verificationNote" TEXT,
  "rawScan" TEXT,
  "receivedBy" TEXT NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dispensedAt" TIMESTAMP(3),
  "dispensedBy" TEXT,
  "dispenseRefType" TEXT,
  "dispenseRefId" TEXT,
  "reportedAt" TIMESTAMP(3),
  "stateReason" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SerialisedPack_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SerialisedPack_gtin_check" CHECK ("gtin" ~ '^[0-9]{14}$'),
  CONSTRAINT "SerialisedPack_serial_len" CHECK (char_length("serial") BETWEEN 1 AND 20),
  CONSTRAINT "SerialisedPack_lot_len" CHECK (char_length("lot") BETWEEN 1 AND 20)
);
CREATE UNIQUE INDEX "SerialisedPack_orgId_gtin_serial_key" ON "SerialisedPack"("orgId", "gtin", "serial");
CREATE INDEX "SerialisedPack_orgId_branchId_state_idx" ON "SerialisedPack"("orgId", "branchId", "state");
CREATE INDEX "SerialisedPack_orgId_dispenseRefType_dispenseRefId_idx" ON "SerialisedPack"("orgId", "dispenseRefType", "dispenseRefId");
