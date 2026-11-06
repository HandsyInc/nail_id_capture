import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { rejectionStatus, validateCaptureToken } from "@/lib/capture-token";
import { TOTAL_SHOTS } from "@/lib/capture-v2/shot-spec";

/**
 * POST /api/capture/[token]/submit
 *
 * Finalizes a capture session. Images are uploaded individually — straight
 * to R2 via presigned URL, then committed here as metadata — as each shot
 * is taken, so by the time this is called the work is already done and
 * this endpoint only flips the session to SUBMITTED.
 *
 * It refuses to do so unless all TOTAL_SHOTS images are actually present.
 * Marking a session SUBMITTED is the signal the founder measures from; a
 * session that says "submitted" while missing shots would send someone to
 * measure an incomplete capture.
 */
export async function POST(
  _req: Request,
  { params }: { params: { token: string } }
) {
  try {
    const validation = await validateCaptureToken(params.token);
    if (!validation.ok) {
      return NextResponse.json(
        { error: validation.message, code: validation.code },
        { status: rejectionStatus(validation.code) }
      );
    }

    console.log('[capture/submit] finalizing session', params.token);

    // A recapture link is complete once the photos it asked for are in;
    // a normal link needs all TOTAL_SHOTS.
    const plan = validation.shotIndexes;
    const expected = plan ? plan.length : TOTAL_SHOTS;
    const imageCount = await prisma.captureImage.count({
      where: plan
        ? { sessionId: validation.sessionId, sequenceNumber: { in: plan } }
        : { sessionId: validation.sessionId },
    });

    if (imageCount < expected) {
      return NextResponse.json(
        {
          error: `Only ${imageCount} of ${expected} photos have been received. Please retry the missing shots before finishing.`,
          code: 'INCOMPLETE',
          received: imageCount,
          expected,
        },
        { status: 409 }
      );
    }

    await prisma.captureSession.update({
      where: { id: validation.sessionId },
      data: {
        status: 'SUBMITTED',
        submittedAt: new Date(),
      },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[capture/submit] error', error);
    return NextResponse.json(
      { error: 'Failed to submit capture session' },
      { status: 500 }
    );
  }
}
