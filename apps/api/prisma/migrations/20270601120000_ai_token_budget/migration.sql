-- Daily AI token budget per organisation, shared by every API instance. Additive.
CREATE TABLE "AiTokenBudget" (
  "orgId" TEXT NOT NULL,
  "day" TEXT NOT NULL,
  "used" INTEGER NOT NULL CHECK ("used" >= 0),
  CONSTRAINT "AiTokenBudget_pkey" PRIMARY KEY ("orgId", "day")
);
