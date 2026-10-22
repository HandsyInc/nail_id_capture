import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getOrCreateArtist } from '@/lib/artist';
import { HAND_FINGERS } from '@/lib/canonical-geometry';

/**
 * POST /api/measure/wz/accept
 *
 * Persists the founder's W(z) click work for a whole session.
 *
 * Until now the W(z) workspace saved nothing at all — no fetch, no POST, no
 * server state. The founder's twelve clicks per finger lived in React state
 * and were lost on refresh; the only way out was a client-side JSON
 * download. This route gives that work a home.
 *
 * ── Where it is written, and why that matters ────────────────────────────
 *
 * GeometryPackage.widthData.wzMeasurements[HAND_FINGER], a sibling of
 * widthData.chordMeasurements.
 *
 * `createAndPrefillDraft` reads ONLY `widthData.chordMeasurements` (for
 * Wmax_mm) and `icData.icMeasurements` (for h_c). Adding a sibling key
 * therefore cannot reach the canonical snapshot, cannot prefill anything,
 * and cannot overwrite a founder-entered value. That is the whole point of
 * this placement.
 *
 * ── What these values are NOT ────────────────────────────────────────────
 *
 * W(z) output is PIXEL geometry. W25_px … W100_px are not, and must never
 * become, the canonical W25–W100 engine inputs: canonical-geometry.ts lists
 * those in FOUNDER_ONLY_FIELDS precisely because there is no validated
 * px→mm conversion for them. Likewise L_px is not canonical L_mm, and the
 * chord route's MRR `length_mm` is not L_mm either. Every record written
 * here carries canonicalUse: 'REFERENCE_ONLY' so that intent survives in
 * the data, not just in this comment.
 *
 * Body JSON:
 *   sessionId  string
 *   images     Array<{
 *     captureImageId, hand, finger, sequenceNumber,
 *     landmarks: { A, B, z0, z25, z50, z75, z100 },
 *     pixels:    { L_px, W0_px, W25_px, W50_px, W75_px, W100_px,
 *                  Wmax_px, Wmax_position_pct, retention_pct },
 *     naturalSize?: { w, h } | null,
 *     stepsCompleted: number
 *   }>
 *
 * Response JSON:
 *   { persisted: true, recordId, saved: number, keys: string[] }
 */

type Point = { x: number; y: number };
type Sidewall = { left: Point | null; right: Point | null };

export type WzMeasurementRecord = {
  captureImageId: string;
  hand: string;
  finger: string;
  sequenceNumber: number | null;
  /** The founder's raw clicks, in natural image pixels. */
  landmarks: {
    A: Point | null;
    B: Point | null;
    z0: Sidewall;
    z25: Sidewall;
    z50: Sidewall;
    z75: Sidewall;
    z100: Sidewall;
  };
  /** Derived pixel geometry — reference only, never an engine input. */
  pixels: {
    L_px: number | null;
    W0_px: number | null;
    W25_px: number | null;
    W50_px: number | null;
    W75_px: number | null;
    W100_px: number | null;
    Wmax_px: number | null;
    Wmax_position_pct: number | null;
    retention_pct: number | null;
  };
  naturalSize: { w: number; h: number } | null;
  stepsCompleted: number;
  /**
   * W(z) is entirely founder-placed — there is no auto-detection, so there
   * is no computer proposal to accept or correct. Recorded explicitly
   * rather than omitted so the absence is a fact rather than a gap.
   */
  provenance: {
    computerProposal: null;
    acceptedProposal: null;
    correctionMagnitude: null;
    attemptCount: number | null;
  };
  method: 'WZ_FOUNDER_CLICK';
  /** Hard marker: these numbers are never auto-applied to canonical fields. */
  canonicalUse: 'REFERENCE_ONLY';
  measuredAt: string;
  acceptedBy: string;
  acceptedAt: string;
};

