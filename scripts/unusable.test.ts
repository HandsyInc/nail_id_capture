/**
 * Unusable-source-image verification.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/unusable.test.ts
 *
 * Marking an image unusable must let the founder move past a finger that
 * cannot honestly be measured — without ever producing something that looks
 * like a measurement.
 *
 * Four things must hold:
 *   A. The stage -> view -> column mappings are internally consistent, and
 *      the recapture view is derived from the stage, never client-supplied.
 *   B. NOTHING an unusable mark writes can reach the canonical snapshot or
 *      the frozen engine.
 *   C. A mark counts toward stage completion, so one bad photo does not
 *      block the other nine fingers.
 *   D. Unusable is not exclusion — the two remain separate concepts.
 *
 * Static + pure. No database, no network.
 */

import { readFileSync } from 'fs';
import path from 'path';

import {
  STAGE_TO_COLUMN,
  STAGE_TO_IMAGE_TYPE,
  STAGE_TO_RECAPTURE_VIEW,
  UNUSABLE_COLLECTION,
  UNUSABLE_REASONS,
  UNUSABLE_STAGES,
  isUnusableReason,
  isUnusableStage,
} from '@/lib/measure/unusable';
import { RECAPTURE_VIEWS } from '@/lib/recapture';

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

const REPO_ROOT = path.resolve(__dirname, '..');
const read = (p: string) => readFileSync(path.join(REPO_ROOT, p), 'utf8');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

// ── A. Mappings ──────────────────────────────────────────────────────────────

console.log('\nA. Stage / view / column mappings');

ok('three stages can reject an image', UNUSABLE_STAGES.length === 3);
ok('five reasons offered', UNUSABLE_REASONS.length === 5, UNUSABLE_REASONS.map((r) => r.value).join(', '));

for (const stage of UNUSABLE_STAGES) {
  ok(`${stage} maps to a view`, Boolean(STAGE_TO_RECAPTURE_VIEW[stage]));
  ok(
    `${stage}'s view is one the recapture model knows`,
    (RECAPTURE_VIEWS as readonly string[]).includes(STAGE_TO_RECAPTURE_VIEW[stage]),
    STAGE_TO_RECAPTURE_VIEW[stage],
  );
  ok(`${stage} maps to a column`, Boolean(STAGE_TO_COLUMN[stage]));
  ok(`${stage} maps to an ImageType`, Boolean(STAGE_TO_IMAGE_TYPE[stage]));
}

ok(
  'each stage requests a DIFFERENT view (no two stages collide)',
  new Set(UNUSABLE_STAGES.map((s) => STAGE_TO_RECAPTURE_VIEW[s])).size === 3,
);
ok('chord -> TOP', STAGE_TO_RECAPTURE_VIEW.chord === 'TOP');
ok('transverse -> FRONT', STAGE_TO_RECAPTURE_VIEW.transverse === 'FRONT');
ok('longitudinal -> SIDE', STAGE_TO_RECAPTURE_VIEW.longitudinal === 'SIDE');

ok('rejects an unknown stage', !isUnusableStage('geometry'));
ok('rejects an unknown reason', !isUnusableReason('BECAUSE_I_SAID_SO'));
ok('accepts a real reason', isUnusableReason('WRONG_FINGER'));

const routeSrc = read('app/api/measure/unusable/route.ts');
const routeCode = strip(routeSrc);

ok(
  'the view is derived from the stage, never read from the request body',
  /view:\s*STAGE_TO_RECAPTURE_VIEW\[stage\]/.test(routeCode) && !/view\s*[,}]/.test(
    routeCode.split('const {')[1]?.split('} = body')[0] ?? '',
  ),
);
ok(
  'the image type is validated against the stage',
  /capture\.imageType !== STAGE_TO_IMAGE_TYPE\[stage\]/.test(routeCode),
);
ok('a reason is required to mark', /!clear && !isUnusableReason\(reason\)/.test(routeCode));

