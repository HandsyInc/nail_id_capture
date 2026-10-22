"use server";

import { randomUUID } from "crypto";
import { redirect } from "next/navigation";

import { getOrCreateArtist } from "@/lib/artist";
import { prisma } from "@/lib/prisma";
import { SHAPES } from "@/lib/fit/contract";

/**
 * Mint a blind fit-feedback link for a client.
 *
 * Mirrors startCaptureSession: creates a token-gated row and redirects back.
 * The token is "fit_<uuid>" — a PUBLIC link token, distinct from any DB id.
 * `lockedRunRef` binds the submission to the locked prediction for the join;
 * it is NEVER shown on the public /fit/[token] page.
 */
export async function startFitFeedbackSession(formData: FormData) {
  const artist = await getOrCreateArtist();

  const clientId = String(formData.get("clientId") || "");
  const participantLabel = String(formData.get("participantLabel") || "").trim();
  const shape = String(formData.get("shape") || "");
  const lockedRunFile = String(formData.get("lockedRunFile") || "").trim();
  const lockedRunSha = String(formData.get("lockedRunSha") || "").trim();

  const client = await prisma.client.findFirst({
    where: { id: clientId, artistId: artist.id },
  });
  if (!client) throw new Error("Client not found");
  if (!(SHAPES as readonly string[]).includes(shape)) throw new Error("Invalid shape");

  const token = `fit_${randomUUID()}`;

  await prisma.fitFeedback.create({
    data: {
      token,
      clientId: client.id,
      participantLabel: participantLabel || client.name,
      shape,
      lockedRunRef: lockedRunFile ? { file: lockedRunFile, sha256: lockedRunSha || null } : undefined,
      expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 30),
    },
  });

  // Redirect back to the generator with the token so the artist can copy the link.
  redirect(`/dashboard/fit/new?client=${client.id}&token=${token}`);
}
