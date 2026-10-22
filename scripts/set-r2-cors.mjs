/**
 * Applies the CORS policy the browser needs in order to PUT capture images
 * straight to R2.
 *
 * Direct-to-R2 upload is what removes Vercel's 4.5 MB request body limit
 * from the capture path, but a browser will refuse the PUT unless the
 * bucket itself says the origin is allowed. This is bucket configuration,
 * not application code, so it has to be applied once per bucket — it is
 * not something a deploy can carry.
 *
 * Run from the repo root:
 *
 *   node scripts/set-r2-cors.mjs
 *
 * Reads R2 credentials from .env.local directly, so it needs no flags, no
 * dotenv dependency, and no particular Node version.
 *
 * Safe to re-run: PutBucketCors replaces the whole policy with this one.
 */

import { readFileSync } from 'node:fs';
import { S3Client, PutBucketCorsCommand, GetBucketCorsCommand } from '@aws-sdk/client-s3';

/** Minimal .env reader — KEY=value, optional quotes, # comments ignored. */
function loadEnvLocal() {
  let raw;
  try {
    raw = readFileSync(new URL('../.env.local', import.meta.url), 'utf8');
  } catch {
    return;
  }
  for (const line of raw.split('\n')) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (process.env[key] !== undefined) continue;
    process.env[key] = rawValue.trim().replace(/^["']|["']$/g, '');
  }
}

loadEnvLocal();

const accountId = process.env.R2_ACCOUNT_ID;
const accessKeyId = process.env.R2_ACCESS_KEY_ID;
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
const bucketName = process.env.R2_BUCKET_NAME;

if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
  console.error(
    'Missing R2 environment variables. Run from the repo root, where .env.local lives.'
  );
  process.exit(1);
}

const client = new S3Client({
  region: 'auto',
  endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId, secretAccessKey },
});

/**
 * Vercel mints a new hostname for every preview deploy, so pinning a
 * single origin would break on the next push. The wildcard covers
 * *.vercel.app; localhost stays for founder-local testing.
 *
 * https://capture.gethandsy.com is the live participant host and is listed
 * EXPLICITLY: the *.vercel.app wildcard does not cover a custom domain, so
 * without this entry the browser refuses the direct PUT and every shot fails
 * at upload even when presigning succeeds.
 *
 * ExposeHeaders is empty and only PUT is allowed — this policy permits
 * browsers to write objects and nothing else. Reads still go through the
 * application, never directly from a browser.
 */
const CORS_RULES = [
  {
    AllowedOrigins: [
      'https://capture.gethandsy.com',
      'https://*.vercel.app',
      'http://localhost:3000',
    ],
    AllowedMethods: ['PUT'],
    AllowedHeaders: ['content-type'],
    MaxAgeSeconds: 3600,
  },
];

await client.send(
  new PutBucketCorsCommand({
    Bucket: bucketName,
    CORSConfiguration: { CORSRules: CORS_RULES },
  })
);

const confirmed = await client.send(new GetBucketCorsCommand({ Bucket: bucketName }));

console.log(`CORS applied to bucket: ${bucketName}`);
console.log(JSON.stringify(confirmed.CORSRules, null, 2));