// ── B. Cannot become a measurement ───────────────────────────────────────────

console.log('\nB. An unusable mark is not a measurement');

ok(
  'marks live under a sibling key, not among measurements',
  UNUSABLE_COLLECTION === 'unusable' &&
    !['chordMeasurements', 'icMeasurements', 'longitudinalMeasurements'].includes(
      UNUSABLE_COLLECTION,
    ),
);
ok(
  'the record carries a hard non-measurement marker',
  /kind:\s*'UNUSABLE_SOURCE_IMAGE'/.test(routeCode),
);
ok(
  'the route writes no measurement value',
  !/width_mm|arcScore|sagitta|heightMm|lengthMm/.test(routeCode),
);

// The prefill is what feeds the canonical snapshot. It must read ONLY the
// measurement collections — a sibling key cannot reach it.
const geomActions = strip(read('app/clients/[id]/geometry/actions.ts'));
ok(
  'createAndPrefillDraft still reads only chordMeasurements for Wmax_mm',
  /chordMeasurements/.test(geomActions) && !/\bunusable\b/.test(geomActions),
);
ok(
  'the geometry actions never import the unusable module',
  !/measure\/unusable/.test(geomActions),
);

const engineRunner = strip(read('lib/engine-runner.ts'));
ok('the engine runner knows nothing of unusable marks', !/unusable/i.test(engineRunner));

// ── C. Completion counts it ──────────────────────────────────────────────────

console.log('\nC. A marked finger no longer blocks the stage');

const readiness = read('lib/measure/readiness.ts');
ok('countUnusable exists', /export function countUnusable/.test(readiness));
ok(
  'it counts the unusable collection per stage',
  (readiness.match(/countKeyed\([^)]*'unusable'\)/g) ?? []).length === 3,
);
ok(
  'measurement counts are still separate from unusable counts',
  /countMeasurements/.test(readiness) && /countUnusable/.test(readiness),
);

