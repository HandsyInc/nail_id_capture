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
const FIT_PREFERENCES = new Set(['snug', 'true', 'roomy', 'other']);
const SIZING = new Set(['kit', 'tape_coin', 'photos', 'virtual_tool', 'in_person', 'none_yet', 'other']);
const EASE = new Set(['very_easy', 'easy', 'ok', 'difficult', 'very_difficult']);
const PREVENT = new Set(['too_long', 'too_many_photos', 'clients_cant', 'instructions', 'camera_app', 'nothing', 'other']);

export async function POST(
  req: Request,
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
      select: { id: true },
    });

    // End-of-capture answer ("How do you like your press-ons to fit?").
    // Saved separately and never allowed to block the submission: the photos
    // are what matter, and an older client may send no body at all.
    try {
      const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
      const pref = typeof body?.fitPreference === 'string' ? body.fitPreference : null;
      if (pref && FIT_PREFERENCES.has(pref)) {
        const note =
          typeof body?.fitPreferenceNote === 'string' ? body.fitPreferenceNote.trim().slice(0, 500) : '';
        // Start- and end-of-capture survey answers (Dec 10, 2026). Each is
        // kept only if it is one of the known codes; anything else is dropped.
        const codes = (v: unknown, allowed: Set<string>) =>
          Array.isArray(v) ? Array.from(new Set(v.filter((x): x is string => typeof x === 'string' && allowed.has(x)))) : undefined;
        const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null);
        const likely = typeof body?.likelyBefore === 'number' && Number.isInteger(body.likelyBefore)
          && body.likelyBefore >= 1 && body.likelyBefore <= 10 ? body.likelyBefore : undefined;
        const ease = typeof body?.ease === 'string' && EASE.has(body.ease) ? body.ease : undefined;
        await prisma.captureSession.update({
          where: { id: validation.sessionId },
          data: {
            participantAnswers: {
              fitPreference: pref,
              fitPreferenceNote: note || null,
              ...(codes(body?.sizingMethods, SIZING) ? { sizingMethods: codes(body?.sizingMethods, SIZING), sizingOther: text(body?.sizingOther) } : {}),
              ...(likely !== undefined ? { likelyBefore: likely } : {}),
              ...(ease !== undefined ? { ease } : {}),
              ...(codes(body?.prevent, PREVENT) ? { prevent: codes(body?.prevent, PREVENT), preventOther: text(body?.preventOther) } : {}),
              answeredAt: new Date().toISOString(),
            },
          },
          select: { id: true },
        });
      }
    } catch (answerError) {
      console.error('[capture/submit] could not save the fit-preference answer', answerError);
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[capture/submit] error', error);
    return NextResponse.json(
      { error: 'Failed to submit capture session' },
      { status: 500 }
    );
  }
}
