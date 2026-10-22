/**
 * Card-frame orientation regression tests.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/card-frame.test.ts
 *
 * Covers both halves of the fix:
 *   A. computeCardHomography is metrically correct for a card laid landscape
 *      AND for one laid portrait (the capture-time fix).
 *   B. resolveCardFrame detects and exactly repairs an already-stored
 *      inverted H (the read-time fix), including a closed-form reproduction
 *      of Stacey's LEFT THUMB numbers.
 *
 * Synthetic geometry only — no database, no R2, no SAM2, no network.
 */

import {
  CARD_HEIGHT_MM,
  CARD_WIDTH_MM,
  applyHomography,
  computeCardHomography,
  type Matrix3x3,
} from '@/lib/capture-v2/card-homography';
import { resolveCardFrame } from '@/lib/measure/card-frame';

const r = CARD_WIDTH_MM / CARD_HEIGHT_MM; // 1.58577
const DEPTH = (269 - 25) / 269; // 0.90706 — the service's depth correction

let failures = 0;
let checks = 0;

function ok(label: string, condition: boolean, detail = ''): void {
  checks++;
  if (condition) {
    console.log(`  [PASS] ${label}${detail ? `  ${detail}` : ''}`);
  } else {
    failures++;
    console.error(`  [FAIL] ${label}${detail ? `  ${detail}` : ''}`);
  }
}

function close(label: string, got: number, want: number, tolMm = 0.01): void {
  ok(
    label,
    Number.isFinite(got) && Math.abs(got - want) <= tolMm,
    `got=${got.toFixed(4)} want=${want.toFixed(4)} tol=±${tolMm}`,
  );
}

/**
 * Corners of a fronto-parallel card at `s` px/mm, translated to (x0, y0),
 * in the TL/TR/BR/BL order orderCorners emits (image y grows downward).
 */
function cardCorners(orientation: 'landscape' | 'portrait', s: number, x0: number, y0: number) {
  const wPx = (orientation === 'landscape' ? CARD_WIDTH_MM : CARD_HEIGHT_MM) * s;
  const hPx = (orientation === 'landscape' ? CARD_HEIGHT_MM : CARD_WIDTH_MM) * s;
  return [
    { x: x0, y: y0 },
    { x: x0 + wPx, y: y0 },
    { x: x0 + wPx, y: y0 + hPx },
    { x: x0, y: y0 + hPx },
  ];
}

/** mm extent of a pixel-space segment, measured through an imageToCard H. */
function measureMm(H: Matrix3x3, ax: number, ay: number, bx: number, by: number): number {
  const a = applyHomography(H, { x: ax, y: ay });
  const b = applyHomography(H, { x: bx, y: by });
  return Math.hypot(b.x - a.x, b.y - a.y);
}

// ---------------------------------------------------------------------------
console.log('\nA. computeCardHomography — metric correctness in both orientations');
// ---------------------------------------------------------------------------

for (const orientation of ['landscape', 'portrait'] as const) {
  console.log(`\n  ${orientation}:`);
  const s = 12.5; // px per mm
  const x0 = 300;
  const y0 = 420;
  const h = computeCardHomography(cardCorners(orientation, s, x0, y0));

  ok(`orientation detected as ${orientation}`, h.cardOrientation === orientation);
  ok('solve is exact (residual < 1e-6 px)', h.residualPx < 1e-6, `residual=${h.residualPx.toExponential(2)}`);

  // A 15 mm physical segment must read 15 mm regardless of which image axis
  // it runs along. This is precisely what the inverted frame got wrong.
  close(
    '15 mm horizontal segment reads 15 mm',
    measureMm(h.imageToCard, x0 + 10, y0 + 10, x0 + 10 + 15 * s, y0 + 10),
    15,
  );
  close(
    '15 mm vertical segment reads 15 mm',
    measureMm(h.imageToCard, x0 + 10, y0 + 10, x0 + 10, y0 + 10 + 15 * s),
    15,
  );

  // The frame must be isotropic: no direction stretched relative to another.
  const { diagnosis } = resolveCardFrame(h.imageToCard);
  close('frame is locally isotropic', diagnosis.storedAnisotropy, 1.0, 1e-6);
  ok('read-time layer applies no correction', diagnosis.correctionApplied === false);

  // Card extents come out as the real card, long edge on +x by convention.
  close('card +x extent is the long edge', measureMm(
    h.imageToCard,
    ...(orientation === 'landscape'
      ? ([x0, y0, x0 + CARD_WIDTH_MM * s, y0] as [number, number, number, number])
      : ([x0 + CARD_HEIGHT_MM * s, y0, x0 + CARD_HEIGHT_MM * s, y0 + CARD_WIDTH_MM * s] as [number, number, number, number])),
  ), CARD_WIDTH_MM, 0.001);
}

