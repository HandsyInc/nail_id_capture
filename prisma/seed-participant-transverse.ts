/**
 * prisma/seed-participant-transverse.ts
 *
 * Reusable seed script: loads a participant's transverse captures into a fresh
 * CaptureSession and pre-populates GeometryPackage.widthData so the
 * /measure/transverse workspace shows calibrated mm values immediately.
 *
 * No H-matrix computation needed — transverse images have no reference card.
 * Scale comes from the calibrated Wmax values in the participant manifest below.
 *
 * Usage:
 *   SEED_ARTIST_ID=<id> npx tsx prisma/seed-participant-transverse.ts
 *
 * Get SEED_ARTIST_ID from:  http://localhost:3000/api/dev/whoami
 * Override image folder:    PARTICIPANT_IMAGE_DIR=<absolute path>
 *
 * After seeding, open:
 *   http://localhost:3000/measure/transverse?sessionId=<printed id>
 *
 * ── To add a new participant ──────────────────────────────────────────────────
 * Replace the PARTICIPANT constant below. Everything else is generic.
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
// Participant manifest — replace this block for a new participant
// ─────────────────────────────────────────────────────────────────────────────

/**
 * widthMm: calibrated Wmax from the accepted top-down measurement for each
 * finger. Keyed as HAND_FINGER (Prisma enum values, uppercase).
 * These populate GeometryPackage.widthData.chordMeasurements so the transverse
 * workspace can compute IC in mm without a separate chord measurement session.
 */
