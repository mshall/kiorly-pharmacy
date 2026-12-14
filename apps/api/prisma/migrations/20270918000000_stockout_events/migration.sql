-- V6 Wave 3: stockout intervals per branch/SKU (additive). Used for lost-sales estimates; no deletes of live stock.
CREATE TABLE "StockoutEvent" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "drugId" TEXT NOT NULL,
    "startedOn" DATE NOT NULL,
    "endedOn" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StockoutEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "StockoutEvent_org_branch_drug_started_idx" ON "StockoutEvent"("orgId", "branchId", "drugId", "startedOn");