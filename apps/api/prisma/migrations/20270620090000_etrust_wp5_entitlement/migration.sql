-- WP5 e-Prescription and Digital Trust: dispensing entitlement ledger, substitution record, OTP delivery. Additive only; every feature stays OFF (env flags).
ALTER TABLE "PrescriptionLine" ADD COLUMN "substitutionPermission" TEXT, ADD COLUMN "medicationClass" TEXT, ADD COLUMN "lineNo" INTEGER, ADD COLUMN "refills" INTEGER;
ALTER TABLE "DispensingLine" ADD COLUMN "substitutionReason" TEXT, ADD COLUMN "substitutionAuthority" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Dispensing" ADD COLUMN "entitlementReservationId" TEXT;
ALTER TABLE "DeliveryOrder" ADD COLUMN "rxDelivery" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "otpSalt" TEXT, ADD COLUMN "otpExpiresAt" TIMESTAMP(3), ADD COLUMN "otpAttempts" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "custody" JSONB;

CREATE TABLE "DispensingEntitlement" (
  "id" TEXT NOT NULL, "ref" TEXT NOT NULL, "issuerRef" TEXT NOT NULL, "country" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'ACTIVE', "version" INTEGER NOT NULL DEFAULT 1,
  "validFrom" TIMESTAMP(3) NOT NULL, "validUntil" TIMESTAMP(3) NOT NULL, "refillsAuthorised" INTEGER NOT NULL DEFAULT 0, "refillIntervalDays" INTEGER, "registerHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DispensingEntitlement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DispensingEntitlement_status_check" CHECK ("status" IN ('ACTIVE','SUSPENDED','REVOKED','EXPIRED','EXHAUSTED')),
  CONSTRAINT "DispensingEntitlement_window_check" CHECK ("validUntil" > "validFrom")
);
CREATE UNIQUE INDEX "DispensingEntitlement_ref_key" ON "DispensingEntitlement"("ref");

CREATE TABLE "DispensingEntitlementLine" (
  "id" TEXT NOT NULL, "entitlementId" TEXT NOT NULL, "lineNo" INTEGER NOT NULL, "authorisedQty" INTEGER NOT NULL, "fillSize" INTEGER NOT NULL,
  "dispensedQty" INTEGER NOT NULL DEFAULT 0, "reservedQty" INTEGER NOT NULL DEFAULT 0, "lastFillCompletedAt" TIMESTAMP(3),
  CONSTRAINT "DispensingEntitlementLine_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DispensingEntitlementLine_qty_check" CHECK ("authorisedQty" > 0 AND "fillSize" > 0 AND "fillSize" <= "authorisedQty" AND "dispensedQty" >= 0 AND "reservedQty" >= 0 AND "dispensedQty" + "reservedQty" <= "authorisedQty")
);
CREATE UNIQUE INDEX "DispensingEntitlementLine_entitlementId_lineNo_key" ON "DispensingEntitlementLine"("entitlementId", "lineNo");
ALTER TABLE "DispensingEntitlementLine" ADD CONSTRAINT "DispensingEntitlementLine_entitlementId_fkey" FOREIGN KEY ("entitlementId") REFERENCES "DispensingEntitlement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "EntitlementReservation" (
  "id" TEXT NOT NULL, "entitlementId" TEXT NOT NULL, "pharmacyRef" TEXT NOT NULL, "pharmacistRef" TEXT, "status" TEXT NOT NULL DEFAULT 'OPEN', "expiresAt" TIMESTAMP(3) NOT NULL,
  "lines" JSONB NOT NULL, "dispensingRef" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "settledAt" TIMESTAMP(3),
  CONSTRAINT "EntitlementReservation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EntitlementReservation_status_check" CHECK ("status" IN ('OPEN','COMMITTED','RELEASED','EXPIRED'))
);
CREATE INDEX "EntitlementReservation_entitlementId_status_idx" ON "EntitlementReservation"("entitlementId", "status");
CREATE INDEX "EntitlementReservation_status_expiresAt_idx" ON "EntitlementReservation"("status", "expiresAt");
ALTER TABLE "EntitlementReservation" ADD CONSTRAINT "EntitlementReservation_entitlementId_fkey" FOREIGN KEY ("entitlementId") REFERENCES "DispensingEntitlement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "EntitlementJournal" (
  "id" TEXT NOT NULL, "entitlementId" TEXT NOT NULL, "kind" TEXT NOT NULL, "idempotencyKey" TEXT NOT NULL, "payloadHash" TEXT NOT NULL, "reservationId" TEXT, "pharmacyRef" TEXT, "actorRef" TEXT,
  "outcome" TEXT NOT NULL, "code" TEXT, "delta" JSONB NOT NULL, "result" JSONB NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EntitlementJournal_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EntitlementJournal_entitlementId_kind_idempotencyKey_key" ON "EntitlementJournal"("entitlementId", "kind", "idempotencyKey");
CREATE INDEX "EntitlementJournal_entitlementId_createdAt_idx" ON "EntitlementJournal"("entitlementId", "createdAt");
ALTER TABLE "EntitlementJournal" ADD CONSTRAINT "EntitlementJournal_entitlementId_fkey" FOREIGN KEY ("entitlementId") REFERENCES "DispensingEntitlement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- the journal is append-only: corrections are new rows
CREATE FUNCTION entitlement_journal_append_only() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'EntitlementJournal is append-only'; END; $$ LANGUAGE plpgsql;
CREATE TRIGGER entitlement_journal_no_update BEFORE UPDATE OR DELETE ON "EntitlementJournal" FOR EACH ROW EXECUTE FUNCTION entitlement_journal_append_only();

CREATE TABLE "RxClarification" (
  "id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "branchId" TEXT NOT NULL, "prescriptionId" TEXT NOT NULL, "prescriptionLineId" TEXT, "reasonCode" TEXT NOT NULL, "note" TEXT,
  "status" TEXT NOT NULL DEFAULT 'OPEN', "requestedBy" TEXT NOT NULL, "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "resolvedBy" TEXT, "resolvedAt" TIMESTAMP(3), "resolutionNote" TEXT,
  CONSTRAINT "RxClarification_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RxClarification_status_check" CHECK ("status" IN ('OPEN','ANSWERED','WITHDRAWN'))
);
CREATE INDEX "RxClarification_orgId_prescriptionId_status_idx" ON "RxClarification"("orgId", "prescriptionId", "status");
CREATE INDEX "RxClarification_orgId_branchId_status_idx" ON "RxClarification"("orgId", "branchId", "status");
