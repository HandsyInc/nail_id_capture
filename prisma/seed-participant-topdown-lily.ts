/**
 * prisma/seed-participant-topdown-lily.ts
 *
 * Temporary seed script: loads Lily's TOP_DOWN captures into a fresh
 * CaptureSession so /measure/wz can be opened and the W0/W25/W50/W75/W100
 * profile measured manually (sidewall clicks), per the beta W0 rollout.
 *
 * Lily previously had no TOP_DOWN session in this app at all (only
 * TRANSVERSE and LONGITUDINAL — see seed-participant-transverse.ts /
 * seed-participant-longitudinal.ts). These 10 photos were supplied fresh
 * into Human Geometry Assets/Participants/Lily/Raw Captures/Lily Top Down/
 * specifically to unblock this.
 *
 * No GeometryPackage/widthData pre-population here (unlike the transverse
 * script) — the Wz tool computes everything from clicks alone, in pixels;
 * it needs no calibration data to open and use.
 *
 * Usage:
 *   SEED_ARTIST_ID=<id> npx tsx prisma/seed-participant-topdown-lily.ts
 *
 * Get SEED_ARTIST_ID from:  http://localhost:3000/api/dev/whoami  (field: artist.id)
 * Note: prisma/whoami-db.ts is referenced by the existing transverse/longitudinal
 * seed scripts but does not exist in this repo — use the API route above instead.
 * Override image folder:    PARTICIPANT_IMAGE_DIR=<absolute path>
 *
 * After seeding, open:
 *   http://localhost:3000/measure/wz?sessionId=<printed id>
 */

import fs   from 'fs';
import path from 'path';
import { config }       from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { PrismaPg }     from '@prisma/adapter-pg';
import { Pool }         from 'pg';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

config({ path: path.resolve(process.cwd(), '.env.local') });
config({ path: path.resolve(process.cwd(), '.env') });

// ─────────────────────────────────────────────────────────────────────────────
// Participant manifest
// ─────────────────────────────────────────────────────────────────────────────

const PARTICIPANT = {
  name:  'Lily',
  email: 'lily-topdown@gethandsy.com',
  slug:  'lily',

  defaultImageDir: path.join(
    process.env.HOME ?? '',
    'Desktop/Handsy Platform/Human Geometry Assets/Participants/Lily/Raw Captures/Lily Top Down',
  ),

  // Filenames exactly as supplied in the folder (dash-separated,
  // "{Hand}-{Finger}-Lily.jpeg" — matches what's actually on disk; this
  // differs from Lily's space-separated Transverse/Longitudinal filenames
  // because these came from a different original source set).
  images: [
    { seq: 1,  hand: 'LEFT'  as const, finger: 'THUMB'  as const, localFile: 'Left-Thumb-Lily.jpeg'  },
    { seq: 2,  hand: 'LEFT'  as const, finger: 'INDEX'  as const, localFile: 'Left-Index-Lily.jpeg'  },
    { seq: 3,  hand: 'LEFT'  as const, finger: 'MIDDLE' as const, localFile: 'Left-Middle-Lily.jpeg' },
    { seq: 4,  hand: 'LEFT'  as const, finger: 'RING'   as const, localFile: 'Left-Ring-Lily.jpeg'   },
    { seq: 5,  hand: 'LEFT'  as const, finger: 'PINKY'  as const, localFile: 'Left-Pinky-Lily.jpeg'  },
    { seq: 6,  hand: 'RIGHT' as const, finger: 'THUMB'  as const, localFile: 'Right-Thumb-Lily.jpeg' },
    { seq: 7,  hand: 'RIGHT' as const, finger: 'INDEX'  as const, localFile: 'Right-Index-Lily.jpeg' },
    { seq: 8,  hand: 'RIGHT' as const, finger: 'MIDDLE' as const, localFile: 'Right-Middle-Lily.jpeg'},
    { seq: 9,  hand: 'RIGHT' as const, finger: 'RING'   as const, localFile: 'Right-Ring-Lily.jpeg'  },
    { seq: 10, hand: 'RIGHT' as const, finger: 'PINKY'  as const, localFile: 'Right-Pinky-Lily.jpeg' },
  ],
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// Infrastructure — identical to seed-participant-transverse.ts
// ─────────────────────────────────────────────────────────────────────────────

const pool    = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma  = new PrismaClient({ adapter });

function getR2() {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME } = process.env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME)
    throw new Error(
      'Missing R2 env vars. Expected: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, ' +
      'R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME',
    );
  return {
    client: new S3Client({
      region:   'auto',
      endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    }),
    bucketName: R2_BUCKET_NAME,
  };
}

