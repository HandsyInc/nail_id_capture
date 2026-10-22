/**
 * Resend must not be constructed at module load.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/resend-lazy-init.test.ts
 *
 * The production build failed with:
 *
 *   Error: Missing API key. Pass it to the constructor `new Resend("re_123")`
 *   at /api/send-confirmation/route
 *
 * `new Resend(undefined)` throws synchronously. Three route modules called it
 * at module scope, and `next build` imports every route module to collect
 * route metadata — so the constructor ran at build time, in an environment
 * with no email key, and failed the build before any request existed.
 *
 * Four things must hold:
 *   A. The Resend constructor genuinely throws on a missing key (the premise;
 *      if a future upgrade changes this, the diagnosis needs revisiting).
 *   B. Importing each email route with NO key set does not throw — this is
 *      the build condition, reproduced directly.
 *   C. No route constructs Resend at module scope any more.
 *   D. At request time a missing key yields a clear 503 that names the
 *      variable, and a present key yields a real client.
 *
 * Pure — no network, no email is ever sent.
 */

import { readFileSync } from 'fs';
import path from 'path';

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

const EMAIL_ROUTES = [
  'app/api/send-confirmation/route.ts',
  'app/api/submit-photos/route.ts',
  'app/api/test-email/route.ts',
];

// Reproduce the build environment: no key present, for the whole run.
const SAVED_KEY = process.env.RESEND_API_KEY;
delete process.env.RESEND_API_KEY;

async function main() {
  // ── A. The premise ─────────────────────────────────────────────────────────

  console.log('\nA. Resend constructor behaviour');

  const { Resend } = await import('resend');

  let constructorThrew = false;
  let message = '';
  try {
    new Resend(undefined as unknown as string);
  } catch (err) {
    constructorThrew = true;
    message = err instanceof Error ? err.message : String(err);
  }
  ok(
    'new Resend(undefined) throws synchronously',
    constructorThrew,
    message.slice(0, 60),
  );
  ok(
    'the thrown message matches the reported build failure',
    message.includes('Missing API key'),
  );

  let withKeyOk = true;
  try {
    new Resend('re_test_notarealkey');
  } catch {
    withKeyOk = false;
  }
  ok('new Resend("re_…") constructs fine with any key', withKeyOk);

  // ── B. The build condition, reproduced ─────────────────────────────────────

  console.log('\nB. Importing each email route with no key set');

  ok('RESEND_API_KEY is unset for this run', process.env.RESEND_API_KEY === undefined);

  const imported: Record<string, any> = {};

  for (const rel of EMAIL_ROUTES) {
    const spec = '@/' + rel.replace(/\.ts$/, '');
    let threw: string | null = null;
    try {
      imported[rel] = await import(spec);
    } catch (err) {
      threw = err instanceof Error ? err.message : String(err);
    }
    ok(`${rel} imports without throwing`, threw === null, threw ?? '');
  }

  for (const rel of EMAIL_ROUTES) {
    ok(`${rel} still exports POST`, typeof imported[rel]?.POST === 'function');
  }

  // ── C. No module-scope construction remains ────────────────────────────────

  console.log('\nC. No module-scope Resend construction');

  for (const rel of EMAIL_ROUTES) {
    const src = readFileSync(path.join(REPO_ROOT, rel), 'utf8');

    // A `new Resend(` at column 0 of a line that is not inside a function is
    // the exact shape that broke the build.
    const moduleScopeCtor = /^(?:const|let|var)\s+\w+\s*=\s*new\s+Resend\s*\(/m.test(src);
    ok(`${rel} has no module-scope \`new Resend(...)\``, !moduleScopeCtor);

    ok(
      `${rel} obtains the client via getResendClient()`,
      /getResendClient\(\)/.test(src),
    );
    ok(
      `${rel} returns the not-configured response when the key is absent`,
      /if\s*\(\s*!resend\s*\)\s*return\s+emailNotConfiguredResponse\(\)/.test(src),
    );
  }

  // Nothing anywhere else should construct Resend at module scope either.
  const helperSrc = readFileSync(path.join(REPO_ROOT, 'lib', 'resend.ts'), 'utf8');
  ok(
    'lib/resend.ts constructs Resend only inside a function',
    !/^(?:const|let|var)\s+\w+\s*=\s*new\s+Resend\s*\(/m.test(helperSrc) &&
      /function getResendClient/.test(helperSrc),
  );

  // ── D. Request-time behaviour ──────────────────────────────────────────────

  console.log('\nD. Request-time behaviour');

  const resendLib = await import('@/lib/resend');

  ok('getResendClient() returns null with no key', resendLib.getResendClient() === null);
  ok('isResendConfigured() is false with no key', resendLib.isResendConfigured() === false);

  const res = resendLib.emailNotConfiguredResponse();
  ok('not-configured response is 503', res.status === 503, String(res.status));

  const body = await res.json();
  ok(
    'the error names RESEND_API_KEY so the fix is obvious',
    typeof body?.error === 'string' && body.error.includes('RESEND_API_KEY'),
    String(body?.error ?? '').slice(0, 70),
  );

  // Each handler must return that 503 rather than throwing, for a request that
  // would otherwise have tried to send.
  for (const rel of EMAIL_ROUTES) {
    const POST = imported[rel].POST as (req: Request) => Promise<Response>;
    let status = 0;
    let threw: string | null = null;
    try {
      const response = await POST(
        new Request('http://localhost/x', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'n', email: 'e@example.com', nailId: 'x', photos: [] }),
        }) as any,
      );
      status = response.status;
    } catch (err) {
      threw = err instanceof Error ? err.message : String(err);
    }
    ok(`${rel} POST returns 503 instead of throwing`, threw === null && status === 503,
      threw ?? `status ${status}`);
  }

  // With a key present, the client is real and memoised.
  process.env.RESEND_API_KEY = 're_test_notarealkey';
  try {
    const client = resendLib.getResendClient();
    ok('getResendClient() returns a client once the key is set', client !== null);
    ok('isResendConfigured() is true with a key', resendLib.isResendConfigured() === true);
    ok('the client is memoised across calls', resendLib.getResendClient() === client);
    ok('the client exposes emails.send', typeof (client as any)?.emails?.send === 'function');
  } finally {
    delete process.env.RESEND_API_KEY;
  }
}

main()
  .then(() => {
    if (SAVED_KEY !== undefined) process.env.RESEND_API_KEY = SAVED_KEY;
    console.log(
      `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
    );
    process.exit(failures === 0 ? 0 : 1);
  })
  .catch((err) => {
    console.error('\nHARNESS ERROR', err);
    process.exit(1);
  });