const PARTICIPANT = {
  name:  'Lily',
  email: 'lily-transverse@gethandsy.com',
  /** Slug used for R2 storage keys. Lowercase, no spaces. */
  slug:  'lily',

  /**
   * Default image folder. Override at runtime with PARTICIPANT_IMAGE_DIR.
   * Should be the absolute path to the folder containing the transverse JPEGs.
   */
  defaultImageDir: path.join(
    process.env.HOME ?? '',
    'Desktop/Handsy Platform/Human Geometry Assets/Participants/Lily/Raw Captures/Lily Transverse',
  ),

  /** Wmax (mm) from accepted top-down captures — one entry per finger. */
  widthMm: {
    LEFT_THUMB:   12.96,
    LEFT_INDEX:    9.57,
    LEFT_MIDDLE:   9.09,
    LEFT_RING:     8.45,
    LEFT_PINKY:    7.18,
    RIGHT_THUMB:  12.06,
    RIGHT_INDEX:   9.90,
    RIGHT_MIDDLE:  9.35,
    RIGHT_RING:    8.17,
    RIGHT_PINKY:   7.34,
  } as Record<string, number>,

  /**
   * Transverse images in order. seq numbers are arbitrary within this session —
   * they just need to be unique. The hand/finger values must match Prisma enums
   * (uppercase). Use the primary capture for any finger that has multiple takes.
   */
  images: [
    { seq: 1,  hand: 'LEFT'  as const, finger: 'THUMB'  as const, localFile: 'Lily Left Thumb Transverse.jpg'     },
    { seq: 2,  hand: 'LEFT'  as const, finger: 'INDEX'  as const, localFile: 'Lily Left Index Transverse.jpg'     },
    { seq: 3,  hand: 'LEFT'  as const, finger: 'MIDDLE' as const, localFile: 'Lily Left Middle Transverse 2.jpg'  }, // v2 = primary
    { seq: 4,  hand: 'LEFT'  as const, finger: 'RING'   as const, localFile: 'Lily Left Ring Transverse.jpg'      },
    { seq: 5,  hand: 'LEFT'  as const, finger: 'PINKY'  as const, localFile: 'Lily Left Pinky Transverse.jpg'     },
    { seq: 6,  hand: 'RIGHT' as const, finger: 'THUMB'  as const, localFile: 'Lily Right Thumb Transverse.jpg'    },
    { seq: 7,  hand: 'RIGHT' as const, finger: 'INDEX'  as const, localFile: 'Lily Right Index Transverse.jpg'    },
    { seq: 8,  hand: 'RIGHT' as const, finger: 'MIDDLE' as const, localFile: 'Lily RIght Middle Transverse.jpg'   }, // note: upstream filename typo preserved
    { seq: 9,  hand: 'RIGHT' as const, finger: 'RING'   as const, localFile: 'Lily Right Ring Transverse.jpg'     },
    { seq: 10, hand: 'RIGHT' as const, finger: 'PINKY'  as const, localFile: 'Lily Right Pinky Transverse.jpg'    },
  ],
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// Infrastructure — nothing below needs changing per participant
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
  return `participant-seed/${slug}/transverse-${hand.toLowerCase()}-${finger.toLowerCase()}.jpg`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  const SEED_ARTIST_ID = process.env.SEED_ARTIST_ID;
  if (!SEED_ARTIST_ID) {
    console.error(
      '\n⛔  Missing SEED_ARTIST_ID.\n' +
      '    Get it from: http://localhost:3000/api/dev/whoami\n\n' +
      '    Usage:\n      SEED_ARTIST_ID=<id> npx tsx prisma/seed-participant-transverse.ts\n',
    );
    process.exit(1);
  }

  const imageDir = process.env.PARTICIPANT_IMAGE_DIR ?? PARTICIPANT.defaultImageDir;

  const artist = await prisma.artist.findUniqueOrThrow({ where: { id: SEED_ARTIST_ID } });
  console.log(`\n  Artist   : ${artist.id}  (${artist.email})`);
  console.log(`  Participant: ${PARTICIPANT.name}`);
  console.log(`  Image dir: ${imageDir}\n`);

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
      captureLinkToken:     `${PARTICIPANT.slug}-transverse-${Date.now()}`,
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
        imageType:      'TRANSVERSE',
        hand:           img.hand,
        finger:         img.finger,
        sequenceNumber: img.seq,
        storageKey:     key,
        mimeType:       'image/jpeg',
      },
    });
    console.log(`    ✓ Image    : seq ${String(img.seq).padStart(2)}  ${img.hand.padEnd(6)} ${img.finger}`);
  }

  // ── 4. GeometryPackage — pre-populate widthData from calibrated Wmax ───────
  //
  // chordMeasurements mirrors the format written by /api/measure/chord/accept:
  //   { [HAND_FINGER]: { width_mm: number } }
  //
  // The transverse page reads this to show calibrated widthMm per finger,
  // enabling IC computation in mm immediately without a chord session.

  const chordMeasurements: Record<string, { width_mm: number }> = {};
  for (const [key, mm] of Object.entries(PARTICIPANT.widthMm)) {
    chordMeasurements[key] = { width_mm: mm };
  }

  const handsyFit = await prisma.handsyFit.create({
    data: { publicIdentifier: `${PARTICIPANT.slug}-transverse-${Date.now()}` },
  });

  const gp = await prisma.geometryPackage.create({
    data: {
      handsyFitId:      handsyFit.id,
      captureSessionId: session.id,
      version:          1,
      isCurrent:        true,
      pipelineVersion:  'founder-measure-v1',
      widthData: { chordMeasurements } as object,
    },
  });

  // Link the session and client to the HandsyFit
  await prisma.captureSession.update({
    where: { id: session.id },
    data:  { handsyFitId: handsyFit.id },
  });
  await prisma.client.update({
    where: { id: client.id },
    data:  { handsyFitId: handsyFit.id },
  });

  console.log(`    ✓ GeoPkg   : ${gp.id}  (widthData pre-populated for ${Object.keys(chordMeasurements).length} fingers)`);

  // ── 5. Summary ─────────────────────────────────────────────────────────────
  const sid = session.id;
  console.log('\n══ Done ══════════════════════════════════════════════════════\n');
  console.log(`  Participant : ${PARTICIPANT.name}`);
  console.log(`  Session ID  : ${sid}`);
  console.log(`  Images      : ${PARTICIPANT.images.length} TRANSVERSE captures`);
  console.log(`  Wmax loaded : ${Object.keys(chordMeasurements).length} fingers (mm-scaled IC available immediately)\n`);
  console.log('  Open the transverse measurement workspace:');
  console.log(`\n    http://localhost:3000/measure/transverse?sessionId=${sid}\n`);
  console.log('  IC measurements will be written to GeometryPackage.icData');
  console.log('  as each finger is accepted in the UI.\n');
}

main()
  .catch(err => { console.error('\n⛔ ', err); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
