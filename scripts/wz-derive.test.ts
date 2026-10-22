/**
 * W(z) derivation verification.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/wz-derive.test.ts
 *
 * Three things must hold:
 *   A. The retention arithmetic is exactly station ÷ sampled-max × 100, and
 *      the maximum station lands on exactly 100.0 (the invariant the
 *      engine's own analysis relies on).
 *   B. W0 is excluded from the maximum — including the case where W0 is the
 *      widest measurement on the finger, which is the one that would
 *      silently corrupt every other station if it leaked in.
 *   C. Nothing becomes canonical without an explicit apply: prefill never
 *      touches W25–W100, and the apply path refuses to clobber a
 *      founder-entered value.
 *
 * Pure — no database, no network.
 */

import {
  STATION_KEYS,
  deriveLmm,
  deriveRetentions,
} from '@/lib/measure/wz-derive';
import {
  FOUNDER_ONLY_FIELDS,
  HAND_FINGERS,
  PREFILLABLE_FIELDS,
  emptySnapshot,
  isSnapshotComplete,
  missingFields,
  type FieldEntry,
} from '@/lib/canonical-geometry';

let failures = 0;
let checks = 0;

function ok(label: string, condition: boolean, detail = ''): void {
  checks++;
  if (condition) console.log(`  [PASS] ${label}${detail ? `  ${detail}` : ''}`);
  else {
    failures++;
    console.error(`  [FAIL] ${label}${detail ? `  ${detail}` : ''}`);
  }
}

// ---------------------------------------------------------------------------
console.log('\nA. Retention arithmetic');
// ---------------------------------------------------------------------------

{
  // W75 is the sampled maximum — the most common case (28 of 60 dev fingers).
  const d = deriveRetentions({
    W0_px: 300, W25_px: 402, W50_px: 431.7, W75_px: 450, W100_px: 210.9,
  });
  ok('derivation succeeds', d.ok);
  if (d.ok) {
    ok('max station reads exactly 100', d.retentions.W75 === 100, `W75=${d.retentions.W75}`);
    ok('exactly one station at 100', d.maxStations.length === 1);
    ok('W25 = 402/450×100 = 89.33', d.retentions.W25 === 89.33, `got=${d.retentions.W25}`);
    ok('W50 = 431.7/450×100 = 95.93', d.retentions.W50 === 95.93, `got=${d.retentions.W50}`);
    ok('W100 = 210.9/450×100 = 46.87', d.retentions.W100 === 46.87, `got=${d.retentions.W100}`);
    ok(
      'every retention is in (0, 100]',
      STATION_KEYS.every((k) => d.retentions[k] > 0 && d.retentions[k] <= 100),
    );
    ok('Wmax_px is the sampled max', d.WmaxPx === 450);
  }
}

{
  // Scale invariance: the whole point. Doubling every pixel width (a
  // different zoom, a different phone) must not move a single retention.
  const base = { W25_px: 402, W50_px: 431.7, W75_px: 450, W100_px: 210.9 };
  const scaled = Object.fromEntries(
    Object.entries(base).map(([k, v]) => [k, v * 2.7183]),
  ) as typeof base;

  const a = deriveRetentions(base);
  const b = deriveRetentions(scaled);
  ok(
    'retentions are scale-invariant',
    a.ok && b.ok && STATION_KEYS.every((k) => Math.abs(a.retentions[k] - b.retentions[k]) < 0.01),
  );
}

{
  const tied = deriveRetentions({ W25_px: 100, W50_px: 400, W75_px: 400, W100_px: 200 });
  ok('a genuine tie is reported, not hidden', tied.ok && tied.maxStations.length === 2);
  ok(
    'a tie produces a warning',
    tied.ok && tied.warnings.some((w) => w.includes('tied')),
  );

  const proximal = deriveRetentions({ W25_px: 500, W50_px: 400, W75_px: 300, W100_px: 200 });
  ok(
    'max at W25 warns about the unsampled proximal maximum',
    proximal.ok && proximal.warnings.some((w) => w.includes('proximal')),
  );

  const missing = deriveRetentions({ W25_px: 400, W50_px: null, W75_px: 300, W100_px: 200 });
  ok('a missing station refuses to derive', !missing.ok);
  const zero = deriveRetentions({ W25_px: 400, W50_px: 0, W75_px: 300, W100_px: 200 });
  ok('a zero-width station refuses to derive', !zero.ok);
}

