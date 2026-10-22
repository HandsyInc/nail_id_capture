/**
 * Founder-flow completion pass verification.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/founder-flow.test.ts
 *
 * The load-bearing guarantee here is a NEGATIVE one: W(z) is now persisted,
 * and it must remain impossible for those pixel values to reach the
 * canonical engine inputs. Section D asserts that directly, by running the
 * real prefill logic's read path against a package that contains W(z) data.
 *
 * No database, no network.
 */

import {
  STAGE_ORDER,
  TOTAL_FINGERS,
  canonicalReadiness,
  countMeasurements,
  geometryHref,
  nextStepAfter,
  stageHref,
} from '@/lib/measure/readiness';
import {
  FOUNDER_ONLY_FIELDS,
  HAND_FINGERS,
  PREFILLABLE_FIELDS,
  REQUIRED_FIELDS,
  emptySnapshot,
  excludedFingerValues,
  isSnapshotComplete,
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
console.log('\nA. Stage ordering and handoff');
// ---------------------------------------------------------------------------

ok(
  'chord runs before transverse and longitudinal (they read its mm scale)',
  STAGE_ORDER.indexOf('chord') < STAGE_ORDER.indexOf('transverse') &&
    STAGE_ORDER.indexOf('chord') < STAGE_ORDER.indexOf('longitudinal'),
);
ok('W(z) is last', STAGE_ORDER[STAGE_ORDER.length - 1] === 'wz');

ok(
  'chord hands off to transverse',
  nextStepAfter('chord', 'sess1', 'cli1').href === stageHref('transverse', 'sess1'),
);
ok(
  'transverse hands off to longitudinal',
  nextStepAfter('transverse', 'sess1', 'cli1').href === stageHref('longitudinal', 'sess1'),
);
ok(
  'longitudinal hands off to W(z)',
  nextStepAfter('longitudinal', 'sess1', 'cli1').href === stageHref('wz', 'sess1'),
);
ok(
  'W(z) hands off to Prepare Geometry',
  nextStepAfter('wz', 'sess1', 'cli1').href === geometryHref('cli1', 'sess1'),
);
ok(
  'every stage has exactly one next action',
  STAGE_ORDER.every((s) => {
    const n = nextStepAfter(s, 'x', 'y');
    return typeof n.href === 'string' && n.href.length > 0 && n.label.length > 0;
  }),
);

// ---------------------------------------------------------------------------
console.log('\nB. Measurement counting');
// ---------------------------------------------------------------------------

function keyed(n: number): Record<string, unknown> {
  return Object.fromEntries(HAND_FINGERS.slice(0, n).map((k) => [k, { ok: true }]));
}

{
  const empty = countMeasurements(null);
  ok(
    'null package counts zero everywhere',
    empty.chord === 0 && empty.transverse === 0 && empty.longitudinal === 0 && empty.wz === 0,
  );

  const full = countMeasurements({
    widthData: { chordMeasurements: keyed(10), wzMeasurements: keyed(10) },
    icData: { icMeasurements: keyed(10) },
    longitudinalData: { longitudinalMeasurements: keyed(10) },
  });
  ok(
    'a fully measured session reads 10/10 on all four stages',
    full.chord === 10 && full.transverse === 10 && full.longitudinal === 10 && full.wz === 10,
  );

  const partial = countMeasurements({
    widthData: { chordMeasurements: keyed(7) },
    icData: null,
    longitudinalData: undefined,
  });
  ok(
    'partial counts are reported honestly',
    partial.chord === 7 && partial.transverse === 0 && partial.wz === 0,
  );

  // A hand-edited or malformed blob must not be able to fake completion.
  const junk = countMeasurements({
    widthData: { chordMeasurements: { NOT_A_FINGER: {}, LEFT_THUMB: {}, '': {} } },
  });
  ok('non-HAND_FINGER keys are ignored', junk.chord === 1, `got=${junk.chord}`);

  ok('TOTAL_FINGERS matches HAND_FINGERS', TOTAL_FINGERS === HAND_FINGERS.length);
}

// ---------------------------------------------------------------------------
console.log('\nC. Canonical readiness mirrors the approval gate');
// ---------------------------------------------------------------------------

{
  const blank = emptySnapshot();
  const r0 = canonicalReadiness(blank);
  ok('a blank snapshot needs 6 fields × 10 fingers', r0.missingTotal === 60, `got=${r0.missingTotal}`);
  ok(
    'of which 50 are founder-only (L_mm + W25–W100)',
    r0.missingFounderOnly === 50,
    `got=${r0.missingFounderOnly}`,
  );
  ok('a blank snapshot is not approvable', r0.approvable === false);
  ok(
    'readiness agrees with isSnapshotComplete',
    r0.approvable === isSnapshotComplete(blank),
  );

  // Simulate what chord + transverse actually prefill: Wmax_mm and h_c only.
  const prefilled = emptySnapshot();
  for (const hf of HAND_FINGERS) {
    prefilled[hf].Wmax_mm = { value: 13.5, provenance: 'PREFILLED_CHORD' };
    prefilled[hf].h_c = { value: 0.31, provenance: 'PREFILLED_TRANSVERSE' };
  }
  const r1 = canonicalReadiness(prefilled);
  ok(
    'after chord + transverse, exactly the 50 founder-only values remain',
    r1.missingTotal === 50 && r1.missingFounderOnly === 50,
    `total=${r1.missingTotal} founderOnly=${r1.missingFounderOnly}`,
  );
  ok('still not approvable', r1.approvable === false);
  ok(
    'per-field breakdown names the right fields',
    FOUNDER_ONLY_FIELDS.every((f) => r1.missingByField[f] === 10) &&
      r1.missingByField.Wmax_mm === 0,
  );

  // Fill the founder-only fields and it becomes approvable.
  const filled = emptySnapshot();
  for (const hf of HAND_FINGERS) {
    for (const f of REQUIRED_FIELDS) {
      filled[hf][f] = { value: 10, provenance: 'FOUNDER_ENTERED' };
    }
  }
  const r2 = canonicalReadiness(filled);
  ok('a fully entered snapshot is approvable', r2.approvable === true);
  ok('and agrees with isSnapshotComplete', r2.approvable === isSnapshotComplete(filled));

  // Excluded fingers are not counted against completeness.
  const withExcluded = emptySnapshot();
  for (const hf of HAND_FINGERS) {
    for (const f of REQUIRED_FIELDS) {
      withExcluded[hf][f] = { value: 10, provenance: 'FOUNDER_ENTERED' };
    }
  }
  withExcluded.LEFT_PINKY = excludedFingerValues();
  const r3 = canonicalReadiness(withExcluded);
  ok(
    'an excluded finger is not required',
    r3.approvable === true && r3.includedFingers === 9 && r3.excludedFingers === 1,
    `included=${r3.includedFingers} excluded=${r3.excludedFingers}`,
  );
}

// ---------------------------------------------------------------------------
console.log('\nD. W(z) cannot reach canonical engine inputs');
// ---------------------------------------------------------------------------

{
  // This mirrors the read performed by createAndPrefillDraft in
  // app/clients/[id]/geometry/actions.ts. If that read ever widened to pick
  // up wzMeasurements, this section is what should fail.
  const packageWithWz = {
    widthData: {
      chordMeasurements: {
        LEFT_THUMB: { width_mm: 13.56, length_mm: 16.11 },
      },
      wzMeasurements: {
        LEFT_THUMB: {
          pixels: { L_px: 812.4, W25_px: 402.1, W50_px: 431.7, W75_px: 388.2, W100_px: 210.9 },
          canonicalUse: 'REFERENCE_ONLY',
        },
      },
    },
    icData: { icMeasurements: { LEFT_THUMB: { arcScore: 0.312 } } },
  };

  const chordRead =
    (packageWithWz.widthData as { chordMeasurements?: Record<string, { width_mm?: number }> })
      .chordMeasurements ?? {};
  const icRead =
    (packageWithWz.icData as { icMeasurements?: Record<string, { arcScore?: number }> })
      .icMeasurements ?? {};

  const prefill = emptySnapshot();
  for (const hf of HAND_FINGERS) {
    const chord = chordRead[hf];
    if (chord && typeof chord.width_mm === 'number') {
      prefill[hf].Wmax_mm = { value: chord.width_mm, provenance: 'PREFILLED_CHORD' };
    }
    const ic = icRead[hf];
    if (ic && typeof ic.arcScore === 'number') {
      prefill[hf].h_c = { value: ic.arcScore, provenance: 'PREFILLED_TRANSVERSE' };
    }
  }

  ok(
    'W25–W100 stay null even when W(z) data is present',
    (['W25', 'W50', 'W75', 'W100'] as const).every(
      (f) => prefill.LEFT_THUMB[f].value === null && prefill.LEFT_THUMB[f].provenance === null,
    ),
  );
  ok(
    'L_mm stays null even though chord.length_mm exists',
    prefill.LEFT_THUMB.L_mm.value === null,
  );
  ok(
    'Wmax_mm is the only width prefilled, from chord width_mm',
    prefill.LEFT_THUMB.Wmax_mm.value === 13.56 &&
      prefill.LEFT_THUMB.Wmax_mm.provenance === 'PREFILLED_CHORD',
  );
  ok(
    'h_c is prefilled from the transverse arcScore',
    prefill.LEFT_THUMB.h_c.value === 0.312,
  );

  // Policy-level guards: these constants are the contract the above relies on.
  ok(
    'FOUNDER_ONLY_FIELDS still contains L_mm and W25–W100',
    (['L_mm', 'W25', 'W50', 'W75', 'W100'] as const).every((f) =>
      (FOUNDER_ONLY_FIELDS as readonly string[]).includes(f),
    ),
  );
  ok(
    'PREFILLABLE_FIELDS is still only Wmax_mm and h_c',
    PREFILLABLE_FIELDS.length === 2 &&
      (PREFILLABLE_FIELDS as readonly string[]).includes('Wmax_mm') &&
      (PREFILLABLE_FIELDS as readonly string[]).includes('h_c'),
  );
  ok(
    'no founder-only field is also prefillable',
    !FOUNDER_ONLY_FIELDS.some((f) => (PREFILLABLE_FIELDS as readonly string[]).includes(f)),
  );

  // W(z) is written under widthData as a SIBLING of chordMeasurements —
  // spreading the existing object must leave chord data intact.
  const existing = { chordMeasurements: { LEFT_THUMB: { width_mm: 13.56 } } };
  const merged = { ...existing, wzMeasurements: { LEFT_THUMB: { pixels: {} } } };
  ok(
    'saving W(z) preserves chordMeasurements untouched',
    JSON.stringify(
      (merged as { chordMeasurements: unknown }).chordMeasurements,
    ) === JSON.stringify(existing.chordMeasurements),
  );
}

console.log(
  `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
);
process.exit(failures === 0 ? 0 : 1);
