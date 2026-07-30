-- CreateEnum
CREATE TYPE "ValidationFeedbackStatus" AS ENUM ('PENDING', 'SUBMITTED');

-- CreateTable
CREATE TABLE "ValidationFeedback" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "lockedPredictionId" TEXT NOT NULL,
    "status" "ValidationFeedbackStatus" NOT NULL DEFAULT 'PENDING',
    "items" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ValidationFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ValidationFeedback_token_key" ON "ValidationFeedback"("token");

-- CreateIndex
CREATE INDEX "ValidationFeedback_clientId_idx" ON "ValidationFeedback"("clientId");

-- CreateIndex
CREATE INDEX "ValidationFeedback_lockedPredictionId_idx" ON "ValidationFeedback"("lockedPredictionId");

-- AddForeignKey
ALTER TABLE "ValidationFeedback" ADD CONSTRAINT "ValidationFeedback_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ValidationFeedback" ADD CONSTRAINT "ValidationFeedback_lockedPredictionId_fkey" FOREIGN KEY ("lockedPredictionId") REFERENCES "LockedPrediction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

