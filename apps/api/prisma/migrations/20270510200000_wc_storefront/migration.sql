-- P06 own storefront, click and collect (vertical world-class wave 2; flag launch-locked OFF). Additive.
CREATE TABLE "StorefrontOrder" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "branchId" TEXT NOT NULL, "number" TEXT NOT NULL, "customerName" TEXT NOT NULL, "phone" TEXT NOT NULL, "lines" JSONB NOT NULL, "total" DECIMAL(14,2) NOT NULL, "status" TEXT NOT NULL DEFAULT 'NEW', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "StorefrontOrder_pkey" PRIMARY KEY ("id"), CONSTRAINT "StorefrontOrder_status_check" CHECK ("status" IN ('NEW', 'READY', 'COLLECTED', 'CANCELLED')));
CREATE UNIQUE INDEX "StorefrontOrder_orgId_number_key" ON "StorefrontOrder"("orgId", "number");
CREATE INDEX "StorefrontOrder_orgId_status_idx" ON "StorefrontOrder"("orgId", "status");
