-- P02 home delivery and S25 route planning (vertical world-class wave 2). Additive.
ALTER TABLE "Branch" ADD COLUMN "lat" DOUBLE PRECISION, ADD COLUMN "lng" DOUBLE PRECISION;
CREATE TYPE "DeliveryStatus" AS ENUM ('NEW', 'ASSIGNED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'FAILED', 'CANCELLED');
CREATE TABLE "DeliveryOrder" (
  "id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "branchId" TEXT NOT NULL, "number" TEXT NOT NULL, "patientId" TEXT,
  "recipientName" TEXT NOT NULL, "phone" TEXT NOT NULL, "address" TEXT NOT NULL, "area" TEXT, "lat" DOUBLE PRECISION, "lng" DOUBLE PRECISION, "notes" TEXT, "saleId" TEXT,
  "codAmount" DECIMAL(14,2) NOT NULL DEFAULT 0, "codCollected" DECIMAL(14,2), "windowFrom" INTEGER, "windowTo" INTEGER, "priority" INTEGER NOT NULL DEFAULT 0,
  "status" "DeliveryStatus" NOT NULL DEFAULT 'NEW', "runId" TEXT, "sequence" INTEGER, "otpHash" TEXT, "podKind" TEXT, "podName" TEXT, "deliveredAt" TIMESTAMP(3), "failedReason" TEXT,
  "createdBy" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DeliveryOrder_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DeliveryOrder_cod_nonneg" CHECK ("codAmount" >= 0 AND ("codCollected" IS NULL OR "codCollected" >= 0)),
  CONSTRAINT "DeliveryOrder_window" CHECK (("windowFrom" IS NULL AND "windowTo" IS NULL) OR ("windowFrom" >= 0 AND "windowTo" <= 1440 AND "windowFrom" < "windowTo"))
);
CREATE UNIQUE INDEX "DeliveryOrder_orgId_number_key" ON "DeliveryOrder"("orgId", "number");
CREATE INDEX "DeliveryOrder_orgId_branchId_status_idx" ON "DeliveryOrder"("orgId", "branchId", "status");
CREATE INDEX "DeliveryOrder_runId_idx" ON "DeliveryOrder"("runId");
CREATE TABLE "DeliveryRun" (
  "id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "branchId" TEXT NOT NULL, "driverId" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'OPEN', "planBasis" TEXT NOT NULL DEFAULT 'MANUAL',
  "plannedMinutes" INTEGER, "codExpected" DECIMAL(14,2), "codCounted" DECIMAL(14,2), "variance" DECIMAL(14,2), "cashMovementId" TEXT, "reconciledBy" TEXT, "reconciledAt" TIMESTAMP(3), "startedAt" TIMESTAMP(3),
  "createdBy" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DeliveryRun_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DeliveryRun_status_check" CHECK ("status" IN ('OPEN', 'OUT', 'RETURNED', 'RECONCILED'))
);
CREATE INDEX "DeliveryRun_orgId_branchId_status_idx" ON "DeliveryRun"("orgId", "branchId", "status");
CREATE INDEX "DeliveryRun_orgId_driverId_status_idx" ON "DeliveryRun"("orgId", "driverId", "status");
