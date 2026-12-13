-- Validation round label on each capture session (additive; nothing existing changes).
ALTER TABLE "CaptureSession" ADD COLUMN "cohort" TEXT;

-- Label past captures by when the link was made (EST boundaries).
UPDATE "CaptureSession" SET "cohort" = 'Pilot'    WHERE "createdAt" <  '2026-10-01 05:00:00';
UPDATE "CaptureSession" SET "cohort" = 'Cohort 1' WHERE "createdAt" >= '2026-10-01 05:00:00' AND "createdAt" < '2026-11-01 04:00:00';
UPDATE "CaptureSession" SET "cohort" = 'Cohort 2' WHERE "createdAt" >= '2026-11-01 04:00:00' AND "createdAt" < '2026-12-01 05:00:00';
UPDATE "CaptureSession" SET "cohort" = 'Cohort 3' WHERE "createdAt" >= '2026-12-01 05:00:00' AND "createdAt" < '2027-01-01 05:00:00';
