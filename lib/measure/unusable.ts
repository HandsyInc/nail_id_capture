import type { RecaptureView } from '@/lib/recapture';

/**
 * "Unusable source image" — the measurement-time counterpart to the existing
 * recapture request.
 *
 * ── What this is for ─────────────────────────────────────────────────────
 *
 * Some captures cannot be honestly measured: the participant photographed
 * the wrong finger, the shot is blurry, the nail is badly framed. Before
 * this existed the founder's only options were to invent a measurement or
 * to leave the finger silently unmeasured — and "not measured yet" and
 * "cannot be measured" looked identical everywhere downstream.
 *
 * Marking a finger/view unusable writes NO measurement. It records why the
 * image cannot be used, in the vocabulary the existing recapture workflow
 * already speaks, so the recapture request can be pre-filled from it rather
 * than re-entered by hand.
 *
 * ── What this is NOT ─────────────────────────────────────────────────────
 *
 * It is NOT finger exclusion. Exclusion (canonical-geometry's `EXCLUDED`
 * provenance, set via setFingerExcluded) means "this finger will never be
 * measured — do not send it to the engine". Unusable means "this IMAGE is
 * no good; get another one". A finger can be unusable for chord and
 * perfectly measurable for transverse, which is why marks are keyed by
 * (finger, stage) rather than by finger alone.
 *
 * Nothing here reaches the canonical snapshot or the frozen engine. The
 * records live beside the measurements, never inside them, and
 * `createAndPrefillDraft` reads only `chordMeasurements` / `icMeasurements`
 * — so an unusable mark cannot be mistaken for a measured value.
 */

/** Stages that measure a specific image and can therefore reject one. */
export type UnusableStage = 'chord' | 'transverse' | 'longitudinal';

export const UNUSABLE_STAGES: UnusableStage[] = ['chord', 'transverse', 'longitudinal'];

export type UnusableReason =
  | 'WRONG_FINGER'
  | 'BLURRY'
  | 'TOO_SMALL'
  | 'BAD_ANGLE'
  | 'OTHER';

export const UNUSABLE_REASONS: { value: UnusableReason; label: string }[] = [
  { value: 'WRONG_FINGER', label: 'Wrong finger photographed' },
  { value: 'BLURRY', label: 'Blurry or unclear' },
  { value: 'TOO_SMALL', label: 'Nail too small or badly framed' },
  { value: 'BAD_ANGLE', label: 'Wrong angle' },
  { value: 'OTHER', label: 'Other' },
];

export const UNUSABLE_REASON_LABELS: Record<UnusableReason, string> =
  Object.fromEntries(UNUSABLE_REASONS.map((r) => [r.value, r.label])) as Record<
    UnusableReason,
    string
  >;

export function isUnusableReason(v: unknown): v is UnusableReason {
  return typeof v === 'string' && v in UNUSABLE_REASON_LABELS;
}

/**
 * Which replacement photograph a stage needs.
 *
 * This is the ONE place the measurement vocabulary (chord / transverse /
 * longitudinal, and the Prisma ImageType behind them) is mapped onto the
 * recapture vocabulary (TOP / FRONT / SIDE). Both existed already and the
 * correspondence was implicit at every call site; writing it down once is
 * what lets an unusable mark become a recapture target without a second,
 * parallel set of names.
 *
 *   chord        measures TOP_DOWN images    -> TOP
 *   transverse   measures TRANSVERSE images  -> FRONT
 *   longitudinal measures LONGITUDINAL images-> SIDE
 */
export const STAGE_TO_RECAPTURE_VIEW: Record<UnusableStage, RecaptureView> = {
  chord: 'TOP',
  transverse: 'FRONT',
  longitudinal: 'SIDE',
};

/** The Prisma ImageType each stage measures — used to validate the mark. */
export const STAGE_TO_IMAGE_TYPE: Record<UnusableStage, string> = {
  chord: 'TOP_DOWN',
  transverse: 'TRANSVERSE',
  longitudinal: 'LONGITUDINAL',
};

/**
 * Which GeometryPackage JSON column holds a stage's marks.
 *
 * Marks live in the same column as that stage's measurements, under a
 * SIBLING key (`unusable`), exactly as `wzMeasurements` sits beside
 * `chordMeasurements`. Two consequences, both deliberate:
 *   * no schema migration — these columns are already Json?;
 *   * every existing reader is keyed to a specific collection name, so a new
 *     sibling is invisible to all of them.
 */
export const STAGE_TO_COLUMN: Record<UnusableStage, 'widthData' | 'icData' | 'longitudinalData'> = {
  chord: 'widthData',
  transverse: 'icData',
  longitudinal: 'longitudinalData',
};

/** The sibling key holding the marks within a stage's column. */
export const UNUSABLE_COLLECTION = 'unusable';

export type UnusableRecord = {
  captureImageId: string;
  hand: string;
  finger: string;
  stage: UnusableStage;
  /** Replacement view to request — derived, never client-supplied. */
  view: RecaptureView;
  reason: UnusableReason;
  note: string | null;
  markedBy: string;
  markedAt: string;
  /** Hard marker: this is not, and can never become, a measurement. */
  kind: 'UNUSABLE_SOURCE_IMAGE';
};

export function isUnusableStage(v: unknown): v is UnusableStage {
  return typeof v === 'string' && (UNUSABLE_STAGES as string[]).includes(v);
}
