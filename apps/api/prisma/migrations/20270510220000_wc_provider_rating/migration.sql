-- S08: the public Kiorex rating per provider (ProviderRatingUpdated, contracts 1.67.0). Additive; numbers and ids only.
CREATE TABLE "ProviderRating" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "ratingId" TEXT NOT NULL, "providerRef" TEXT NOT NULL, "average" DECIMAL(3,2) NOT NULL, "count" INTEGER NOT NULL, "distribution" JSONB NOT NULL, "dimensions" JSONB NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL, "lastEventId" TEXT NOT NULL, "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProviderRating_pkey" PRIMARY KEY ("id"), CONSTRAINT "ProviderRating_numbers" CHECK ("average" BETWEEN 0 AND 5 AND "count" >= 0));
CREATE UNIQUE INDEX "ProviderRating_orgId_ratingId_key" ON "ProviderRating"("orgId", "ratingId");
CREATE TABLE "ProviderRatingEvent" ("id" TEXT NOT NULL, "eventId" TEXT NOT NULL, "orgId" TEXT NOT NULL, "ratingId" TEXT NOT NULL, "outcome" TEXT NOT NULL, "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "ProviderRatingEvent_pkey" PRIMARY KEY ("id"));
-- per organisation: one organisation can never pre-claim another's event id
CREATE UNIQUE INDEX "ProviderRatingEvent_orgId_eventId_key" ON "ProviderRatingEvent"("orgId", "eventId");
-- Kiorex response ids are unique per organisation here (as the rating event ids): one organisation never blocks another's id
DROP INDEX IF EXISTS "FeedbackResponse_responseRef_key";
CREATE UNIQUE INDEX "FeedbackResponse_orgId_responseRef_key" ON "FeedbackResponse"("orgId", "responseRef");