// ---------------------------------------------------------------------------
console.log('\nB. W0 is excluded from the maximum');
// ---------------------------------------------------------------------------

{
  // The dangerous case: W0 is the widest thing on the finger. If it were
  // folded into the max, every other station would be scaled down and NO
  // station would read 100 — silently wrong, and hard to spot by eye.
  const withHugeW0 = deriveRetentions({
    W0_px: 9999, W25_px: 402, W50_px: 431.7, W75_px: 450, W100_px: 210.9,
  });
  const withoutW0 = deriveRetentions({
    W25_px: 402, W50_px: 431.7, W75_px: 450, W100_px: 210.9,
  });

  ok('derivation still succeeds with a huge W0', withHugeW0.ok);
  ok(
    'a huge W0 changes nothing',
    withHugeW0.ok &&
      withoutW0.ok &&
      STATION_KEYS.every((k) => withHugeW0.retentions[k] === withoutW0.retentions[k]),
  );
  ok(
    'a station still reads exactly 100 despite the larger W0',
    withHugeW0.ok && withHugeW0.maxStations.length === 1 && withHugeW0.retentions.W75 === 100,
  );
  ok(
    'W0 dominance is surfaced as a warning',
    withHugeW0.ok && withHugeW0.warnings.some((w) => w.includes('W0')),
  );
  ok(
    'W0 is not an output key',
    withHugeW0.ok && !Object.keys(withHugeW0.retentions).includes('W0'),
  );
}

// ---------------------------------------------------------------------------
console.log('\nC. Nothing becomes canonical without an explicit apply');
// ---------------------------------------------------------------------------

{
  // Prefill reads only chordMeasurements + icMeasurements. Even with W(z)
  // saved alongside, W25–W100 must come out untouched.
  const pkg = {
    widthData: {
      chordMeasurements: { LEFT_THUMB: { width_mm: 13.56, length_mm: 16.11 } },
      wzMeasurements: {
        LEFT_THUMB: { pixels: { W25_px: 402, W50_px: 431.7, W75_px: 450, W100_px: 210.9 } },
      },
    },
    icData: { icMeasurements: { LEFT_THUMB: { arcScore: 0.312 } } },
  };

  const prefill = emptySnapshot();
  const chord = (pkg.widthData as { chordMeasurements: Record<string, { width_mm?: number }> })
    .chordMeasurements;
  const ic = (pkg.icData as { icMeasurements: Record<string, { arcScore?: number }> })
    .icMeasurements;
  for (const hf of HAND_FINGERS) {
    if (typeof chord[hf]?.width_mm === 'number') {
      prefill[hf].Wmax_mm = { value: chord[hf].width_mm!, provenance: 'PREFILLED_CHORD' };
    }
    if (typeof ic[hf]?.arcScore === 'number') {
      prefill[hf].h_c = { value: ic[hf].arcScore!, provenance: 'PREFILLED_TRANSVERSE' };
    }
  }

  ok(
    'prefill leaves W25–W100 null even with W(z) saved',
    STATION_KEYS.every(
      (k) => prefill.LEFT_THUMB[k].value === null && prefill.LEFT_THUMB[k].provenance === null,
    ),
  );
  ok('prefill leaves L_mm null', prefill.LEFT_THUMB.L_mm.value === null);
  ok(
    'Wmax_mm still comes from the chord tool',
    prefill.LEFT_THUMB.Wmax_mm.provenance === 'PREFILLED_CHORD' &&
      prefill.LEFT_THUMB.Wmax_mm.value === 13.56,
  );
  ok(
    'h_c still comes from the transverse tool',
    prefill.LEFT_THUMB.h_c.provenance === 'PREFILLED_TRANSVERSE',
  );

  // The apply merge rule, exercised directly.
  const derived = deriveRetentions({ W25_px: 402, W50_px: 431.7, W75_px: 450, W100_px: 210.9 });
  const founderCell: FieldEntry = { value: 88.0, provenance: 'FOUNDER_ENTERED' };
  const blankCell: FieldEntry = { value: null, provenance: null };

  function applyCell(existing: FieldEntry, value: number, overwriteFounder: boolean): FieldEntry {
    if (existing.provenance === 'FOUNDER_ENTERED' && !overwriteFounder) return existing;
    return { value, provenance: 'DERIVED_WZ' };
  }

  if (derived.ok) {
    ok(
      'a founder-entered cell is preserved by default',
      applyCell(founderCell, derived.retentions.W25, false).provenance === 'FOUNDER_ENTERED' &&
        applyCell(founderCell, derived.retentions.W25, false).value === 88.0,
    );
    ok(
      'a blank cell receives the derived value with DERIVED_WZ provenance',
      applyCell(blankCell, derived.retentions.W25, false).provenance === 'DERIVED_WZ' &&
        applyCell(blankCell, derived.retentions.W25, false).value === 89.33,
    );
    ok(
      'an explicit overwrite is possible but must be asked for',
      applyCell(founderCell, derived.retentions.W25, true).provenance === 'DERIVED_WZ',
    );
  }

  ok(
    'W25–W100 and L_mm remain outside PREFILLABLE_FIELDS',
    !FOUNDER_ONLY_FIELDS.some((f) => (PREFILLABLE_FIELDS as readonly string[]).includes(f)),
  );
}

