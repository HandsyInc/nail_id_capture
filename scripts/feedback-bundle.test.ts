/**
 * Consolidated Try These link — safety regression check.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/feedback-bundle.test.ts
 *
 * The consolidated link touches the one part of the system that must never
 * move: locked predictions and already-submitted feedback. So this checks
 * the properties that keep it safe rather than the happy path:
 *
 *   A. The migration is purely additive — no column becomes NOT NULL, no
 *      row is rewritten, nothing is dropped. Existing single-style links
 *      and submitted responses survive untouched.
 *   B. Each response stays bound to its own locked prediction and shape.
 *   C. Nothing in this feature writes to LockedPrediction or reruns the
 *      engine.
 *   D. A re-submit cannot overwrite feedback the artist already sent.
 *   E. The public page is structurally sound (no nested forms) and reuses
 *      the existing photo key format, so founder review keeps working.
 *
 * Static analysis over source and SQL — no database, no generated Prisma
 * client, no network.
 */

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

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

function read(rel: string): string {
  return readFileSync(path.join(process.cwd(), rel), 'utf8');
}

const SCHEMA = 'prisma/schema.prisma';
const MINT_ACTION = 'app/clients/[id]/locked-predictions/feedback-actions.ts';
const BUNDLE_ACTION = 'app/try-these/set/[bundleToken]/actions.ts';
const BUNDLE_PAGE = 'app/try-these/set/[bundleToken]/page.tsx';
const SINGLE_ACTION = 'app/try-these/[token]/actions.ts';

// ---------------------------------------------------------------------------
console.log('\nA. Data-model addition is minimal and non-destructive');
// ---------------------------------------------------------------------------

{
  const schema = read(SCHEMA);
  ok('bundleToken is nullable', /bundleToken\s+String\?/.test(schema));
  ok('bundleToken is indexed', schema.includes('@@index([bundleToken])'));
  ok(
    'bundleToken is NOT unique (three rows share one)',
    !/bundleToken\s+String\?\s+@unique/.test(schema),
  );
  ok(
    'each row still owns its own unique token',
    /token\s+String\s+@unique/.test(schema),
  );
  ok(
    'lockedPredictionId is still required per row',
    /lockedPredictionId String\b/.test(schema) &&
      !/lockedPredictionId String\?/.test(schema),
  );
  ok('no new model was introduced', !schema.includes('model ValidationFeedbackBundle'));

  // The migration itself.
  const migrationDirs = readdirSync(path.join(process.cwd(), 'prisma/migrations')).filter(
    (d) => d.includes('validation_feedback_bundle'),
  );
  ok('migration exists', migrationDirs.length === 1, migrationDirs.join(', '));

  if (migrationDirs.length === 1) {
    const sql = read(`prisma/migrations/${migrationDirs[0]}/migration.sql`);
    const upper = sql.toUpperCase();

    ok('adds the column', upper.includes('ADD COLUMN "BUNDLETOKEN"'));
    ok('creates the index', upper.includes('CREATE INDEX'));

    for (const forbidden of [
      'DROP TABLE',
      'DROP COLUMN',
      'SET NOT NULL',
      'DELETE FROM',
      'UPDATE "VALIDATIONFEEDBACK"',
      'TRUNCATE',
      'ALTER COLUMN',
    ]) {
      ok(`migration contains no ${forbidden}`, !upper.includes(forbidden));
    }
  }
}

// ---------------------------------------------------------------------------
console.log('\nB. Responses stay bound to their own prediction and shape');
// ---------------------------------------------------------------------------

{
  const mint = read(MINT_ACTION);
  ok(
    'one row is created per prediction',
    mint.includes('createMany') && mint.includes('lockedPredictionId'),
  );
  ok('rows share one bundleToken', mint.includes('bundleToken,'));
  ok(
    'newest run wins per shape, so one style is never shown twice',
    mint.includes('newestByShape'),
  );
  ok(
    'refuses on an unapproved snapshot',
    mint.includes('snapshot.status !== "APPROVED"'),
  );
  ok(
    'refuses when no prediction exists yet',
    mint.includes('predictions.length === 0'),
  );
  ok('reuses a live bundle rather than minting duplicates', mint.includes('existing?.bundleToken'));

  const submit = read(BUNDLE_ACTION);
  ok(
    'submit writes per row, keyed by that row id',
    /where:\s*\{\s*id:\s*row\.id\s*\}/.test(submit),
  );
  ok(
    'form fields are namespaced by the row token, not by shape name',
    submit.includes('`${row.token}.${hf}`'),
  );
  ok(
    'photo keys are namespaced by the row token',
    submit.includes('`try-these-feedback/${row.token}/${hf}.jpg`'),
  );
}

