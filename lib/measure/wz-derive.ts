import { resolveCardFrame } from '@/lib/measure/card-frame';
import type { Matrix3x3 } from '@/lib/capture-v2/card-homography';

/**
 * Derivation of canonical engine inputs from saved W(z) click data.
 *
 * ── W25–W100 are percentages, not millimetres ────────────────────────────
 *
 * This is the fact the whole module rests on, and it is easy to get wrong.
 * The frozen engine consumes W25–W100 as RETENTION PERCENTAGES of the
 * finger's own sampled maximum, and does the mm conversion itself:
 *
 *     validation/studies/s1_flip_distance.py:72
 *       "W25": (25.0, 0.05, 5.0, "pp")   # percentage points of own Wmax
 *
 *     S1_report.md:173 — engine line 99, inside coverage()
 *       w_h = human['W{25,50,75,100}']/100 * Wmax_mm
 *
 *     S1c_coverage_faithfulness_note.md:103
 *       Human W25…W100 are retentions normalized to the maximum of the four
 *       sampled stations. Verified: 54 of 60 fingers have exactly one
 *       station equal to 100.0; 6 have two tied at 100.0.
 *
 * So the derivation is a ratio of two pixel lengths measured in the same
 * image along the same axis family. The scale cancels exactly — no
 * homography, no card calibration, no depth correction, and none of the
 * systematic error those carry. Converting these to mm first would
 * double-scale them against the engine's own line 99.
 *
 * W0 (cuticle opening) is excluded from the maximum and from the output.
 * S1c: human W0 "exists in the framework and is explicitly not used by this
 * engine". It stays in the saved record as provenance only.
 *
 * ── L_mm does need calibration ───────────────────────────────────────────
 *
 * Canonical L_mm is the card-calibrated cuticle-to-tip length: the A→B
 * click distance mapped through the card homography and depth-corrected.
 * That is a different construct from the chord route's MRR `length_mm`,
 * which must never be used as L_mm.
 *
 * Nothing in this module writes. It is pure so it can be tested without a
 * database, and so the same code backs both the review screen and the
 * apply action.
 */

export const STATION_KEYS = ['W25', 'W50', 'W75', 'W100'] as const;
export type StationKey = (typeof STATION_KEYS)[number];

/**
 * Depth-correction constants. Identical to the defaults the chord route
 * uses, so a derived L_mm sits in the same calibration frame as Wmax_mm
 * rather than a second, silently different one.
 */
export const DEFAULT_H_MM = 25;
export const DEFAULT_D_MM = 269;

export type WzPixels = {
  L_px?: number | null;
  W0_px?: number | null;
  W25_px?: number | null;
  W50_px?: number | null;
  W75_px?: number | null;
  W100_px?: number | null;
};

export type RetentionSet = Record<StationKey, number>;

export type RetentionDerivation =
  | {
      ok: true;
      retentions: RetentionSet;
      /** Station(s) carrying 100.0. Exactly one, unless genuinely tied. */
      maxStations: StationKey[];
      WmaxPx: number;
      warnings: string[];
    }
  | { ok: false; reason: string; warnings: string[] };

