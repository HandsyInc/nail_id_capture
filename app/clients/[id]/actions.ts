"use server";

import { randomUUID } from "crypto";
import { redirect } from "next/navigation";

import { getOrCreateArtist } from "@/lib/artist";
import { prisma } from "@/lib/prisma";
import type { RecaptureTarget } from "@/lib/recapture";
import { CURRENT_COHORT, isKnownCohort } from "@/lib/cohort";
export async function startCaptureSession(clientId: string, formData?: FormData) {
  const artist = await getOrCreateArtist();

  const client = await prisma.client.findFirst({
    where: {
      id: clientId,
      artistId: artist.id,
    },
  });

  if (!client) {
    throw new Error("Client not found");
  }

  const picked = formData?.get("cohort");
  const cohort = isKnownCohort(picked) ? picked : CURRENT_COHORT;

  // One open link per person per round. An unused link from an earlier round,
  // or one that has expired, no longer blocks a new link for this round.
  const existingPendingSession = await prisma.captureSession.findFirst({
    where: {
      clientId: client.id,
      artistId: artist.id,
      type: "INITIAL",
      status: "PENDING",
      cohort,
      captureLinkExpiresAt: { gt: new Date() },
    },
  });

  if (existingPendingSession) {
    redirect(`/clients/${client.id}`);
  }

  const token = `cap_${randomUUID()}`;

  await prisma.captureSession.create({
    data: {
      clientId: client.id,
      artistId: artist.id,
      cohort,
      captureLinkToken: token,
      captureLinkExpiresAt: new Date(
        Date.now() + 1000 * 60 * 60 * 24 * 30
      ),
    },
  });

  redirect(`/clients/${client.id}`);
}

/**
 * Removes a capture link that was never used: still PENDING with no photos.
 * Anything with photos, measurements or a submission is refused.
 */
export async function renameClient(clientId: string, formData: FormData) {
  const artist = await getOrCreateArtist();
  const name = String(formData.get("name") || "").trim();
  const emailRaw = formData.get("email");
  if (!name) throw new Error("Name can't be empty");
  const client = await prisma.client.findFirst({ where: { id: clientId, artistId: artist.id } });
  if (!client) throw new Error("Client not found");
  await prisma.client.update({ where: { id: client.id }, data: { name } });

  if (emailRaw !== null) {
    const email = String(emailRaw).trim();
    const oldEmail = (client.email || "").trim();
    if (email !== oldEmail) {
      // Change it on this person's other profiles too (same old email), so the
      // dashboard keeps them grouped as one person.
      const ids = oldEmail
        ? (
            await prisma.client.findMany({
              where: { artistId: artist.id, email: { equals: oldEmail, mode: "insensitive" } },
              select: { id: true },
            })
          ).map((c) => c.id)
        : [];
      await prisma.client.updateMany({
        where: { artistId: artist.id, id: { in: [...new Set([client.id, ...ids])] } },
        data: { email: email || null },
      });
    }
  }
  redirect(`/clients/${clientId}`);
}

export async function deleteEmptyClient(clientId: string) {
  const artist = await getOrCreateArtist();
  const client = await prisma.client.findFirst({
    where: { id: clientId, artistId: artist.id },
    include: {
      _count: {
        select: {
          captureSessions: true,
          recommendations: true,
          geometrySnapshots: true,
          lockedPredictions: true,
          validationFeedback: true,
          resultLinks: true,
        },
      },
    },
  });
  if (!client) throw new Error("Client not found");
  const total = Object.values(client._count).reduce((a, b) => a + b, 0);
  if (total > 0) throw new Error("Only a client with no captures or links can be deleted");
  await prisma.client.delete({ where: { id: client.id } });
  redirect("/dashboard");
}

export async function deleteUnusedCaptureLink(clientId: string, sessionId: string) {
  const artist = await getOrCreateArtist();

  const session = await prisma.captureSession.findFirst({
    where: { id: sessionId, clientId, artistId: artist.id },
    include: {
      _count: {
        select: { images: true, geometryPackages: true, geometrySnapshots: true, recaptureSessions: true },
      },
    },
  });

  if (!session) throw new Error("Capture link not found");
  const c = session._count;
  if (session.status !== "PENDING" || c.images + c.geometryPackages + c.geometrySnapshots + c.recaptureSessions > 0) {
    throw new Error("Only an unused link (no photos yet) can be removed");
  }

  await prisma.captureSession.delete({ where: { id: session.id } });
  redirect(`/clients/${clientId}`);
}

export async function startRecaptureSession({
  clientId,
  parentCaptureSessionId,
  recaptureReason,
  recaptureNote,
  recaptureTargets,
}: {
  clientId: string;
  parentCaptureSessionId: string;
  recaptureReason: "PHOTO_ISSUE" | "MEASUREMENT_CONFIRMATION" | "OTHER";
  recaptureNote?: string;
  recaptureTargets: RecaptureTarget[];
}) {
  const artist = await getOrCreateArtist();

  const client = await prisma.client.findFirst({
    where: {
      id: clientId,
      artistId: artist.id,
    },
  });

  if (!client) {
    throw new Error("Client not found");
  }

  const parentCaptureSession = await prisma.captureSession.findFirst({
    where: {
      id: parentCaptureSessionId,
      clientId: client.id,
      artistId: artist.id,
    },
  });

  if (!parentCaptureSession) {
    throw new Error("Parent capture session not found");
  }

  const token = `rec_${randomUUID()}`;

  await prisma.captureSession.create({
    data: {
      clientId: client.id,
      artistId: artist.id,
      handsyFitId: parentCaptureSession.handsyFitId,
      type: "RECAPTURE",
      status: "PENDING",
      cohort: parentCaptureSession.cohort,
      captureLinkToken: token,
      captureLinkExpiresAt: new Date(
        Date.now() + 1000 * 60 * 60 * 24 * 30
      ),
      parentCaptureSessionId: parentCaptureSession.id,
      recaptureReason,
      recaptureNote,
      recaptureTargets,
    },
  });

  redirect(`/clients/${client.id}`);
}
export async function createRecommendation(clientId: string, formData: FormData) {
  const artist = await getOrCreateArtist();

  const client = await prisma.client.findFirst({
    where: {
      id: clientId,
      artistId: artist.id,
    },
  });

  if (!client) {
    throw new Error("Client not found");
  }

  const productId = String(formData.get("productId"));

  await prisma.recommendation.create({
    data: {
      artist: {
  connect: { id: artist.id },
},
client: {
  connect: { id: client.id },
},
product: {
  connect: { id: productId },
},
      sizesLeft: {
        thumb: String(formData.get("leftThumb") || ""),
        index: String(formData.get("leftIndex") || ""),
        middle: String(formData.get("leftMiddle") || ""),
        ring: String(formData.get("leftRing") || ""),
        pinky: String(formData.get("leftPinky") || ""),
      },
      sizesRight: {
        thumb: String(formData.get("rightThumb") || ""),
        index: String(formData.get("rightIndex") || ""),
        middle: String(formData.get("rightMiddle") || ""),
        ring: String(formData.get("rightRing") || ""),
        pinky: String(formData.get("rightPinky") || ""),
      },
    },
  });

  redirect(`/clients/${client.id}`);
}