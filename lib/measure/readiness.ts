import {
  HAND_FINGERS,
  REQUIRED_FIELDS,
  FOUNDER_ONLY_FIELDS,
  includedHandFingers,
  isFingerExcluded,
  missingFields,
  type FingerValuesMap,
} from '@/lib/canonical-geometry';

/**
 * Founder-workflow readiness: what has been measured, and what is still
 * required before a snapshot can be approved.
 *
 * Everything here is DERIVED — it reads records that already exist and
 * computes counts. Nothing in this module writes, and nothing here feeds a
 * value into the canonical snapshot or the frozen engine. It exists so the
 * founder can see where they are in a four-stage measurement pass that
 * previously ended each stage with no completion state and no next link.
 */

export const TOTAL_FINGERS = HAND_FINGERS.length; // 10

export type MeasurementStage = 'chord' | 'transverse' | 'longitudinal' | 'wz';

/**
 * The order the stages must be worked in.
 *
 * This is not cosmetic: transverse reads
 * `widthData.chordMeasurements[key].width_mm` for its mm scale, and
 * longitudinal reads `.length_mm` from the same place. Running either before
 * chord leaves them without a scale. W(z) is last because it is pure
 * pixel work that nothing else depends on.
 */
export const STAGE_ORDER: MeasurementStage[] = [
  'chord',
  'transverse',
  'longitudinal',
  'wz',
];

export const STAGE_LABEL: Record<MeasurementStage, string> = {
  chord: 'Chord Width',
  transverse: 'Transverse IC',
  longitudinal: 'Longitudinal',
  wz: 'W(z)',
};

export function stageHref(stage: MeasurementStage, sessionId: string): string {
  const path = stage === 'wz' ? 'wz' : stage;
  return `/measure/${path}?sessionId=${sessionId}`;
}

export function geometryHref(clientId: string, sessionId: string): string {
  return `/clients/${clientId}/geometry?sessionId=${sessionId}`;
}

export type NextStep = {
  label: string;
  href: string;
  detail: string;
};

/** The single next action after a stage is finished. W(z) hands off to geometry. */
export function nextStepAfter(
  stage: MeasurementStage,
  sessionId: string,
  clientId: string,
): NextStep {
  const index = STAGE_ORDER.indexOf(stage);
  const next = index >= 0 ? STAGE_ORDER[index + 1] : undefined;

  if (!next) {
    return {
      label: 'Prepare Geometry →',
      href: geometryHref(clientId, sessionId),
      detail:
        'All four measurement stages are done. Geometry still needs the founder-confirmed values before it can be approved.',
    };
  }

  return {
    label: `${STAGE_LABEL[next]} →`,
    href: stageHref(next, sessionId),
    detail:
      next === 'wz'
        ? 'W(z) is founder-clicked pixel work; its output is saved for reference, not applied automatically.'
        : `Next stage: ${STAGE_LABEL[next]}.`,
  };
}

// ---------------------------------------------------------------------------
// Measurement counts, read from the current GeometryPackage
// ---------------------------------------------------------------------------

export type StageCounts = Record<MeasurementStage, number>;

type Jsonish = Record<string, unknown> | null | undefined;

/**
 * Count HAND_FINGER-keyed records under `container[collection]`.
 * Keys that are not valid HAND_FINGERs are ignored, so a malformed or
 * hand-edited blob cannot inflate a completion count.
 */
function countKeyed(container: Jsonish, collection: string): number {
  if (!container || typeof container !== 'object') return 0;
  const bag = (container as Record<string, unknown>)[collection];
  if (!bag || typeof bag !== 'object') return 0;
  return Object.keys(bag as Record<string, unknown>).filter((k) =>
    HAND_FINGERS.includes(k),
  ).length;
}

export type GeometryPackageish = {
  widthData?: unknown;
  icData?: unknown;
  longitudinalData?: unknown;
} | null;

