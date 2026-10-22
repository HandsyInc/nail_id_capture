/**
 * Shared constants for the founder-confirmed canonical geometry snapshot
 * (Roadmap Step 1 founder bridge). Keys match GeometryPackage's existing
 * HAND_FINGER convention (e.g. "LEFT_THUMB").
 */

export const HANDS = ["LEFT", "RIGHT"] as const;
export const FINGERS = ["THUMB", "INDEX", "MIDDLE", "RING", "PINKY"] as const;

export const HAND_FINGERS: string[] = HANDS.flatMap((hand) =>
  FINGERS.map((finger) => `${hand}_${finger}`)
);

/** The seven Beta v1 human inputs, per finger. h_c may be left null (transverse
 * capture excluded — the engine itself handles this via ARTIST_CONFIRM). */
export const REQUIRED_FIELDS = ["L_mm", "Wmax_mm", "W25", "W50", "W75", "W100"] as const;
export const ALL_FIELDS = [...REQUIRED_FIELDS, "h_c"] as const;

/** Fields that CAN be prefilled from an existing app measurement tool. */
export const PREFILLABLE_FIELDS = ["Wmax_mm", "h_c"] as const;

/**
 * Fields that are never auto-filled during prefill.
 *
 * Chord's `length_mm` is an MRR long-axis — a different construct — and must
 * never be mapped into L_mm. That prohibition is absolute.
 *
 * W25–W100 are no longer strictly card-only: they are retention percentages
 * of the finger's own sampled maximum, so they can be derived exactly from
 * the saved W(z) pixel widths with no calibration (see lib/measure/wz-derive.ts).
 * They remain in this list because `createAndPrefillDraft` must still never
 * populate them — the derivation reaches the draft only through an explicit
 * founder "Apply derived W(z)" action, reviewed first, and lands with
 * provenance DERIVED_WZ.
 */
export const FOUNDER_ONLY_FIELDS = ["L_mm", "W25", "W50", "W75", "W100"] as const;

export type FieldProvenance =
  | "PREFILLED_CHORD"
  | "PREFILLED_TRANSVERSE"
  /**
   * W25–W100 derived from the founder's saved W(z) clicks as retention
   * percentages of the finger's own sampled maximum
   * (station_px ÷ max(W25..W100_px) × 100). Scale-free, so no calibration
   * is involved. Only ever set by an explicit founder "Apply" action —
   * never during prefill. See lib/measure/wz-derive.ts.
   */
  | "DERIVED_WZ"
  /**
   * L_mm derived from the founder's saved W(z) cuticle (A) and free-edge (B)
   * clicks: |H·A − H·B| × (D−h)/D, using the orientation-corrected
   * calibration-card transform. This is the card-calibrated cuticle-to-tip
   * construct — never the chord route's MRR `length_mm`.
   *
   * Physically validated on ZZ Stacey Test 02: L Thumb 12.61 vs 12.5 ruler,
   * L Index 11.49 vs 11.4 ruler (~1% high). Only ever set by an explicit
   * founder "Apply" action. See lib/measure/wz-derive.ts.
   */
  | "DERIVED_LENGTH"
  | "FOUNDER_ENTERED"
  /** Finger is unavailable (e.g. injured / capture excluded) — never sent to
   * the engine, never counted against completeness, always shown as
   * excluded rather than given a size. */
  | "EXCLUDED"
  | null;

export type FieldEntry = {
  value: number | null;
  provenance: FieldProvenance;
};

export type FingerValues = {
  L_mm: FieldEntry;
  Wmax_mm: FieldEntry;
  W25: FieldEntry;
  W50: FieldEntry;
  W75: FieldEntry;
  W100: FieldEntry;
  h_c: FieldEntry;
};

export type FingerValuesMap = Record<string, FingerValues>;

export function emptyField(): FieldEntry {
  return { value: null, provenance: null };
}

export function emptyFingerValues(): FingerValues {
  return {
    L_mm: emptyField(),
    Wmax_mm: emptyField(),
    W25: emptyField(),
    W50: emptyField(),
    W75: emptyField(),
    W100: emptyField(),
    h_c: emptyField(),
  };
}

export function emptySnapshot(): FingerValuesMap {
  const out: FingerValuesMap = {};
  for (const hf of HAND_FINGERS) out[hf] = emptyFingerValues();
  return out;
}

/** All seven fields marked EXCLUDED — the finger is unavailable (e.g.
 * injured) and is never sent to the engine or counted against completeness. */
export function excludedFingerValues(): FingerValues {
  const excluded: FieldEntry = { value: null, provenance: "EXCLUDED" };
  return {
    L_mm: excluded,
    Wmax_mm: excluded,
    W25: excluded,
    W50: excluded,
    W75: excluded,
    W100: excluded,
    h_c: excluded,
  };
}

export function isFingerExcluded(v: FingerValues | undefined): boolean {
  return v?.L_mm.provenance === "EXCLUDED";
}

/** HAND_FINGER keys that are NOT marked excluded — what actually goes to the
 * engine and counts toward completeness. */
export function includedHandFingers(values: FingerValuesMap): string[] {
  return HAND_FINGERS.filter((hf) => !isFingerExcluded(values[hf]));
}

function hasValue(entry: FieldEntry | undefined): boolean {
  return !!entry && entry.value !== null && entry.value !== undefined && !Number.isNaN(entry.value);
}

/** True iff every non-excluded finger has all six required fields populated.
 * A snapshot with zero non-excluded fingers is never "complete". */
export function isSnapshotComplete(values: FingerValuesMap): boolean {
  const included = includedHandFingers(values);
  if (included.length === 0) return false;
  return included.every((hf) => {
    const v = values[hf];
    if (!v) return false;
    return REQUIRED_FIELDS.every((f) => hasValue(v[f]));
  });
}

/** Count of non-excluded fingers with all six required fields populated. */
export function completenessCount(values: FingerValuesMap): number {
  return includedHandFingers(values).filter((hf) => {
    const v = values[hf];
    if (!v) return false;
    return REQUIRED_FIELDS.every((f) => hasValue(v[f]));
  }).length;
}

/** Which required fields are still missing for one finger — drives the
 * "needs founder confirmation" UI. Excluded fingers report no missing
 * fields (there is nothing to confirm for them). */
export function missingFields(v: FingerValues | undefined): string[] {
  if (isFingerExcluded(v)) return [];
  if (!v) return [...REQUIRED_FIELDS];
  return REQUIRED_FIELDS.filter((f) => !hasValue(v[f]));
}

const ENGINE_SHAPE_TO_LABEL: Record<string, "Almond" | "Coffin" | "Stiletto"> = {
  ALMOND: "Almond",
  COFFIN: "Coffin",
  STILETTO: "Stiletto",
};

export function engineShapeLabel(shape: "ALMOND" | "COFFIN" | "STILETTO"): "Almond" | "Coffin" | "Stiletto" {
  return ENGINE_SHAPE_TO_LABEL[shape];
}
