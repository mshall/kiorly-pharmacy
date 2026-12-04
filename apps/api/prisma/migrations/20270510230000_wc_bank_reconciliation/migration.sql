-- E32 bank reconciliation (additive).
CREATE TABLE "BankStatement" (
  "id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "branchId" TEXT NOT NULL, "uploadedBy" TEXT NOT NULL, "filename" TEXT, "contentHash" TEXT NOT NULL,
  "fromDate" DATE NOT NULL, "toDate" DATE NOT NULL, "lineCount" INTEGER NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BankStatement_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BankStatement_orgId_contentHash_key" ON "BankStatement"("orgId", "contentHash");
CREATE INDEX "BankStatement_orgId_branchId_createdAt_idx" ON "BankStatement"("orgId", "branchId", "createdAt");

CREATE TABLE "BankStatementLine" (
  "id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "statementId" TEXT NOT NULL, "lineNo" INTEGER NOT NULL, "date" DATE NOT NULL, "amount" DECIMAL(14,2) NOT NULL,
  "reference" TEXT NOT NULL DEFAULT '', "description" TEXT NOT NULL DEFAULT '', "state" TEXT NOT NULL DEFAULT 'UNMATCHED', "salePaymentId" TEXT, "matchKind" TEXT,
  "ignoreReason" TEXT, "decidedBy" TEXT, "decidedAt" TIMESTAMP(3),
  CONSTRAINT "BankStatementLine_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BankStatementLine_statementId_lineNo_key" ON "BankStatementLine"("statementId", "lineNo");
CREATE UNIQUE INDEX "BankStatementLine_orgId_salePaymentId_key" ON "BankStatementLine"("orgId", "salePaymentId");
CREATE INDEX "BankStatementLine_orgId_state_idx" ON "BankStatementLine"("orgId", "state");
ALTER TABLE "BankStatementLine" ADD CONSTRAINT "BankStatementLine_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "BankStatement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ReconciliationClose" (
  "id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "statementId" TEXT NOT NULL, "preparedBy" TEXT NOT NULL, "preparedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedBy" TEXT, "approvedAt" TIMESTAMP(3), "matchedCount" INTEGER NOT NULL, "ignoredCount" INTEGER NOT NULL, "matchedTotal" DECIMAL(14,2) NOT NULL,
  CONSTRAINT "ReconciliationClose_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ReconciliationClose_statementId_key" ON "ReconciliationClose"("statementId");
ALTER TABLE "ReconciliationClose" ADD CONSTRAINT "ReconciliationClose_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "BankStatement"("id") ON DELETE CASCADE ON UPDATE CASCADE;