/**
 * How many fingers have an accepted record for each stage.
 *
 * W(z) lives under `widthData.wzMeasurements`, a sibling of
 * `chordMeasurements`. That placement is deliberate: `createAndPrefillDraft`
 * reads only `widthData.chordMeasurements`, so adding W(z) alongside it
 * cannot reach the canonical snapshot by accident.
 */
export function countMeasurements(gp: GeometryPackageish): StageCounts {
  return {
    chord: countKeyed(gp?.widthData as Jsonish, 'chordMeasurements'),
    transverse: countKeyed(gp?.icData as Jsonish, 'icMeasurements'),
    longitudinal: countKeyed(
      gp?.longitudinalData as Jsonish,
      'longitudinalMeasurements',
    ),
    wz: countKeyed(gp?.widthData as Jsonish, 'wzMeasurements'),
  };
}

/**
 * Fingers marked UNUSABLE per stage — images that cannot be measured and
 * are awaiting a replacement photo.
 *
 * Counted separately from measurements on purpose. An unusable finger is
 * neither "measured" nor "still to do": it is accounted for, but carries no
 * value. Merging the two counts would make a stage look measured when it
 * is not, which is the ambiguity this whole feature removes.
 *
 * Nothing here reaches the canonical snapshot — these are read for display
 * and for pre-filling a recapture request only.
 */
export function countUnusable(gp: GeometryPackageish): Omit<StageCounts, 'wz'> {
  return {
    chord: countKeyed(gp?.widthData as Jsonish, 'unusable'),
    transverse: countKeyed(gp?.icData as Jsonish, 'unusable'),
    longitudinal: countKeyed(gp?.longitudinalData as Jsonish, 'unusable'),
  };
}

// ---------------------------------------------------------------------------
// Canonical snapshot readiness
// ---------------------------------------------------------------------------

export type CanonicalReadiness = {
  /** Fingers not marked EXCLUDED — the ones that must be complete. */
  includedFingers: number;
  excludedFingers: number;
  /** Included fingers with all six REQUIRED_FIELDS populated. */
  completeFingers: number;
  /** Per required field: how many included fingers are still missing it. */
  missingByField: Record<string, number>;
  /** Total blank required cells across all included fingers. */
  missingTotal: number;
  /**
   * Of those, how many are FOUNDER_ONLY (L_mm, W25–W100) — the ones no tool
   * in the app can fill, which is the real remaining work.
   */
  missingFounderOnly: number;
  approvable: boolean;
};

export function canonicalReadiness(
  values: FingerValuesMap | null | undefined,
): CanonicalReadiness {
  const empty: CanonicalReadiness = {
    includedFingers: 0,
    excludedFingers: 0,
    completeFingers: 0,
    missingByField: Object.fromEntries(REQUIRED_FIELDS.map((f) => [f, 0])),
    missingTotal: 0,
    missingFounderOnly: 0,
    approvable: false,
  };

  if (!values) return empty;

  const included = includedHandFingers(values);
  const excluded = HAND_FINGERS.filter((hf) => isFingerExcluded(values[hf]));

  const missingByField: Record<string, number> = Object.fromEntries(
    REQUIRED_FIELDS.map((f) => [f, 0]),
  );

  let missingTotal = 0;
  let missingFounderOnly = 0;
  let completeFingers = 0;

  for (const hf of included) {
    const missing = missingFields(values[hf]);
    if (missing.length === 0) completeFingers++;
    for (const field of missing) {
      missingByField[field] = (missingByField[field] ?? 0) + 1;
      missingTotal++;
      if ((FOUNDER_ONLY_FIELDS as readonly string[]).includes(field)) {
        missingFounderOnly++;
      }
    }
  }

  return {
    includedFingers: included.length,
    excludedFingers: excluded.length,
    completeFingers,
    missingByField,
    missingTotal,
    missingFounderOnly,
    // Mirrors isSnapshotComplete: at least one included finger, all complete.
    approvable: included.length > 0 && completeFingers === included.length,
  };
}
