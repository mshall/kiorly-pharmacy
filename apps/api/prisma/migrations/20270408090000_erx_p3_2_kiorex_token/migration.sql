-- eRx P3-2: keep the (sealed) Kiorex verification token of a marketplace order's prescription so sign-off and completion can re-check it. Additive: one new table.
CREATE TABLE "KiorexRxToken" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "prescriptionId" TEXT NOT NULL,
    "tokenEnc" TEXT NOT NULL,
    "checks" INTEGER NOT NULL DEFAULT 0,
    "lastStatus" TEXT,
    "lastCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "KiorexRxToken_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "KiorexRxToken_prescriptionId_key" ON "KiorexRxToken"("prescriptionId");
CREATE INDEX "KiorexRxToken_orgId_idx" ON "KiorexRxToken"("orgId");
