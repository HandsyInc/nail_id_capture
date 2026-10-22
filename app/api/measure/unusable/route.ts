import { NextResponse } from 'next/server';

import { prisma } from '@/lib/prisma';
import { getOrCreateArtist } from '@/lib/artist';
import {
  STAGE_TO_COLUMN,
  STAGE_TO_IMAGE_TYPE,
  STAGE_TO_RECAPTURE_VIEW,
  UNUSABLE_COLLECTION,
  isUnusableReason,
  isUnusableStage,
  type UnusableRecord,
} from '@/lib/measure/unusable';

/**
 * POST /api/measure/unusable
 *
 * Marks one (finger, stage) source image unusable, or clears that mark.
 *
 * Writes NO measurement. The record lands on the same GeometryPackage as
 * the measurements, in that stage's own column under the sibling key
 * `unusable` — the same placement pattern as wzMeasurements beside
 * chordMeasurements, and for the same reason: every existing reader looks
 * up a specific collection name, so a new sibling cannot reach the
 * canonical snapshot, the prefill, or the frozen engine.
 *
 * Body JSON:
 *   captureImageId  string
 *   sessionId       string
 *   stage           'chord' | 'transverse' | 'longitudinal'
 *   reason          WRONG_FINGER | BLURRY | TOO_SMALL | BAD_ANGLE | OTHER
 *   note?           string
 *   clear?          boolean   — remove an existing mark instead of adding one
 *
 * Deliberately mirrors /api/measure/{chord,transverse,longitudinal}/accept:
 * same auth, same session-ownership check, same GeometryPackage
 * auto-provisioning, same HAND_FINGER keying.
 */
export async function POST(req: Request) {
  let artist: Awaited<ReturnType<typeof getOrCreateArtist>>;
  try {
    artist = await getOrCreateArtist();
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  if (!body) {
    return NextResponse.json({ error: 'Malformed request body' }, { status: 400 });
  }

  const { captureImageId, sessionId, stage, reason, note = null, clear = false } = body as {
    captureImageId?: string;
    sessionId?: string;
    stage?: string;
    reason?: string;
    note?: string | null;
    clear?: boolean;
  };

  if (!captureImageId || !sessionId) {
    return NextResponse.json(
      { error: 'captureImageId and sessionId are required' },
      { status: 400 },
    );
  }
  if (!isUnusableStage(stage)) {
    return NextResponse.json(
      { error: 'stage must be chord, transverse or longitudinal' },
      { status: 400 },
    );
  }
  // A reason is required to MARK, but not to clear one.
  if (!clear && !isUnusableReason(reason)) {
    return NextResponse.json({ error: 'A valid reason is required' }, { status: 400 });
  }

  const capture = await prisma.captureImage.findUnique({
    where: { id: captureImageId },
    select: { hand: true, finger: true, imageType: true },
  });

  if (!capture) {
    return NextResponse.json(
      { error: `CaptureImage ${captureImageId} not found` },
      { status: 404 },
    );
  }

  // The mark says "this image cannot serve THIS stage", so the image must
  // actually be the kind that stage measures. Guards against a stage/image
  // mismatch producing a recapture request for the wrong view.
  if (capture.imageType !== STAGE_TO_IMAGE_TYPE[stage]) {
    return NextResponse.json(
      {
        error: `${stage} measures ${STAGE_TO_IMAGE_TYPE[stage]} images; this is ${capture.imageType}`,
      },
      { status: 422 },
    );
  }

  const session = await prisma.captureSession.findFirst({
    where: { id: sessionId, artistId: artist.id },
    select: { id: true, handsyFitId: true },
  });

  if (!session) {
    return NextResponse.json(
      { error: 'Session not found or not owned by current artist' },
      { status: 403 },
    );
  }

  const key = `${capture.hand}_${capture.finger}`;
  const column = STAGE_TO_COLUMN[stage];

  const gp = await prisma.geometryPackage.findFirst({
    where: { captureSessionId: sessionId, isCurrent: true },
    orderBy: { version: 'desc' },
    select: { id: true, widthData: true, icData: true, longitudinalData: true },
  });

  const now = new Date().toISOString();

  const record: UnusableRecord | null = clear
    ? null
    : {
        captureImageId,
        hand: capture.hand,
        finger: capture.finger,
        stage,
        // Derived here, never taken from the client, so the recapture view
        // can only ever be the one this stage actually needs.
        view: STAGE_TO_RECAPTURE_VIEW[stage],
        reason: reason as UnusableRecord['reason'],
        note: typeof note === 'string' && note.trim() !== '' ? note.trim() : null,
        markedBy: artist.id,
        markedAt: now,
        kind: 'UNUSABLE_SOURCE_IMAGE',
      };

  if (gp) {
    const existing = ((gp as Record<string, unknown>)[column] as Record<string, unknown> | null) ?? {};
    const marks: Record<string, UnusableRecord> =
      (existing[UNUSABLE_COLLECTION] as Record<string, UnusableRecord>) ?? {};

    if (clear) delete marks[key];
    else marks[key] = record as UnusableRecord;

    await prisma.geometryPackage.update({
      where: { id: gp.id },
      // Spreading `existing` first keeps this stage's measurements — and, in
      // widthData's case, chordMeasurements and wzMeasurements — untouched.
      data: { [column]: { ...existing, [UNUSABLE_COLLECTION]: marks } as any },
    });

    return NextResponse.json({
      persisted: true,
      cleared: clear,
      recordId: gp.id,
      key,
      stage,
    });
  }

  // Clearing a mark when no GeometryPackage exists is a no-op, not an error.
  if (clear) {
    return NextResponse.json({ persisted: false, cleared: true, key, stage });
  }

  let handsyFitId = session.handsyFitId ?? null;
  if (!handsyFitId) {
    const hf = await prisma.handsyFit.create({
      data: { publicIdentifier: `hf-auto-${sessionId}` },
    });
    handsyFitId = hf.id;
    await prisma.captureSession.update({
      where: { id: sessionId },
      data: { handsyFitId },
    });
  }

  const newGp = await prisma.geometryPackage.create({
    data: {
      handsyFitId,
      captureSessionId: sessionId,
      version: 1,
      isCurrent: true,
      pipelineVersion: 'founder-measure-v1',
      [column]: { [UNUSABLE_COLLECTION]: { [key]: record } } as any,
    },
  });

  return NextResponse.json({
    persisted: true,
    cleared: false,
    recordId: newGp.id,
    key,
    stage,
  });
}
