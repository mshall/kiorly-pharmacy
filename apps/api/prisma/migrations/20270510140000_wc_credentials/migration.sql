-- S12 staff credentials (vertical world-class wave 2). Additive.
CREATE TABLE "StaffCredential" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "staffId" TEXT NOT NULL, "kind" TEXT NOT NULL, "issuer" TEXT NOT NULL, "number" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'UNVERIFIED', "issuedOn" DATE, "expiresOn" DATE,
  "verifiedBy" TEXT, "verifiedAt" TIMESTAMP(3), "scope" TEXT, "note" TEXT, "createdBy" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "StaffCredential_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "StaffCredential_kind_check" CHECK ("kind" IN ('PROFESSIONAL_LICENCE', 'SYNDICATE_REGISTRATION', 'SPECIALTY_CERTIFICATE', 'RADIATION_SAFETY', 'CPR_BLS', 'OTHER')),
  CONSTRAINT "StaffCredential_status_check" CHECK ("status" IN ('UNVERIFIED', 'VERIFIED', 'EXPIRED', 'SUSPENDED', 'REVOKED')),
  CONSTRAINT "StaffCredential_verified_by_other" CHECK ("verifiedBy" IS NULL OR "verifiedBy" <> "staffId"));
CREATE INDEX "StaffCredential_orgId_staffId_idx" ON "StaffCredential"("orgId", "staffId");
CREATE INDEX "StaffCredential_orgId_expiresOn_idx" ON "StaffCredential"("orgId", "expiresOn");
