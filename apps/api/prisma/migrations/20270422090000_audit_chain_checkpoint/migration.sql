-- E48 audit tamper-evidence: additive new table only; the AuditLog write path is untouched. Checkpoints are append-only like the audit log itself.
CREATE TABLE "AuditChainCheckpoint" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "upToAt" TIMESTAMP(3) NOT NULL,
    "upToId" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "chainHash" TEXT NOT NULL,
    "prevChainHash" TEXT NOT NULL,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditChainCheckpoint_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AuditChainCheckpoint_orgId_seq_key" ON "AuditChainCheckpoint"("orgId", "seq");

CREATE TRIGGER audit_chain_checkpoint_append_only BEFORE UPDATE OR DELETE ON "AuditChainCheckpoint"
  FOR EACH ROW EXECUTE FUNCTION kx_forbid_mutation();
