-- S08 follow-up: answers arrive from the shared Kiorex survey page (contracts 1.63.0); Kiorex's response id makes the delivery idempotent. Additive.
ALTER TABLE "FeedbackResponse" ADD COLUMN "responseRef" TEXT;
CREATE UNIQUE INDEX "FeedbackResponse_responseRef_key" ON "FeedbackResponse"("responseRef");