function r2Key(slug: string, hand: string, finger: string): string {
  return `participant-seed/${slug}/topdown-${hand.toLowerCase()}-${finger.toLowerCase()}.jpg`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  const SEED_ARTIST_ID = process.env.SEED_ARTIST_ID;
  if (!SEED_ARTIST_ID) {
    console.error(
      '\n⛔  Missing SEED_ARTIST_ID.\n' +
      '    Get it from: http://localhost:3000/api/dev/whoami  (field: artist.id)\n\n' +
      '    Usage:\n      SEED_ARTIST_ID=<id> npx tsx prisma/seed-participant-topdown-lily.ts\n',
    );
    process.exit(1);
  }

  const imageDir = process.env.PARTICIPANT_IMAGE_DIR ?? PARTICIPANT.defaultImageDir;

  const artist = await prisma.artist.findUniqueOrThrow({ where: { id: SEED_ARTIST_ID } });
  console.log(`\n  Artist     : ${artist.id}  (${artist.email})`);
  console.log(`  Participant: ${PARTICIPANT.name}`);
  console.log(`  Image dir  : ${imageDir}\n`);

  // ── 1. Verify all local files exist before touching anything ───────────────
  const missing: string[] = [];
  for (const img of PARTICIPANT.images) {
    const fullPath = path.join(imageDir, img.localFile);
    if (!fs.existsSync(fullPath)) missing.push(fullPath);
  }
  if (missing.length > 0) {
    console.error('⛔  Missing image files:');
    for (const p of missing) console.error(`      ${p}`);
    console.error('\n  Override the folder with: PARTICIPANT_IMAGE_DIR=<path>\n');
    process.exit(1);
  }
  console.log(`  ✓ All ${PARTICIPANT.images.length} source images found.\n`);

  // ── 2. Upload to R2 ────────────────────────────────────────────────────────
  console.log('  Uploading to R2…');
  const { client: r2, bucketName } = getR2();
  const storageKeys = new Map<number, string>();

  for (const img of PARTICIPANT.images) {
    const key      = r2Key(PARTICIPANT.slug, img.hand, img.finger);
    const fullPath = path.join(imageDir, img.localFile);
    storageKeys.set(img.seq, key);
    process.stdout.write(`    ${img.hand.padEnd(6)} ${img.finger.padEnd(7)} → ${key} … `);
    await r2.send(new PutObjectCommand({
      Bucket:      bucketName,
      Key:         key,
      Body:        fs.readFileSync(fullPath),
      ContentType: 'image/jpeg',
    }));
    console.log('✓');
  }

  // ── 3. Create DB records ───────────────────────────────────────────────────
  console.log('\n  Creating DB records…');

  const client = await prisma.client.create({
    data: {
      artistId: artist.id,
      name:     PARTICIPANT.name,
      email:    PARTICIPANT.email,
      status:   'PENDING_CAPTURE',
    },
  });
  console.log(`    ✓ Client   : ${client.id}  (${client.name})`);

  const session = await prisma.captureSession.create({
    data: {
      clientId:             client.id,
      artistId:             artist.id,
      status:               'SUBMITTED',
      captureLinkToken:     `${PARTICIPANT.slug}-topdown-${Date.now()}`,
      captureLinkExpiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      submittedAt:          new Date(),
    },
  });
  console.log(`    ✓ Session  : ${session.id}`);

  for (const img of PARTICIPANT.images) {
    const key = storageKeys.get(img.seq)!;
    await prisma.captureImage.create({
      data: {
        sessionId:      session.id,
        imageType:      'TOP_DOWN',
        hand:           img.hand,
        finger:         img.finger,
        sequenceNumber: img.seq,
        storageKey:     key,
        mimeType:       'image/jpeg',
      },
    });
    console.log(`    ✓ Image    : seq ${String(img.seq).padStart(2)}  ${img.hand.padEnd(6)} ${img.finger}`);
  }

  // ── 4. Summary ─────────────────────────────────────────────────────────────
  const sid = session.id;
  console.log('\n══ Done ══════════════════════════════════════════════════════\n');
  console.log(`  Participant : ${PARTICIPANT.name}`);
  console.log(`  Session ID  : ${sid}`);
  console.log(`  Images      : ${PARTICIPANT.images.length} TOP_DOWN captures\n`);
  console.log('  Open the W(z) measurement workspace:');
  console.log(`\n    http://localhost:3000/measure/wz?sessionId=${sid}\n`);
  console.log('  Click through A/B + z0/z25/z50/z75/z100 sidewalls per finger;');
  console.log('  use the Summary panel to export W0..W100 once all 10 are complete.\n');
}

main()
  .catch(err => { console.error('\n⛔ ', err); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
