-- S08 patient feedback and complaints (vertical world-class wave 2). Additive.
CREATE TABLE "FeedbackSurvey" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "version" INTEGER NOT NULL, "questions" JSONB NOT NULL, "lowNps" INTEGER NOT NULL DEFAULT 6, "lowRating" INTEGER NOT NULL DEFAULT 2, "active" BOOLEAN NOT NULL DEFAULT true, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "FeedbackSurvey_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "FeedbackSurvey_orgId_version_key" ON "FeedbackSurvey"("orgId", "version");
CREATE TABLE "FeedbackInvitation" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "saleId" TEXT NOT NULL, "patientId" TEXT NOT NULL, "token" TEXT NOT NULL, "sentAt" TIMESTAMP(3), "respondedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "FeedbackInvitation_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "FeedbackInvitation_token_key" ON "FeedbackInvitation"("token");
CREATE UNIQUE INDEX "FeedbackInvitation_orgId_saleId_key" ON "FeedbackInvitation"("orgId", "saleId");
CREATE TABLE "FeedbackResponse" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "surveyId" TEXT NOT NULL, "surveyVersion" INTEGER NOT NULL, "invitationId" TEXT NOT NULL, "patientId" TEXT NOT NULL, "answers" JSONB NOT NULL, "npsScore" INTEGER, "rating" INTEGER, "lowScore" BOOLEAN NOT NULL DEFAULT false, "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "FeedbackResponse_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "FeedbackResponse_invitationId_key" ON "FeedbackResponse"("invitationId");
CREATE INDEX "FeedbackResponse_orgId_submittedAt_idx" ON "FeedbackResponse"("orgId", "submittedAt");
CREATE TABLE "ComplaintTicket" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "visitRef" TEXT NOT NULL, "patientId" TEXT NOT NULL, "source" TEXT NOT NULL, "state" TEXT NOT NULL DEFAULT 'OPEN', "summary" TEXT, "ownerId" TEXT, "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "ackDueAt" TIMESTAMP(3) NOT NULL, "resolveDueAt" TIMESTAMP(3) NOT NULL, "reopenCount" INTEGER NOT NULL DEFAULT 0, "history" JSONB NOT NULL DEFAULT '[]',
  CONSTRAINT "ComplaintTicket_pkey" PRIMARY KEY ("id"), CONSTRAINT "ComplaintTicket_state_check" CHECK ("state" IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'CLOSED')), CONSTRAINT "ComplaintTicket_source_check" CHECK ("source" IN ('LOW_SCORE', 'DIRECT')));
CREATE UNIQUE INDEX "ComplaintTicket_orgId_visitRef_key" ON "ComplaintTicket"("orgId", "visitRef");
CREATE INDEX "ComplaintTicket_orgId_state_idx" ON "ComplaintTicket"("orgId", "state");
