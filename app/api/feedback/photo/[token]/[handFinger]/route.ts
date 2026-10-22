import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { getOrCreateArtist } from "@/lib/artist";
import { getFromR2 } from "@/lib/r2";
import { HAND_FINGERS } from "@/lib/canonical-geometry";

/**
 * GET /api/feedback/photo/[token]/[handFinger]
 *
 * Serves one photo an artist attached to their Try These feedback.
 *
 * FOUNDER-ONLY, deliberately. The photos live in R2 under
 * `try-these-feedback/<token>/<HAND_FINGER>.jpg`, written by the public
 * submit action. Unlike /api/captures/images/[imageId] — which serves
 * participant capture photos with no auth at all — this route requires a
 * signed-in artist AND checks that the feedback belongs to one of their
 * clients, so a leaked token cannot be replayed to pull images.
 *
 * The storage key is rebuilt server-side from the validated token and
 * hand/finger rather than trusted from the request, and the recorded
 * photoKey must match it, so this cannot be used to read arbitrary objects
 * out of the bucket.
 *
 * Read-only: it never writes, and never touches the submission itself.
 */
export async function GET(
  _req: Request,
  { params }: { params: { token: string; handFinger: string } },
) {
  let artist: Awaited<ReturnType<typeof getOrCreateArtist>>;
  try {
    artist = await getOrCreateArtist();
  } catch {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  const handFinger = decodeURIComponent(params.handFinger);
  if (!HAND_FINGERS.includes(handFinger)) {
    return new NextResponse("Unknown finger", { status: 400 });
  }

  const feedback = await prisma.validationFeedback.findUnique({
    where: { token: params.token },
    select: { items: true, client: { select: { artistId: true } } },
  });

  if (!feedback || feedback.client.artistId !== artist.id) {
    // Same response for "no such feedback" and "not yours" — a founder from
    // another account learns nothing about which tokens exist.
    return new NextResponse("Not found", { status: 404 });
  }

  const items = (feedback.items as Record<string, { photoKey?: string | null }> | null) ?? {};
  const recordedKey = items[handFinger]?.photoKey ?? null;
  if (!recordedKey) {
    return new NextResponse("No photo for this finger", { status: 404 });
  }

  const expectedKey = `try-these-feedback/${params.token}/${handFinger}.jpg`;
  if (recordedKey !== expectedKey) {
    return new NextResponse("Photo key mismatch", { status: 409 });
  }

  try {
    const file = await getFromR2(expectedKey);
    return new NextResponse(Buffer.from(file.body), {
      headers: {
        "Content-Type": file.contentType,
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (error) {
    console.error("[feedback/photo] fetch failed", error);
    return new NextResponse("Photo unavailable", { status: 502 });
  }
}