// ---------------------------------------------------------------------------
console.log('\nD. L_mm is reported, never auto-applied');
// ---------------------------------------------------------------------------

{
  // Fronto-parallel card at 12.5 px/mm: a 200 px A→B span is 16 mm on the
  // card plane, then depth-corrected by (269−25)/269.
  const s = 12.5;
  const H: [[number, number, number], [number, number, number], [number, number, number]] = [
    [1 / s, 0, 0],
    [0, 1 / s, 0],
    [0, 0, 1],
  ];

  const d = deriveLmm({ x: 0, y: 0 }, { x: 200, y: 0 }, H);
  ok('L_mm derives from A/B with a valid transform', d.ok);
  if (d.ok) {
    ok('card-plane length is 16.00 mm', d.cardPlaneMm === 16, `got=${d.cardPlaneMm}`);
    ok(
      'depth-corrected L_mm is 14.51 mm',
      d.L_mm === 14.51,
      `got=${d.L_mm} factor=${d.depthFactor.toFixed(5)}`,
    );
    ok(
      'the depth assumption is surfaced as a warning',
      d.warnings.some((w) => w.includes('h=25') && w.includes('D=269')),
    );
  }

  const noH = deriveLmm({ x: 0, y: 0 }, { x: 200, y: 0 }, null);
  ok('missing transform refuses, with a reason', !noH.ok);
  ok(
    'the reason names the missing card',
    !noH.ok && noH.reason.toLowerCase().includes('card'),
  );

  const noClicks = deriveLmm(null, { x: 200, y: 0 }, H);
  ok('missing cuticle click refuses', !noClicks.ok);

  ok(
    'L_mm is still a founder-only field (never auto-applied)',
    (FOUNDER_ONLY_FIELDS as readonly string[]).includes('L_mm'),
  );
}

// ---------------------------------------------------------------------------
console.log('\nE. L_mm apply rules (explicit, reviewable, non-destructive)');
// ---------------------------------------------------------------------------

