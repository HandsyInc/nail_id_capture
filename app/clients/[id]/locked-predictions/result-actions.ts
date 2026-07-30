"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { getOrCreateArtist } from "@/lib/artist";
import { prisma } from "@/lib/prisma";

/**
 * Mints the durable artist-facing result link for one LockedPrediction.
 *
 * Writes only to ResultLink — the LockedPrediction row is read to verify
 * ownership and is never updated, so a locked result stays write-once no
 * matter how many links are issued against it.
 *
 * Idempotent: if a live (non-revoked) link already exists for this
 * prediction it is reused rather than replaced, so a link already sent to
 * an artist never silently stops working.
 */
export async function generateResultLink(clientId: string, lockedPredictionId: string) {
  const artist = await getOrCreateArtist();

  const client = await prisma.client.findFirst({ where: { id: clientId, artistId: artist.id } });
  if (!client) throw new Error("Client not found");

  const prediction = await prisma.lockedPrediction.findFirst({
    where: { id: lockedPredictionId, clientId: client.id },
  });
  if (!prediction) throw new Error("Locked prediction not found");

  const existing = await prisma.resultLink.findFirst({
    where: { lockedPredictionId: prediction.id, revokedAt: null },
  });
  if (existing) {
    revalidatePath(`/clients/${client.id}/locked-predictions`);
    return;
  }

  await prisma.resultLink.create({
    data: {
      token: `res_${randomUUID()}`,
      clientId: client.id,
      lockedPredictionId: prediction.id,
    },
  });

  revalidatePath(`/clients/${client.id}/locked-predictions`);
}

/**
 * Revokes a result link. The row is kept (revokedAt set) rather than
 * deleted, so the record that this link was issued survives. The
 * LockedPrediction it points at is untouched, and a fresh link can be
 * minted afterwards.
 */
export async function revokeResultLink(clientId: string, resultLinkId: string) {
  const artist = await getOrCreateArtist();

  const client = await prisma.client.findFirst({ where: { id: clientId, artistId: artist.id } });
  if (!client) throw new Error("Client not found");

  const link = await prisma.resultLink.findFirst({
    where: { id: resultLinkId, clientId: client.id, revokedAt: null },
  });
  if (!link) throw new Error("Result link not found");

  await prisma.resultLink.update({
    where: { id: link.id },
    data: { revokedAt: new Date() },
  });

  revalidatePath(`/clients/${client.id}/locked-predictions`);
}
