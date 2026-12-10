-- Answers a participant gives at the end of a capture (Dec 5, 2026: "How do you
-- like your press-ons to fit?" - snug / true to size / roomy / other + note).
--
-- Additive and non-destructive: one nullable JSON column, no backfill, every
-- existing session untouched. JSON so later end-of-capture questions need no
-- further migration.

-- AlterTable
ALTER TABLE "CaptureSession" ADD COLUMN "participantAnswers" JSONB;