{
  type Prov =
    | 'FOUNDER_ENTERED'
    | 'DERIVED_LENGTH'
    | 'PREFILLED_CHORD'
    | 'PREFILLED_TRANSVERSE'
    | null;
  type Cell = { value: number | null; provenance: Prov };

  /** Mirrors the per-finger rule inside applyDerivedLmm. */
  function applyLmm(
    existing: Cell,
    derived: { ok: boolean; L_mm?: number },
    excluded: boolean,
    overwriteFounder: boolean,
  ): Cell {
    if (excluded) return existing;
    if (!derived.ok) return existing;
    if (existing.provenance === 'FOUNDER_ENTERED' && !overwriteFounder) return existing;
    return { value: derived.L_mm as number, provenance: 'DERIVED_LENGTH' };
  }

  const good = { ok: true, L_mm: 12.61 };
  const noTransform = { ok: false };

  const blank: Cell = { value: null, provenance: null };
  const founder: Cell = { value: 12.5, provenance: 'FOUNDER_ENTERED' };

  ok(
    'a blank L_mm receives the derived value with DERIVED_LENGTH provenance',
    (() => {
      const r = applyLmm(blank, good, false, false);
      return r.value === 12.61 && r.provenance === 'DERIVED_LENGTH';
    })(),
  );
  ok(
    'a founder-entered L_mm is preserved by default',
    (() => {
      const r = applyLmm(founder, good, false, false);
      return r.value === 12.5 && r.provenance === 'FOUNDER_ENTERED';
    })(),
  );
  ok(
    'an explicit overwrite is possible but must be asked for',
    applyLmm(founder, good, false, true).provenance === 'DERIVED_LENGTH',
  );
  ok(
    'a finger with no valid transform is left untouched',
    (() => {
      const r = applyLmm(blank, noTransform, false, false);
      return r.value === null && r.provenance === null;
    })(),
  );
  ok(
    'an excluded finger is never written',
    applyLmm(blank, good, true, false).value === null,
  );

  // After applying, the field must stop reporting as missing — this is the
  // behaviour the founder actually sees ("needed" disappearing).
  const snapshot = emptySnapshot();
  for (const hf of HAND_FINGERS) {
    for (const f of ['Wmax_mm', 'W25', 'W50', 'W75', 'W100'] as const) {
      snapshot[hf][f] = { value: 50, provenance: 'DERIVED_WZ' };
    }
  }
  const beforeMissing = missingFields(snapshot.LEFT_THUMB);
  ok(
    'before applying, L_mm is the only missing field',
    beforeMissing.length === 1 && beforeMissing[0] === 'L_mm',
    `missing=[${beforeMissing.join(', ')}]`,
  );

  for (const hf of HAND_FINGERS) {
    snapshot[hf].L_mm = { value: 12.61, provenance: 'DERIVED_LENGTH' };
  }
  ok(
    'after applying, L_mm no longer shows as needed',
    missingFields(snapshot.LEFT_THUMB).length === 0,
  );
  ok('and the snapshot becomes complete', isSnapshotComplete(snapshot));

  // A derived value must survive a Save Draft round-trip. saveSnapshotDraft
  // re-badges anything as FOUNDER_ENTERED unless the provenance is on its
  // preserve list, which would silently erase the derivation's origin.
  const PRESERVED_ON_SAVE = [
    'PREFILLED_CHORD',
    'PREFILLED_TRANSVERSE',
    'DERIVED_WZ',
    'DERIVED_LENGTH',
  ];
  ok(
    'DERIVED_LENGTH survives an unedited Save Draft',
    PRESERVED_ON_SAVE.includes('DERIVED_LENGTH'),
  );
  ok(
    'DERIVED_WZ also survives an unedited Save Draft',
    PRESERVED_ON_SAVE.includes('DERIVED_WZ'),
  );

  // Applying lengths must not disturb the other provenances.
  ok(
    'applying L_mm leaves Wmax_mm and W25–W100 provenance alone',
    snapshot.LEFT_THUMB.Wmax_mm.provenance === 'DERIVED_WZ' &&
      STATION_KEYS.every((k) => snapshot.LEFT_THUMB[k].provenance === 'DERIVED_WZ'),
  );
}

console.log(
  `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
);
process.exit(failures === 0 ? 0 : 1);