function positive(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

/** Round to 2dp — well inside the 0.05 pp resolution the validation grid uses. */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * station_px ÷ max(W25_px, W50_px, W75_px, W100_px) × 100
 *
 * The maximum station divides by itself, so it lands on exactly 100 with no
 * floating-point drift — which is the invariant the engine's own analysis
 * checks for ("always exactly 100").
 */
export function deriveRetentions(pixels: WzPixels): RetentionDerivation {
  const warnings: string[] = [];

  const px: Partial<Record<StationKey, number>> = {};
  const missing: StationKey[] = [];

  for (const key of STATION_KEYS) {
    const value = positive(pixels[`${key}_px` as keyof WzPixels]);
    if (value === null) missing.push(key);
    else px[key] = value;
  }

  if (missing.length > 0) {
    return {
      ok: false,
      reason: `Missing or non-positive pixel width for ${missing.join(', ')}.`,
      warnings,
    };
  }

  const values = STATION_KEYS.map((k) => px[k] as number);
  const WmaxPx = Math.max(...values);

  const retentions = Object.fromEntries(
    STATION_KEYS.map((k) => [k, round2(((px[k] as number) / WmaxPx) * 100)]),
  ) as RetentionSet;

  const maxStations = STATION_KEYS.filter((k) => retentions[k] === 100);

  if (maxStations.length > 1) {
    warnings.push(
      `${maxStations.join(' and ')} are tied at the maximum — permitted (6 of 60 development fingers tie), but worth a look.`,
    );
  }

  if (maxStations.includes('W25')) {
    warnings.push(
      'Sampled maximum sits at W25, the most proximal station. The true anatomical maximum may lie proximal to 25% of nail length and is never sampled — this is the weakest case for equating the sampled max with Wmax_mm.',
    );
  }

  if (positive(pixels.W0_px) !== null && (pixels.W0_px as number) > WmaxPx) {
    warnings.push(
      'W0 (cuticle opening) is wider than every sampled station. W0 is excluded from the maximum by design, so this does not affect the derived values.',
    );
  }

  return { ok: true, retentions, maxStations, WmaxPx, warnings };
}

// ---------------------------------------------------------------------------
// L_mm — card-calibrated cuticle-to-tip length (review only, not auto-applied)
// ---------------------------------------------------------------------------

export type Point = { x: number; y: number };

export type LmmDerivation =
  | {
      ok: true;
      L_mm: number;
      L_px: number;
      cardPlaneMm: number;
      depthFactor: number;
      cardFrameCorrected: boolean;
      warnings: string[];
    }
  | { ok: false; reason: string; warnings: string[] };

function applyH(H: Matrix3x3, p: Point): Point {
  const w = H[2][0] * p.x + H[2][1] * p.y + H[2][2];
  return {
    x: (H[0][0] * p.x + H[0][1] * p.y + H[0][2]) / w,
    y: (H[1][0] * p.x + H[1][1] * p.y + H[1][2]) / w,
  };
}

function isMatrix3x3(v: unknown): v is Matrix3x3 {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every(
      (row) =>
        Array.isArray(row) &&
        row.length === 3 &&
        row.every((n) => typeof n === 'number' && Number.isFinite(n)),
    )
  );
}

/**
 * L_mm = |H·A − H·B| × (D − h) / D
 *
 * Each endpoint is mapped through the homography individually rather than
 * scaling a pixel length by one scalar mm/px — that is what makes it
 * perspective-corrected. The card-frame orientation fix is applied first,
 * since some stored matrices assign the card's dimensions inverted.
 */
export function deriveLmm(
  A: Point | null | undefined,
  B: Point | null | undefined,
  hMatrix: unknown,
  hMm: number = DEFAULT_H_MM,
  dMm: number = DEFAULT_D_MM,
): LmmDerivation {
  const warnings: string[] = [];

  if (!A || !B) {
    return {
      ok: false,
      reason: 'Cuticle (A) or free-edge (B) click is missing from the saved W(z) record.',
      warnings,
    };
  }

  if (!isMatrix3x3(hMatrix)) {
    return {
      ok: false,
      reason:
        'No calibration-card transform for this image — the card was not detected at capture, so there is no valid px→mm conversion.',
      warnings,
    };
  }

  const { hForMeasurement, diagnosis } = resolveCardFrame(hMatrix);
  if (diagnosis.correctionApplied) {
    warnings.push(
      'Stored card transform had its dimensions inverted (portrait capture); corrected at read time.',
    );
  }

  const L_px = Math.hypot(B.x - A.x, B.y - A.y);
  const aMm = applyH(hForMeasurement, A);
  const bMm = applyH(hForMeasurement, B);
  const cardPlaneMm = Math.hypot(bMm.x - aMm.x, bMm.y - aMm.y);

  if (!Number.isFinite(cardPlaneMm) || cardPlaneMm <= 0) {
    return { ok: false, reason: 'Transform produced a non-finite length.', warnings };
  }

  const depthFactor = (dMm - hMm) / dMm;

  warnings.push(
    `Depth correction assumes h=${hMm} mm, D=${dMm} mm — the same standing assumption as the chord tool. Any systematic error there is inherited here.`,
  );

  return {
    ok: true,
    L_mm: round2(cardPlaneMm * depthFactor),
    L_px: round2(L_px),
    cardPlaneMm: round2(cardPlaneMm),
    depthFactor,
    cardFrameCorrected: diagnosis.correctionApplied,
    warnings,
  };
}
