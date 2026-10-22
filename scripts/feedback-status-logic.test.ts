/**
 * Feedback-link status grouping — regression check.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/feedback-status-logic.test.ts
 *
 * This exists because the reporting script gave a WRONG answer at exactly
 * the moment it mattered. It asked "does this client have any submitted
 * row?", found an unrelated single-style Stiletto submission from an
 * earlier link, and reported a combined bundle as successful while all
 * three of its rows were still PENDING. That nearly cost a re-test.
 *
 * The scenario in section A is that exact case, encoded so it cannot recur.
 */

import {
  groupFeedbackRows,
  verdictLine,
  type FeedbackRowLike,
} from '@/lib/feedback-bundle-status';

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

function row(over: Partial<FeedbackRowLike>): FeedbackRowLike {
  return {
    token: 'try_x',
    bundleToken: null,
    shape: 'ALMOND',
    status: 'PENDING',
    submittedAt: null,
    fingerCount: 0,
    ...over,
  };
}

// ---------------------------------------------------------------------------
console.log('\nA. The exact false positive that occurred');
// ---------------------------------------------------------------------------

{
  const BUNDLE = 'set_e3dc2b76';

  // Three pending bundle rows, plus one submitted single-style Stiletto
  // link from earlier — the real state of ZZ Stacey Test 02.
  const rows: FeedbackRowLike[] = [
    row({ token: 'try_a', bundleToken: BUNDLE, shape: 'ALMOND' }),
    row({ token: 'try_b', bundleToken: BUNDLE, shape: 'COFFIN' }),
    row({ token: 'try_c', bundleToken: BUNDLE, shape: 'STILETTO' }),
    row({
      token: 'try_old',
      bundleToken: null,
      shape: 'STILETTO',
      status: 'SUBMITTED',
      submittedAt: new Date('2026-07-30T10:00:00Z'),
      fingerCount: 8,
    }),
  ];

  const groups = groupFeedbackRows(rows);
  const bundle = groups.find((g) => g.key === BUNDLE);
  const single = groups.find((g) => g.key === 'try_old');

  ok('the bundle and the single link are separate groups', groups.length === 2);
  ok('bundle holds exactly its three rows', bundle?.rows.length === 3);
  ok('bundle is classified as combined', bundle?.kind === 'combined');
  ok('single link is classified as single', single?.kind === 'single');

  ok(
    'BUNDLE READS NOT SUBMITTED despite a submitted single-style row',
    bundle?.verdict === 'not_submitted',
    `verdict=${bundle?.verdict}`,
  );
  ok('the single-style link still reads submitted', single?.verdict === 'submitted');
  ok(
    'the bundle verdict says nothing was written',
    verdictLine(bundle!).includes('NOT SUBMITTED'),
  );
  ok(
    'a submitted single-style row never contributes to the bundle counts',
    bundle?.submittedRows === 0 && bundle?.pendingRows === 3,
  );
}

// ---------------------------------------------------------------------------
console.log('\nB. Partial, empty and complete bundles are distinguished');
// ---------------------------------------------------------------------------

{
  const B = 'set_partial';
  const partial = groupFeedbackRows([
    row({ token: 't1', bundleToken: B, status: 'SUBMITTED', fingerCount: 5 }),
    row({ token: 't2', bundleToken: B }),
    row({ token: 't3', bundleToken: B }),
  ])[0];
  ok('a half-written bundle reads partial', partial.verdict === 'partial');
  ok(
    'partial names how many remain and promises no overwrite',
    verdictLine(partial).includes('2 still pending') &&
      verdictLine(partial).includes('never overwritten'),
  );

  const empty = groupFeedbackRows([
    row({ token: 'e1', bundleToken: 'set_e', status: 'SUBMITTED', fingerCount: 0 }),
    row({ token: 'e2', bundleToken: 'set_e', status: 'SUBMITTED', fingerCount: 0 }),
  ])[0];
  ok(
    'submitted-but-no-answers is not reported as success',
    empty.verdict === 'submitted_empty',
    `verdict=${empty.verdict}`,
  );

  const done = groupFeedbackRows([
    row({ token: 'd1', bundleToken: 'set_d', status: 'SUBMITTED', fingerCount: 9 }),
    row({ token: 'd2', bundleToken: 'set_d', status: 'SUBMITTED', fingerCount: 7 }),
    row({ token: 'd3', bundleToken: 'set_d', status: 'SUBMITTED', fingerCount: 10 }),
  ])[0];
  ok('a fully answered bundle reads submitted', done.verdict === 'submitted');
  ok('and counts the rows carrying answers', done.rowsWithAnswers === 3);
}

// ---------------------------------------------------------------------------
console.log('\nC. Grouping edge cases');
// ---------------------------------------------------------------------------

{
  ok('no rows yields no groups', groupFeedbackRows([]).length === 0);

  const twoBundles = groupFeedbackRows([
    row({ token: 'a', bundleToken: 'set_1' }),
    row({ token: 'b', bundleToken: 'set_2', status: 'SUBMITTED', fingerCount: 3 }),
  ]);
  ok('two bundles stay separate', twoBundles.length === 2);
  ok(
    'one bundle submitting does not affect the other',
    twoBundles.find((g) => g.key === 'set_1')?.verdict === 'not_submitted' &&
      twoBundles.find((g) => g.key === 'set_2')?.verdict === 'submitted',
  );

  const singles = groupFeedbackRows([
    row({ token: 's1' }),
    row({ token: 's2', status: 'SUBMITTED', fingerCount: 4 }),
  ]);
  ok('each single-style link is its own group', singles.length === 2);
  ok(
    'single-style links never merge with each other',
    singles.every((g) => g.rows.length === 1),
  );
}

// ---------------------------------------------------------------------------
console.log('\nD. The failure is now diagnosable');
// ---------------------------------------------------------------------------

{
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  const path = require('node:path') as typeof import('node:path');
  const action = readFileSync(
    path.join(process.cwd(), 'app/try-these/set/[bundleToken]/actions.ts'),
    'utf8',
  );
  const page = readFileSync(
    path.join(process.cwd(), 'app/try-these/set/[bundleToken]/page.tsx'),
    'utf8',
  );

  ok('failures carry a reference code shown to the artist', action.includes('reference ${ref}'));
  ok('the same reference is logged server-side', action.includes('ref=${ref}'));
  ok('the bundle token is logged with it', action.includes('bundle=${bundleToken}'));
  ok('photo uploads get headroom beyond the 10s default', page.includes('maxDuration = 60'));
}

console.log(
  `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
);
process.exit(failures === 0 ? 0 : 1);
