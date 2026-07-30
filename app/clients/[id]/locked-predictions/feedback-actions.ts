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
