-- Kiorly Pay WS5 (additive). Existing rows are untouched: pay links from before WS5 keep route NULL and their provider references.
ALTER TABLE "PayLink" ADD COLUMN "route" TEXT;
ALTER TABLE "PayLink" ADD CONSTRAINT "PayLink_route_check" CHECK ("route" IS NULL OR "route" IN ('MOCK', 'KIORLY_PAY'));
-- The Kiorly Pay payment link id (POST payment-links). providerRef becomes the payment intent id when the first signed callback for the link arrives.
ALTER TABLE "PayLink" ADD COLUMN "gatewayLinkId" TEXT;

-- Every payment intent the Pharmacy created at Kiorly Pay (till, pay link, SaaS renewal): the local mirror of its state, moved only by signed callbacks
-- (the till also records the signed server-to-server answer it waited for). Ids, states and integer minor amounts only; nothing clinical.
CREATE TABLE "KiorlyPayIntent" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "subjectType" TEXT NOT NULL,
  "subjectId" TEXT NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "currency" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "refundedMinor" INTEGER NOT NULL DEFAULT 0,
  "lastSequence" INTEGER NOT NULL DEFAULT 0,
  "tillOutcome" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "KiorlyPayIntent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "KiorlyPayIntent_purpose_check" CHECK ("purpose" IN ('TILL', 'PAYLINK', 'SAAS')),
  CONSTRAINT "KiorlyPayIntent_till_check" CHECK ("tillOutcome" IS NULL OR "tillOutcome" IN ('CAPTURED', 'DECLINED', 'ABANDONED'))
);
CREATE INDEX "KiorlyPayIntent_orgId_idx" ON "KiorlyPayIntent"("orgId");
CREATE INDEX "KiorlyPayIntent_subject_idx" ON "KiorlyPayIntent"("subjectType", "subjectId");

-- Refunds asked of Kiorly Pay for till payments (returns, voids, dispensing compensation, late successes). Settled only by PaymentRefundStatusChanged.
CREATE TABLE "KiorlyPayRefund" (
  "id" TEXT NOT NULL,
  "intentId" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'REQUESTED',
  "source" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "KiorlyPayRefund_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "KiorlyPayRefund_status_check" CHECK ("status" IN ('REQUESTED', 'SUCCEEDED', 'FAILED'))
);
CREATE INDEX "KiorlyPayRefund_intentId_idx" ON "KiorlyPayRefund"("intentId");

-- Every signed Kiorly Pay callback received (history, and the dedupe key: eventId).
CREATE TABLE "KiorlyPayEvent" (
  "eventId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "intentId" TEXT NOT NULL,
  "refundId" TEXT,
  "status" TEXT NOT NULL,
  "sequence" INTEGER NOT NULL,
  "outcome" TEXT,
  "data" JSONB NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "KiorlyPayEvent_pkey" PRIMARY KEY ("eventId")
);
CREATE INDEX "KiorlyPayEvent_intentId_idx" ON "KiorlyPayEvent"("intentId");
