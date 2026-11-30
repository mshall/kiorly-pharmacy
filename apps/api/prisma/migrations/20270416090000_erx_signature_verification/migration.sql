-- eRx signature verification (ADR-066): what the Clinic's detached signature said and what this pharmacy concluded. Additive only: nullable columns on Prescription, nothing altered or dropped.
ALTER TABLE "Prescription" ADD COLUMN     "erxSigJws" TEXT,
ADD COLUMN     "erxSigKid" TEXT,
ADD COLUMN     "erxSigDigest" TEXT,
ADD COLUMN     "erxSigContent" TEXT,
ADD COLUMN     "erxSigIssuer" TEXT,
ADD COLUMN     "erxSigVersion" INTEGER,
ADD COLUMN     "erxSigStatus" TEXT,
ADD COLUMN     "erxSigReason" TEXT,
ADD COLUMN     "erxTrustLevel" TEXT,
ADD COLUMN     "erxSigCheckedAt" TIMESTAMP(3);
