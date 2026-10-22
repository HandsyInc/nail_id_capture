/**
 * Regression test for the hand-rolled SigV4 presigner in lib/r2-presign.ts.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/_presign-check.ts
 *
 * Why this exists
 * ---------------
 * A wrong signature does not fail loudly at build time — it fails at the
 * participant's first photo, on their phone, as an opaque 403 from R2. So
 * the signing math was checked against the reference implementation
 * (@smithy/signature-v4, the library the official AWS presigner is built
 * on) and the results frozen here as golden values.
 *
 * How the reference check was done
 * --------------------------------
 * Signing the identical request with @smithy/signature-v4 at a fixed
 * instant produced a byte-identical canonical path, query string, and
 * signature — once one deliberate difference was accounted for.
 *
 * That difference is the payload hash. We sign UNSIGNED-PAYLOAD, which is
 * the S3/R2 convention for presigned URLs: the browser streams a Blob the
 * server never sees, so its hash cannot be known at signing time. A bare
 * SignatureV4 with no request body instead hashes the empty string.
 * Substituting SHA256("") into our own canonical request reproduced the
 * reference signature exactly, which is what proves the rest of the
 * construction — path encoding, query ordering, credential scope, and the
 * HMAC key chain — is correct.
 *
 * SHA256("") variant, confirmed equal to @smithy/signature-v4:
 *   b661eb3c9e44c71a7bb0fb6a3fc984c2c606666066a4f04a537a3b920bcba4ea
 *
 * The reference library is intentionally NOT a dependency here — this test
 * runs standalone so it cannot rot when node_modules changes.
 */

process.env.R2_ACCOUNT_ID = 'testaccount123';
process.env.R2_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE';
process.env.R2_SECRET_ACCESS_KEY = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
process.env.R2_BUCKET_NAME = 'handsy-captures-dev';

const FIXED = new Date('2026-08-01T12:34:56.000Z');
const RealDate = Date;

const EXPECTED_PATH =
  '/handsy-captures-dev/captures/cap_1f0d2b6e-7a41-4c33-9e2a-5d8c0b7f1234/07.jpg';
const EXPECTED_SIGNATURE =
  'dce83d26005d0d2f3e5820f83e01f07dbda3d1b89145f65aedf6fdfa0cd4fa29';
const EXPECTED_QUERY_KEYS = [
  'X-Amz-Algorithm',
  'X-Amz-Credential',
  'X-Amz-Date',
  'X-Amz-Expires',
  'X-Amz-Signature',
  'X-Amz-SignedHeaders',
];

class FrozenDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) {
      super(FIXED.getTime());
    } else {
      super(...(args as [number]));
    }
  }
  static now(): number {
    return FIXED.getTime();
  }
}

async function main(): Promise<void> {
  const { presignR2Put, captureObjectKey } = await import('@/lib/r2-presign');

  const key = captureObjectKey('cap_1f0d2b6e-7a41-4c33-9e2a-5d8c0b7f1234', 7);

  globalThis.Date = FrozenDate as DateConstructor;
  const { url } = presignR2Put({ key, expiresInSeconds: 900 });
  globalThis.Date = RealDate;

  const parsed = new URL(url);
  const signature = parsed.searchParams.get('X-Amz-Signature');
  const queryKeys = [...parsed.searchParams.keys()].sort();

  const failures: string[] = [];

  if (key !== 'captures/cap_1f0d2b6e-7a41-4c33-9e2a-5d8c0b7f1234/07.jpg') {
    failures.push(`object key changed: ${key}`);
  }
  if (parsed.hostname !== 'testaccount123.r2.cloudflarestorage.com') {
    failures.push(`unexpected host: ${parsed.hostname}`);
  }
  if (parsed.pathname !== EXPECTED_PATH) {
    failures.push(`path: expected ${EXPECTED_PATH}, got ${parsed.pathname}`);
  }
  if (signature !== EXPECTED_SIGNATURE) {
    failures.push(`signature: expected ${EXPECTED_SIGNATURE}, got ${signature}`);
  }
  if (queryKeys.join(',') !== EXPECTED_QUERY_KEYS.join(',')) {
    failures.push(`query params: got ${queryKeys.join(',')}`);
  }
  if (parsed.searchParams.get('X-Amz-SignedHeaders') !== 'host') {
    failures.push('SignedHeaders must be exactly "host"');
  }

  if (failures.length > 0) {
    console.error('PRESIGN REGRESSION FAILED:');
    for (const failure of failures) console.error('  -', failure);
    process.exit(1);
  }

  console.log('presign regression OK');
  console.log('  path     :', parsed.pathname);
  console.log('  signature:', signature);
}

main().catch((err) => {
  console.error('PRESIGN CHECK ERRORED', err);
  process.exit(1);
});
