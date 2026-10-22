/**
 * Sample / smoke test for the W0 addition to the W(z) extraction pipeline.
 *
 * Run with:  npx tsx lib/measure/wz-geometry.sample.ts
 *
 * This is a plain script (no test framework is configured in this repo —
 * see package.json), following the same pattern as prisma/audit-d4-9.ts
 * and friends: it prints output and throws on any failed assertion, so a
 * clean exit (no "FAIL" lines, exit code 0) means the checks passed.
 *
 * What it demonstrates:
 *   1. W0 uses the SAME coordinate helpers (stationLineEndpoints /
 *      stationPoint) as W25/W50/W75/W100 — same convention, item 3.
 *   2. z0's station point coincides exactly with A (cuticle center),
 *      confirming W0 is measured at the cuticle opening, not derived
 *      from nail length or Wmax — item 4.
 *   3. Two synthetic profiles ("wide cuticle opening" vs "narrow cuticle
 *      opening", loosely modeled on the Natural ≈61% / Sculpted ≈17%
 *      W0-of-Wmax figures from the product-side motivation for this
 *      change) produce clearly distinct W0 values while W25/W50/W75/W100
 *      and retention_pct are unaffected — confirming W0 doesn't change
 *      existing pipeline outputs (backward compatibility, item 6).
 */

import {
  type Point,
  type Station,
  type SidewallState,
  STATIONS,
  STATION_FRACTIONS,
  TOTAL_STEPS,
  stationPoint,
  stationLineEndpoints,
  computeWz,
} from './wz-geometry';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`  ✓ ${msg}`);
}

// ---------------------------------------------------------------------------
// Shape / convention checks
// ---------------------------------------------------------------------------

console.log('— Schema / convention checks —');
assert(STATIONS[0] === 'z0', 'STATIONS starts with z0');
assert(STATIONS.length === 5, 'STATIONS has 5 entries (z0,z25,z50,z75,z100)');
assert(STATION_FRACTIONS.z0 === 0, 'STATION_FRACTIONS.z0 === 0');
assert(TOTAL_STEPS === 12, 'TOTAL_STEPS === 12 (was 10; +2 for z0 left/right clicks)');

const A: Point = { x: 100, y: 0 };
const B: Point = { x: 100, y: 200 };
assert(
  JSON.stringify(stationPoint(A, B, STATION_FRACTIONS.z0)) === JSON.stringify(A),
  'z0 station point coincides with A (cuticle center) — confirms W0 is measured at the cuticle line, not max width',
);

// ---------------------------------------------------------------------------
// Build a synthetic profile from target widths (px) at each station, using
// the SAME stationLineEndpoints() helper the real UI uses to place sidewall
// dots — this is what makes the sample honor "same coordinate convention."
// ---------------------------------------------------------------------------

function buildSidewalls(targetWidths: Record<Station, number>): Record<Station, SidewallState> {
  const out = {} as Record<Station, SidewallState>;
  for (const s of STATIONS) {
    const [left, right] = stationLineEndpoints(A, B, STATION_FRACTIONS[s], targetWidths[s] / 2);
    out[s] = { left, right };
  }
  return out;
}

// "Wide cuticle opening" profile (loosely Natural-like: W0 ≈ 61% of Wmax)
const wideOpening = buildSidewalls({
  z0: 85, z25: 130, z50: 140, z75: 135, z100: 120,
});

// "Narrow cuticle opening" profile (loosely Sculpted-like: W0 ≈ 17% of Wmax)
const narrowOpening = buildSidewalls({
  z0: 24, z25: 128, z50: 140, z75: 134, z100: 118,
});

console.log('\n— Sample output: wide cuticle opening (Natural-like) —');
const wideResult = computeWz(A, B, wideOpening);
console.table(wideResult);

console.log('\n— Sample output: narrow cuticle opening (Sculpted-like) —');
const narrowResult = computeWz(A, B, narrowOpening);
console.table(narrowResult);

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------

console.log('\n— Result checks —');
assert('W0_px' in wideResult, 'WzResult includes W0_px');
assert(
  wideResult.W0_px / wideResult.Wmax_px > 0.55 && wideResult.W0_px / wideResult.Wmax_px < 0.65,
  `wide-opening W0/Wmax ≈ 61% (got ${(100 * wideResult.W0_px / wideResult.Wmax_px).toFixed(1)}%)`,
);
assert(
  narrowResult.W0_px / narrowResult.Wmax_px > 0.13 && narrowResult.W0_px / narrowResult.Wmax_px < 0.21,
  `narrow-opening W0/Wmax ≈ 17% (got ${(100 * narrowResult.W0_px / narrowResult.Wmax_px).toFixed(1)}%)`,
);
assert(
  wideResult.Wmax_px === 140 && narrowResult.Wmax_px === 140,
  'Wmax_px unaffected by W0 (still derived from z25–z100 only)',
);
assert(
  wideResult.Wmax_position_pct === 50 && narrowResult.Wmax_position_pct === 50,
  'Wmax_position_pct unaffected by W0',
);
assert(
  Math.abs(wideResult.retention_pct - (120 / 140) * 100) < 1e-9,
  'retention_pct formula (W100/Wmax) unchanged by W0',
);

console.log('\nAll checks passed.');
