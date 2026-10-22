"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { getOrCreateArtist } from "@/lib/artist";
import { prisma } from "@/lib/prisma";

/**
 * Mints a quick validation-feedback link for one LockedPrediction. Tied via
 * a real foreign key (lockedPredictionId), never a loose file reference —
 * the join to shape/snapshot/engine version/hash is exact and automatic.
 * The frozen LockedPrediction row itself is never touched.
 */
export async function generateValidationFeedbackLink(clientId: string, lockedPredictionId: string) {
  const artist = await getOrCreateArtist();

  const client = await prisma.client.findFirst({ where: { id: clientId, artistId: artist.id } });
  if (!client) throw new Error("Client not found");

  const prediction = await prisma.lockedPrediction.findFirst({
    where: { id: lockedPredictionId, clientId: client.id },
  });
  if (!prediction) throw new Error("Locked prediction not found");

  const token = `try_${randomUUID()}`;

  await prisma.validationFeedback.create({
    data: {
      token,
      clientId: client.id,
      lockedPredictionId: prediction.id,
      expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 30),
    },
  });

  revalidatePath(`/clients/${client.id}/locked-predictions`);
}

/**
 * Mints ONE consolidated Try These + Feedback link covering every shape
 * already locked against a given approved snapshot.
 *
 * Creates one ValidationFeedback row per prediction, all sharing a
 * bundleToken. Each row keeps its own token, lockedPredictionId, items and
 * status, so a response is bound to its original prediction and shape by
 * the existing foreign key rather than by anything this function asserts.
 *
 * What it deliberately does NOT do:
 *   - never reruns or edits the engine, and never touches a
 *     LockedPrediction row;
 *   - never mutates an existing ValidationFeedback row, submitted or not.
 *     Single-style links minted earlier keep working side by side;
 *   - never picks a shape for the founder. Whatever is locked is what the
 *     artist sees; a snapshot with two shapes yields a two-shape link.
 *
 * Idempotent: if a live (unexpired, not-yet-submitted) bundle already
 * covers this snapshot, its token is reused rather than minting a second
 * link for the same work.
 */
export async function generateCombinedFeedbackLink(clientId: string, snapshotId: string) {
  const artist = await getOrCreateArtist();

  const client = await prisma.client.findFirst({ where: { id: clientId, artistId: artist.id } });
  if (!client) throw new Error("Client not found");

  const snapshot = await prisma.canonicalGeometrySnapshot.findFirst({
    where: { id: snapshotId, clientId: client.id },
    select: { id: true, status: true, version: true },
  });
  if (!snapshot) throw new Error("Snapshot not found");
  if (snapshot.status !== "APPROVED") {
    throw new Error("Only an approved snapshot can carry a combined feedback link.");
  }

  const predictions = await prisma.lockedPrediction.findMany({
    where: { snapshotId: snapshot.id, clientId: client.id },
    orderBy: { runAt: "desc" },
    select: { id: true, shape: true },
  });

  if (predictions.length === 0) {
    throw new Error("No locked predictions for this snapshot yet — run the engine first.");
  }

  // One row per SHAPE, newest run wins. Re-running a shape should not put two
  // versions of the same style in front of the artist.
  const newestByShape = new Map<string, string>();
  for (const p of predictions) {
    if (!newestByShape.has(p.shape)) newestByShape.set(p.shape, p.id);
  }
  const predictionIds = [...newestByShape.values()];

  // Reuse a live bundle rather than minting a duplicate.
  const existing = await prisma.validationFeedback.findFirst({
    where: {
      clientId: client.id,
      bundleToken: { not: null },
      status: "PENDING",
      expiresAt: { gt: new Date() },
      lockedPrediction: { snapshotId: snapshot.id },
    },
    select: { bundleToken: true },
  });

  if (existing?.bundleToken) {
    revalidatePath(`/clients/${client.id}/locked-predictions`);
    return;
  }

  const bundleToken = `set_${randomUUID()}`;
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30);

  await prisma.validationFeedback.createMany({
    data: predictionIds.map((lockedPredictionId) => ({
      token: `try_${randomUUID()}`,
      bundleToken,
      clientId: client.id,
      lockedPredictionId,
      expiresAt,
    })),
  });

  revalidatePath(`/clients/${client.id}/locked-predictions`);
  revalidatePath(`/clients/${client.id}/feedback`);
}
