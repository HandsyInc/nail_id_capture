-- Pilot v0: blind fit-feedback second link (additive; no changes to existing tables)
CREATE TABLE "FitFeedback" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "clientId" TEXT,
    "participantLabel" TEXT NOT NULL,
    "shape" TEXT NOT NULL,
    "lockedRunRef" JSONB,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "collectedBlind" BOOLEAN NOT NULL DEFAULT true,
    "items" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FitFeedback_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FitFeedback_token_key" ON "FitFeedback"("token");
CREATE INDEX "FitFeedback_clientId_idx" ON "FitFeedback"("clientId");