for (const ws of ['ChordWorkspace', 'TransverseWorkspace', 'LongitudinalWorkspace']) {
  const src = read(`components/measure/${ws}.tsx`);
  ok(`${ws} renders the control`, /<UnusableControl/.test(src));
  ok(
    `${ws} counts accepted + unusable toward completion`,
    /completedCount=\{acceptedCount \+ unusableCount\}/.test(src),
  );
  ok(
    // Gated on isAccepted, not on live state alone: a finger measured in an
    // earlier session must not be offered as unusable after a reload.
    `${ws} only offers the control on an unaccepted image`,
    /!isAccepted\(activeImage\.imageId\) && \(\s*<UnusableControl/.test(src),
  );
  ok(`${ws} seeds from persisted marks`, /initialUnusable/.test(src));
}

for (const page of ['chord', 'transverse', 'longitudinal']) {
  const src = read(`app/measure/${page}/page.tsx`);
  ok(`${page} page loads persisted marks`, /readUnusableMarks\(session\.id, '/.test(src));
}

// ── D. Unusable is not exclusion ─────────────────────────────────────────────

console.log('\nD. Unusable and EXCLUDED stay separate');

const canonical = read('lib/canonical-geometry.ts');
ok('EXCLUDED provenance still exists and is untouched', /"EXCLUDED"/.test(canonical));
ok(
  'canonical-geometry has no notion of unusable',
  !/unusable/i.test(strip(canonical)),
);
ok(
  'setFingerExcluded is still the only route to exclusion',
  /export async function setFingerExcluded/.test(geomActions),
);

const clientPage = read('app/clients/[id]/page.tsx');
ok(
  'the client page lists marked fingers as recapture targets',
  /readRecaptureTargetsFromUnusable/.test(clientPage),
);
ok(
  'it does not auto-request a recapture',
  !/await startRecaptureSession\([\s\S]{0,200}unusableTargets/.test(clientPage),
);

const serverSrc = read('lib/measure/unusable-server.ts');
ok(
  'targets collapse per finger with the union of needed views',
  /views:\s*\[\.\.\.e\.views\]/.test(serverSrc),
);
ok('the reader performs no writes', !/\.(create|update|delete|upsert)\(/.test(strip(serverSrc)));

// ── E. Accepted measurements survive a reload ────────────────────────────────

console.log('\nE. Accepted-state read-back');

const serverAll = read('lib/measure/unusable-server.ts');

ok('readAcceptedMeasurements exists', /export async function readAcceptedMeasurements/.test(serverAll));
ok(
  'it reads the real measurement collections',
  /chordMeasurements/.test(serverAll) &&
    /icMeasurements/.test(serverAll) &&
    /longitudinalMeasurements/.test(serverAll),
);
ok(
  'every restored field is nullable — nothing is fabricated',
  /RestoredMeasurement = Record<string, number \| null>/.test(serverAll),
);
ok(
  'a non-numeric stored value becomes null rather than NaN',
  /typeof v === 'number' && Number\.isFinite\(v\) \? v : null/.test(serverAll),
);
ok('the reader still performs no writes', !/\.(create|update|delete|upsert)\(/.test(strip(serverAll)));
ok(
  'derived-only fields are not invented (icPx omitted for transverse)',
  /transverse: \['icMm', 'chordWidthMm', 'sagittaMm', 'arcScore'\]/.test(serverAll),
);

for (const ws of ['ChordWorkspace', 'TransverseWorkspace', 'LongitudinalWorkspace']) {
  const src = read(`components/measure/${ws}.tsx`);
  ok(`${ws} seeds restored state from the server`, /useState<RestoredMeasurements>\(initialAccepted\)/.test(src));
  ok(
    `${ws} treats live OR restored as accepted`,
    /const isAccepted = \(id\?: string\) => Boolean\(id && \(accepted\[id\] \|\| restored\[id\]\)\)/.test(src),
  );
  ok(
    `${ws} counts the union, not just this sitting`,
    /new Set\(\[\s*\.\.\.Object\.keys\(accepted\),\s*\.\.\.Object\.keys\(restored\),\s*\]\)\.size/.test(src),
  );
  ok(
    `${ws} no longer gates the strip badge on live state alone`,
    !/Boolean\(accepted\[img\.imageId\]\)/.test(src),
  );
  ok(
    `${ws} restored state is never mutated (no setter)`,
    !/setRestored/.test(src),
  );
  ok(`${ws} formats restored values defensively`, /Number\.isFinite\(v\) \? v\.toFixed\(dp\)/.test(src));

  // The summary table renders rows for restored measurements, where the live
  // result `r` is undefined. ANY unguarded `r.field` there throws — this is
  // the exact defect that crashed Transverse on icPx, so it is pinned for all
  // three rather than fixed once.
  const unguarded = [...src.matchAll(/\{r\.[a-zA-Z_]+|[^?]\br\.[a-zA-Z_]+\.toFixed/g)].map((m) => m[0].trim());
  ok(
    `${ws} has no unguarded live-result dereference in a restored-capable row`,
    unguarded.length === 0,
    unguarded.join(' | '),
  );
}

for (const page of ['chord', 'transverse', 'longitudinal']) {
  const src = read(`app/measure/${page}/page.tsx`);
  ok(`${page} page loads accepted measurements`, /readAcceptedMeasurements\(session\.id, '/.test(src));
  ok(`${page} page passes initialAccepted`, /initialAccepted=\{initialAccepted\}/.test(src));
}

// The accept routes and the measurement math must be untouched by a
// read-back change.
for (const r of ['chord', 'transverse', 'longitudinal']) {
  const src = read(`app/api/measure/${r}/accept/route.ts`);
  ok(`${r} accept route does not import the read-back`, !/unusable-server/.test(src));
}

console.log(
  `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
);
process.exit(failures === 0 ? 0 : 1);
