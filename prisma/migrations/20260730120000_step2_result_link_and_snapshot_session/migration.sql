-- Roadmap Step 2 — additive only. No column is dropped, no data is rewritten,
-- and every new column is nullable, so existing rows remain valid as-is.

-- 1. Provenance: which CaptureSession the founder was reviewing when a
--    snapshot was drafted. Nullable — existing snapshots have no session
--    recorded and are deliberately left untouched.
ALTER TABLE "CanonicalGeometrySnapshot" ADD COLUMN "captureSessionId" TEXT;

ALTER TABLE "CanonicalGeometrySnapshot"
  ADD CONSTRAINT "CanonicalGeometrySnapshot_captureSessionId_fkey"
  FOREIGN KEY ("captureSessionId") REFERENCES "CaptureSession"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- 2. Durable artist-facing result link. A separate table rather than a column
--    on "LockedPrediction", so minting or revoking a link never UPDATEs a
--    locked prediction row.
CREATE TABLE "ResultLink" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "lockedPredictionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "ResultLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ResultLink_token_key" ON "ResultLink"("token");
CREATE INDEX "ResultLink_clientId_idx" ON "ResultLink"("clientId");
CREATE INDEX "ResultLink_lockedPredictionId_idx" ON "ResultLink"("lockedPredictionId");

ALTER TABLE "ResultLink"
  ADD CONSTRAINT "ResultLink_clientId_fkey"
  FOREIGN KEY ("clientId") REFERENCES "Client"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ResultLink"
  ADD CONSTRAINT "ResultLink_lockedPredictionId_fkey"
  FOREIGN KEY ("lockedPredictionId") REFERENCES "LockedPrediction"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