// ---------------------------------------------------------------------------
console.log('\nC. The engine and locked predictions are never touched');
// ---------------------------------------------------------------------------

{
  for (const rel of [MINT_ACTION, BUNDLE_ACTION, BUNDLE_PAGE]) {
    const src = read(rel);
    ok(
      `${path.basename(rel)} — no write to LockedPrediction`,
      !/prisma\.lockedPrediction\.(update|create|delete|upsert)/.test(src),
    );
    ok(
      `${path.basename(rel)} — no engine invocation`,
      !src.includes('runFrozenEngine') &&
        !src.includes('runEngineForCurrentSnapshot') &&
        !src.includes('runAllThreeShapes'),
    );
  }
}

// ---------------------------------------------------------------------------
console.log('\nD. Existing submissions cannot be overwritten');
// ---------------------------------------------------------------------------

{
  const submit = read(BUNDLE_ACTION);
  ok(
    'already-submitted rows are skipped',
    /if \(row\.status === "SUBMITTED"\) \{[\s\S]{0,120}continue;/.test(submit),
  );
  ok('a fully submitted bundle is rejected', submit.includes('every((r) => r.status === "SUBMITTED")'));
  ok('an expired link is rejected', submit.includes('expiresAt.getTime() <= Date.now()'));

  const mint = read(MINT_ACTION);
  ok(
    'minting never updates an existing feedback row',
    !/prisma\.validationFeedback\.(update|updateMany|delete|deleteMany)/.test(mint),
  );

  // The single-style path must be byte-for-byte intact in the ways that matter.
  const single = read(SINGLE_ACTION);
  ok('single-style action still exists', single.includes('submitValidationFeedback'));
  ok(
    'single-style photo key format unchanged',
    single.includes('`try-these-feedback/${token}/${hf}.jpg`'),
  );
  ok(
    'single-style still refuses a second submit',
    single.includes('Already submitted'),
  );
}

// ---------------------------------------------------------------------------
console.log('\nE. Public page structure and founder visibility');
// ---------------------------------------------------------------------------

{
  const page = read(BUNDLE_PAGE);
  const form = read('components/try-these/BundleFeedbackForm.tsx');

  // The form now lives in the client component that owns submit state; the
  // page is a server shell. Exactly one <form> across the pair, and it must
  // not be in the server page (a server-action form there is what could not
  // report success or failure back to the artist).
  const pageForms = (page.match(/<form\b/g) ?? []).length;
  const compForms = (form.match(/<form\b/g) ?? []).length;
  ok('server shell renders no form', pageForms === 0, `found=${pageForms}`);
  ok('client component owns exactly one form', compForms === 1, `found=${compForms}`);
  ok(
    'submission is handled in the client, not a raw server action',
    form.includes('onSubmit={handleSubmit}') && !form.includes('action={'),
  );

  ok('shows every shape in the bundle', form.includes('shapes.map'));
  ok('renders one Submit for the whole page', page.includes('BundleFeedbackForm') && (form.match(/type="submit"/g) ?? []).length === 1);
  ok(
    'never fetches geometry or capture data',
    !page.includes('captureImage') &&
      !page.includes('geometryPackage') &&
      !page.includes('canonicalGeometrySnapshot'),
  );
  ok(
    'notes and photo fields are present per finger',
    form.includes('.notes`}') && form.includes('.photo`}'),
  );
  ok(
    'text fields use the readable-contrast class',
    form.includes("className=\"handsy-field\""),
  );

  // Founder review reads rows by clientId, so bundle rows appear with no change.
  const review = read('app/clients/[id]/feedback/page.tsx');
  ok(
    'founder review still lists rows per client (bundle rows included)',
    review.includes('validationFeedback.findMany') && review.includes('clientId: client.id'),
  );
  ok('founder review still shows shape per row', review.includes('lockedPrediction'));
}

console.log(
  `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
);
process.exit(failures === 0 ? 0 : 1);
