import { prisma } from '@/lib/prisma';

import {
  STAGE_TO_COLUMN,
  UNUSABLE_COLLECTION,
  type UnusableReason,
  type UnusableRecord,
  type UnusableStage,
} from './unusable';

/**
 * Server-side reader for unusable marks.
 *
 * Kept in its own module because `unusable.ts` is imported by
 * UnusableControl, a client component — pulling Prisma into that import
 * graph would drag the database client into the browser bundle.
 *
 * Read-only. Returns marks keyed by captureImageId, which is what the
 * measurement workspaces address images by, so a reload shows exactly what
 * was marked before it.
 */
export type UnusableMarks = Record<string, { reason: UnusableReason; note: string | null }>;

/**
 * A previously accepted measurement, restored for DISPLAY only.
 *
 * Deliberately NOT the full in-memory result type. An accepted result holds
 * things that were never persisted — the overlay image, the D4.8 diagnostic
 * block, the raw contour — and fabricating those to satisfy a type would be
 * how a null slips into a `.toFixed()`. This carries only values that are
 * genuinely stored, every one nullable, so a missing field renders as "—"
 * rather than throwing.
 *
 * Nothing is recomputed. No measurement math runs here; these are the exact
 * numbers the accept route wrote.
 */
export type RestoredMeasurement = Record<string, number | null>;
export type RestoredMeasurements = Record<string, RestoredMeasurement>;

/** Which stored fields each stage's summary UI displays. */
const RESTORED_FIELDS: Record<UnusableStage, string[]> = {
  chord: ['width_mm', 'length_mm'],
  // icPx is derived at measure time and never persisted — omitted on
  // purpose, and rendered as "—" for a restored row.
  transverse: ['icMm', 'chordWidthMm', 'sagittaMm', 'arcScore'],
  longitudinal: [
    'lengthMm',
    'heightMm',
    'hOverL',
    'apexPositionPercent',
    'chordLengthPx',
    'heightPx',
  ],
};

const MEASUREMENT_COLLECTION: Record<UnusableStage, string> = {
  chord: 'chordMeasurements',
  transverse: 'icMeasurements',
  longitudinal: 'longitudinalMeasurements',
};

/**
 * Measurements already accepted for this stage, keyed by captureImageId.
 *
 * Strictly read-only. The workspaces held accepted state in memory only, so
 * a reload or dev-server restart made already-measured fingers look
 * unmeasured. This reads back what the accept routes already wrote — it
 * does not re-measure, re-derive, or write anything.
 */
export async function readAcceptedMeasurements(
  sessionId: string,
  stage: UnusableStage,
): Promise<RestoredMeasurements> {
  const gp = await prisma.geometryPackage.findFirst({
    where: { captureSessionId: sessionId, isCurrent: true },
    orderBy: { version: 'desc' },
    select: { widthData: true, icData: true, longitudinalData: true },
  });

  if (!gp) return {};

  const column = (gp as Record<string, unknown>)[STAGE_TO_COLUMN[stage]] as
    | Record<string, unknown>
    | null;
  const bag = (column?.[MEASUREMENT_COLLECTION[stage]] ?? {}) as Record<
    string,
    Record<string, unknown>
  >;

  const out: RestoredMeasurements = {};
  for (const record of Object.values(bag)) {
    const imageId = record?.captureImageId;
    if (typeof imageId !== 'string') continue;

    const summary: RestoredMeasurement = {};
    for (const field of RESTORED_FIELDS[stage]) {
      const v = record[field];
      summary[field] = typeof v === 'number' && Number.isFinite(v) ? v : null;
    }
    out[imageId] = summary;
  }
  return out;
}

export async function readUnusableMarks(
  sessionId: string,
  stage: UnusableStage,
): Promise<UnusableMarks> {
  const gp = await prisma.geometryPackage.findFirst({
    where: { captureSessionId: sessionId, isCurrent: true },
    orderBy: { version: 'desc' },
    select: { widthData: true, icData: true, longitudinalData: true },
  });

  if (!gp) return {};

  const column = (gp as Record<string, unknown>)[STAGE_TO_COLUMN[stage]] as
    | Record<string, unknown>
    | null;
  const bag = (column?.[UNUSABLE_COLLECTION] ?? {}) as Record<string, UnusableRecord>;

  const out: UnusableMarks = {};
  for (const record of Object.values(bag)) {
    if (record?.captureImageId) {
      out[record.captureImageId] = { reason: record.reason, note: record.note ?? null };
    }
  }
  return out;
}

/**
 * Every unusable mark across all three stages for a session, collapsed into
 * the shape `startRecaptureSession` already expects.
 *
 * This is the whole point of deriving `view` from the stage at mark time:
 * a finger marked unusable for chord AND transverse yields ONE target with
 * `views: ['TOP', 'FRONT']`, so the founder requests exactly the
 * replacement photographs the measurements need — using the existing
 * recapture action, not a parallel one.
 *
 * Read-only. Requests nothing; the founder still presses the button.
 */
export async function readRecaptureTargetsFromUnusable(sessionId: string): Promise<
  {
    hand: string;
    finger: string;
    views: string[];
    reasons: { stage: UnusableStage; reason: UnusableReason; note: string | null }[];
  }[]
> {
  const gp = await prisma.geometryPackage.findFirst({
    where: { captureSessionId: sessionId, isCurrent: true },
    orderBy: { version: 'desc' },
    select: { widthData: true, icData: true, longitudinalData: true },
  });

  if (!gp) return [];

  const byFinger = new Map<
    string,
    {
      hand: string;
      finger: string;
      views: Set<string>;
      reasons: { stage: UnusableStage; reason: UnusableReason; note: string | null }[];
    }
  >();

  for (const stage of ['chord', 'transverse', 'longitudinal'] as UnusableStage[]) {
    const column = (gp as Record<string, unknown>)[STAGE_TO_COLUMN[stage]] as
      | Record<string, unknown>
      | null;
    const bag = (column?.[UNUSABLE_COLLECTION] ?? {}) as Record<string, UnusableRecord>;

    for (const record of Object.values(bag)) {
      if (!record?.hand || !record?.finger) continue;
      const key = `${record.hand}_${record.finger}`;
      const entry =
        byFinger.get(key) ??
        { hand: record.hand, finger: record.finger, views: new Set<string>(), reasons: [] };
      entry.views.add(record.view);
      entry.reasons.push({ stage, reason: record.reason, note: record.note ?? null });
      byFinger.set(key, entry);
    }
  }

  return [...byFinger.values()].map((e) => ({
    hand: e.hand,
    finger: e.finger,
    views: [...e.views],
    reasons: e.reasons,
  }));
}
