-- Consolidated Try These + Feedback link.
--
-- Groups the ValidationFeedback rows that share one public link — normally
-- three, one per shape, all against the same approved geometry snapshot.
--
-- Additive and non-destructive by design:
--   * nullable, so every existing row is untouched and every existing
--     single-style /try-these/<token> link keeps working exactly as before;
--   * each row keeps its own token, lockedPredictionId, items, status and
--     submittedAt, so a response stays bound to its original locked
--     prediction and shape through the existing foreign key;
--   * no backfill, no data movement, no change to submitted feedback.

-- AlterTable
ALTER TABLE "ValidationFeedback" ADD COLUMN "bundleToken" TEXT;

-- CreateIndex
CREATE INDEX "ValidationFeedback_bundleToken_idx" ON "ValidationFeedback"("bundleToken");