type IncomingImage = {
  captureImageId?: string;
  hand?: string;
  finger?: string;
  sequenceNumber?: number;
  landmarks?: WzMeasurementRecord['landmarks'];
  pixels?: Partial<WzMeasurementRecord['pixels']>;
  naturalSize?: { w: number; h: number } | null;
  stepsCompleted?: number;
};

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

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

  const { sessionId, images } = body as { sessionId?: string; images?: IncomingImage[] };

  if (!sessionId || !Array.isArray(images) || images.length === 0) {
    return NextResponse.json(
      { error: 'sessionId and a non-empty images array are required' },
      { status: 400 },
    );
  }

  // Ownership — same check every other accept route makes.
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

  const now = new Date().toISOString();
  const records: Record<string, WzMeasurementRecord> = {};

  for (const img of images) {
    if (!img.captureImageId || !img.hand || !img.finger) continue;

    const key = `${img.hand}_${img.finger}`;
    if (!HAND_FINGERS.includes(key)) continue;

    records[key] = {
      captureImageId: img.captureImageId,
      hand: img.hand,
      finger: img.finger,
      sequenceNumber: num(img.sequenceNumber),
      landmarks: img.landmarks ?? {
        A: null,
        B: null,
        z0: { left: null, right: null },
        z25: { left: null, right: null },
        z50: { left: null, right: null },
        z75: { left: null, right: null },
        z100: { left: null, right: null },
      },
      pixels: {
        L_px: num(img.pixels?.L_px),
        W0_px: num(img.pixels?.W0_px),
        W25_px: num(img.pixels?.W25_px),
        W50_px: num(img.pixels?.W50_px),
        W75_px: num(img.pixels?.W75_px),
        W100_px: num(img.pixels?.W100_px),
        Wmax_px: num(img.pixels?.Wmax_px),
        Wmax_position_pct: num(img.pixels?.Wmax_position_pct),
        retention_pct: num(img.pixels?.retention_pct),
      },
      naturalSize: img.naturalSize ?? null,
      stepsCompleted: num(img.stepsCompleted) ?? 0,
      provenance: {
        computerProposal: null,
        acceptedProposal: null,
        correctionMagnitude: null,
        attemptCount: null,
      },
      method: 'WZ_FOUNDER_CLICK',
      canonicalUse: 'REFERENCE_ONLY',
      measuredAt: now,
      acceptedBy: artist.id,
      acceptedAt: now,
    };
  }

  if (Object.keys(records).length === 0) {
    return NextResponse.json(
      { error: 'No valid measurements in payload' },
      { status: 400 },
    );
  }

  // Same GeometryPackage auto-provisioning as the other accept routes, so
  // W(z) can be saved even if it happens to run before chord.
  const gp = await prisma.geometryPackage.findFirst({
    where: { captureSessionId: sessionId, isCurrent: true },
    orderBy: { version: 'desc' },
    select: { id: true, widthData: true },
  });

  if (gp) {
    const existing = (gp.widthData as Record<string, unknown> | null) ?? {};
    const wzMeasurements: Record<string, WzMeasurementRecord> =
      (existing.wzMeasurements as Record<string, WzMeasurementRecord>) ?? {};

    for (const [key, record] of Object.entries(records)) {
      wzMeasurements[key] = record;
    }

    await prisma.geometryPackage.update({
      where: { id: gp.id },
      // Spreading `existing` first preserves chordMeasurements untouched —
      // this route must never disturb the chord widths Wmax_mm prefills from.
      data: { widthData: { ...existing, wzMeasurements } as any },
    });

    return NextResponse.json({
      persisted: true,
      recordId: gp.id,
      saved: Object.keys(records).length,
      keys: Object.keys(records),
    });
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
      widthData: { wzMeasurements: records } as any,
    },
  });

  return NextResponse.json({
    persisted: true,
    recordId: newGp.id,
    saved: Object.keys(records).length,
    keys: Object.keys(records),
  });
}
