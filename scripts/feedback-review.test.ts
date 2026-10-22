/**
 * Founder feedback-review regression check.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/feedback-review.test.ts
 *
 * Two things this guards:
 *
 *   1. The review screen stays READ-ONLY. It exists to look at submissions
 *      the artist already made; if a write ever creeps in, a founder could
 *      alter validation evidence after the fact, which would quietly
 *      destroy the point of collecting it blind.
 *
 *   2. The feedback photo route stays FOUNDER-GATED and key-pinned. It
 *      serves participant photos out of R2, and unlike the older capture
 *      image route it must not be readable by anyone holding a token.
 *
 * Static analysis over source. No database, no network.
 */

import { readFileSync } from 'node:fs';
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

const REVIEW_PAGE = 'app/clients/[id]/feedback/page.tsx';
const PHOTO_ROUTE = 'app/api/feedback/photo/[token]/[handFinger]/route.ts';

// ---------------------------------------------------------------------------
console.log('\nA. Review page exists and is reachable');
// ---------------------------------------------------------------------------

{
  const page = read(REVIEW_PAGE);
  ok('review page exists', page.length > 0);
  ok('scoped to the signed-in artist', page.includes('getOrCreateArtist'));
  ok(
    'client lookup is ownership-checked',
    /findFirst\(\{\s*where:\s*\{\s*id:\s*params\.id,\s*artistId:\s*artist\.id/.test(page),
  );

  const clientPage = read('app/clients/[id]/page.tsx');
  ok(
    'linked from the client record',
    clientPage.includes('/feedback`}') || clientPage.includes('}/feedback'),
  );

  const locked = read('app/clients/[id]/locked-predictions/page.tsx');
  ok('linked from locked predictions', locked.includes('/feedback`}'));

  const middleware = read('middleware.ts');
  ok('sits behind the /clients auth boundary', middleware.includes("'/clients(.*)'"));
}

// ---------------------------------------------------------------------------
console.log('\nB. Review page shows everything that was submitted');
// ---------------------------------------------------------------------------

{
  const page = read(REVIEW_PAGE);
  for (const [label, needle] of [
    ['submission status', 'status'],
    ['submitted timestamp', 'submittedAt'],
    ['link issued timestamp', 'createdAt'],
    ['expiry', 'expiresAt'],
    ['candidate/size worn', 'Size / option worn'],
    ['fit result', 'fitResult'],
    ['notes', 'notes'],
    ['photo', 'photoKey'],
    ['linked prediction shape', 'shape'],
    ['linked snapshot version', 'snapshot'],
    ['engine identifier', 'engineIdentifier'],
  ] as const) {
    ok(`renders ${label}`, page.includes(needle));
  }
  ok(
    'pending links are labelled rather than shown as empty',
    page.includes('Not submitted yet'),
  );
}

// ---------------------------------------------------------------------------
console.log('\nC. Review page performs no writes');
// ---------------------------------------------------------------------------

{
  const page = read(REVIEW_PAGE);
  const writeCalls = [
    '.update(',
    '.create(',
    '.delete(',
    '.upsert(',
    '.updateMany(',
    '.deleteMany(',
    '.createMany(',
  ];
  for (const call of writeCalls) {
    ok(`no prisma ${call.replace(/[.(]/g, '')} call`, !page.includes(call));
  }
  ok('no server action defined on the page', !page.includes('"use server"'));
  ok('no form element on the page', !/<form\b/.test(page));
  ok(
    'does not regenerate or mint tokens',
    !page.includes('randomUUID') && !page.includes('generateValidationFeedbackLink'),
  );
}

// ---------------------------------------------------------------------------
console.log('\nD. Photo route is founder-gated and key-pinned');
// ---------------------------------------------------------------------------

{
  const route = read(PHOTO_ROUTE);

  ok('requires a signed-in artist', route.includes('getOrCreateArtist'));
  ok('returns 401 when unauthenticated', /status:\s*401/.test(route));
  ok(
    'checks the feedback belongs to this artist',
    route.includes('client.artistId !== artist.id'),
  );
  ok(
    'rebuilds the storage key server-side rather than trusting input',
    route.includes('const expectedKey = `try-these-feedback/'),
  );
  ok(
    'refuses when the recorded key does not match',
    route.includes('recordedKey !== expectedKey'),
  );
  ok(
    'validates the finger against HAND_FINGERS',
    route.includes('HAND_FINGERS.includes(handFinger)'),
  );
  ok('only defines GET', route.includes('export async function GET') && !/export async function (POST|PUT|DELETE|PATCH)\b/.test(route));
  ok('performs no writes', !/prisma\.[a-zA-Z]+\.(update|create|delete|upsert)/.test(route));
  ok('is not cached publicly', route.includes('"private, max-age=3600"'));
}

// ---------------------------------------------------------------------------
console.log('\nE. Public submission path untouched');
// ---------------------------------------------------------------------------

{
  const actions = read('app/try-these/[token]/actions.ts');
  ok('submit action still present', actions.includes('submitValidationFeedback'));
  ok(
    'still writes the same four item fields',
    ['selectedOption', 'fitResult', 'notes', 'photoKey'].every((f) => actions.includes(f)),
  );
  ok(
    'photo storage key format unchanged',
    actions.includes('`try-these-feedback/${token}/${hf}.jpg`'),
  );
  ok(
    'still marks SUBMITTED with a timestamp',
    actions.includes('status: "SUBMITTED"') && actions.includes('submittedAt: new Date()'),
  );

  const publicPage = read('app/try-these/[token]/page.tsx');
  ok('public form still binds the submit action', publicPage.includes('submitValidationFeedback'));
}

console.log(
  `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
);
process.exit(failures === 0 ? 0 : 1);