// ---------------------------------------------------------------------------
console.log('\nB. resolveCardFrame — repair of an already-stored inverted H');
// ---------------------------------------------------------------------------

/**
 * The pre-fix imageToCard for a portrait card, in closed form.
 *
 * The old code mapped TL→(0,0), TR→(85.6,0), BL→(0,53.98). With the card
 * portrait, TR sits 53.98·s px to the right and BL sits 85.6·s px below, so:
 *   card_x = u_px · 85.6/(53.98·s)      ← inflated by r
 *   card_y = v_px · 53.98/(85.6·s)      ← deflated by 1/r
 */
function legacyInvertedH(s: number, x0: number, y0: number): Matrix3x3 {
  const sx = CARD_WIDTH_MM / (CARD_HEIGHT_MM * s);
  const sy = CARD_HEIGHT_MM / (CARD_WIDTH_MM * s);
  return [
    [sx, 0, -x0 * sx],
    [0, sy, -y0 * sy],
    [0, 0, 1],
  ];
}

{
  const s = 12.5;
  const x0 = 300;
  const y0 = 420;
  const stored = legacyInvertedH(s, x0, y0);

  const { hForMeasurement, diagnosis } = resolveCardFrame(stored);

  console.log('\n  detection:');
  ok('flagged as portrait_inverted', diagnosis.orientation === 'portrait_inverted');
  ok('correction flag is set', diagnosis.correctionApplied === true);
  close('observed edge ratio ≈ 1/r', diagnosis.observedEdgeRatio, 1 / r, 1e-6);
  close('stored H anisotropy ≈ r²', diagnosis.storedAnisotropy, r * r, 1e-6);
  close('corrected H is isotropic', diagnosis.correctedAnisotropy, 1.0, 1e-6);

  console.log('\n  repair:');
  close(
    '15 mm horizontal reads 15 mm after correction',
    measureMm(hForMeasurement, x0, y0, x0 + 15 * s, y0),
    15,
  );
  close(
    '15 mm vertical reads 15 mm after correction',
    measureMm(hForMeasurement, x0, y0, x0, y0 + 15 * s),
    15,
  );

  // ── Stacey's LEFT THUMB, reproduced exactly ──────────────────────────────
  //
  // A nail 14.948 mm across (running along image-y) and 17.756 mm long
  // (along image-x), on a portrait card, measured through the stored H.
  console.log("\n  LEFT THUMB reproduction (true nail 14.948 mm × 17.756 mm):");
  const trueWidthMm = 14.948;
  const trueLengthMm = 17.756;

  const badWidth = measureMm(stored, x0, y0, x0, y0 + trueWidthMm * s);
  const badLength = measureMm(stored, x0, y0, x0 + trueLengthMm * s, y0);

  close('stored H reproduces the 8.55 mm reading', badWidth * DEPTH, 8.55, 0.01);
  close('stored H reproduces the 25.54 mm reading', badLength * DEPTH, 25.54, 0.02);

  const fixedWidth = measureMm(hForMeasurement, x0, y0, x0, y0 + trueWidthMm * s);
  const fixedLength = measureMm(hForMeasurement, x0, y0, x0 + trueLengthMm * s, y0);

  close('corrected card-plane width', fixedWidth, trueWidthMm, 0.001);
  close('corrected card-plane length', fixedLength, trueLengthMm, 0.001);

  console.log(
    `\n  → screen will show ${(fixedWidth * DEPTH).toFixed(2)} mm width, ` +
      `${(fixedLength * DEPTH).toFixed(2)} mm length (after the service's ×${DEPTH.toFixed(5)} depth correction)`,
  );
  console.log(
    `  → aspect ratio ${(fixedLength / fixedWidth).toFixed(2)}:1 (was ${(badLength / badWidth).toFixed(2)}:1)`,
  );
}

// ---------------------------------------------------------------------------
console.log('\nC. Guard — a healthy landscape H is never touched');
// ---------------------------------------------------------------------------

{
  const h = computeCardHomography(cardCorners('landscape', 9.3, 55, 77));
  const { hForMeasurement, diagnosis } = resolveCardFrame(h.imageToCard);
  ok('no correction applied', diagnosis.correctionApplied === false);
  ok(
    'matrix returned byte-identical',
    JSON.stringify(hForMeasurement) === JSON.stringify(h.imageToCard),
  );
}

console.log(
  `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
);
process.exit(failures === 0 ? 0 : 1);
