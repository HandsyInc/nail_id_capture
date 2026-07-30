-- CreateEnum
CREATE TYPE "GeometrySnapshotStatus" AS ENUM ('DRAFT', 'APPROVED');

-- CreateEnum
CREATE TYPE "EngineShape" AS ENUM ('ALMOND', 'COFFIN', 'STILETTO');

-- CreateTable
CREATE TABLE "CanonicalGeometrySnapshot" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "geometryPackageId" TEXT,
    "version" INTEGER NOT NULL,
    "isCurrent" BOOLEAN NOT NULL DEFAULT false,
    "status" "GeometrySnapshotStatus" NOT NULL DEFAULT 'DRAFT',
    "source" TEXT NOT NULL DEFAULT 'HGL / founder-confirmed',
    "fingerValues" JSONB NOT NULL,
    "approvedAt" TIMESTAMP(3),
    "approvedByArtistId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CanonicalGeometrySnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LockedPrediction" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "shape" "EngineShape" NOT NULL,
    "engineIdentifier" TEXT NOT NULL,
    "engineFileSha256" TEXT NOT NULL,
    "enginePath" TEXT NOT NULL,
    "results" JSONB NOT NULL,
    "runAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "runByArtistId" TEXT,

    CONSTRAINT "LockedPrediction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CanonicalGeometrySnapshot_clientId_isCurrent_idx" ON "CanonicalGeometrySnapshot"("clientId", "isCurrent");

-- CreateIndex
CREATE UNIQUE INDEX "CanonicalGeometrySnapshot_clientId_version_key" ON "CanonicalGeometrySnapshot"("clientId", "version");

-- CreateIndex
CREATE INDEX "LockedPrediction_clientId_idx" ON "LockedPrediction"("clientId");

-- CreateIndex
CREATE INDEX "LockedPrediction_snapshotId_idx" ON "LockedPrediction"("snapshotId");

-- AddForeignKey
ALTER TABLE "CanonicalGeometrySnapshot" ADD CONSTRAINT "CanonicalGeometrySnapshot_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CanonicalGeometrySnapshot" ADD CONSTRAINT "CanonicalGeometrySnapshot_geometryPackageId_fkey" FOREIGN KEY ("geometryPackageId") REFERENCES "GeometryPackage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CanonicalGeometrySnapshot" ADD CONSTRAINT "CanonicalGeometrySnapshot_approvedByArtistId_fkey" FOREIGN KEY ("approvedByArtistId") REFERENCES "Artist"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LockedPrediction" ADD CONSTRAINT "LockedPrediction_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LockedPrediction" ADD CONSTRAINT "LockedPrediction_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "CanonicalGeometrySnapshot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LockedPrediction" ADD CONSTRAINT "LockedPrediction_runByArtistId_fkey" FOREIGN KEY ("runByArtistId") REFERENCES "Artist"("id") ON DELETE SET NULL ON UPDATE CASCADE;

