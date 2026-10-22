/**
 * prisma/seed-participant-transverse-chelle.ts
 *
 * Reusable seed script: loads Chelle's transverse captures into a fresh
 * CaptureSession and pre-populates GeometryPackage.widthData so the
 * /measure/transverse workspace shows calibrated mm values immediately.
 *
 * Mirrors prisma/seed-participant-transverse.ts (Lily) exactly. Kept as a
 * separate file per participant rather than overwriting the Lily manifest,
 * same pattern used for the longitudinal seed script.
 *
 * ── Where the widthMm values below come from ──────────────────────────────────
 * Chelle has no calibrated top-down chord-width capture in this app yet (no
 * SAM2 top-down session has been run for her). The values below are her "Raw
 * Width" figures from Human Geometry Card v2.1, Section 1A -- sourced from
 * Artist Pilot V1.xlsx (an artist/caliper measurement), rated High confidence
 * on the card itself, and already reviewed as part of Chelle's HGL audit
 * (Chelle_HGL_Backfill_Plan.xlsx, decision E2). Using them here only seeds the
 * app's mm scale for IC computation -- it does NOT write anything to the
 * Human Geometry Library, and does not resolve E2 (the still-open decision
 * about whether these caliper values and the Fiji-macro pixel data share a
 * common physical reference point). That stays a library-side decision for
 * later, separate from this app-side scaling step.
 *
 * No H-matrix computation needed — transverse images have no reference card.
 *
 * Usage:
 *   SEED_ARTIST_ID=<id> npx tsx prisma/seed-participant-transverse-chelle.ts
 *
 * Get SEED_ARTIST_ID from:  npx tsx prisma/whoami-db.ts
 * Override image folder:    PARTICIPANT_IMAGE_DIR=<absolute path>
 *
 * After seeding, open:
 *   http://localhost:3000/measure/transverse?sessionId=<printed id>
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
  name:  'Chelle',
  email: 'chelle-transverse@gethandsy.com',
  slug:  'chelle',

  defaultImageDir: path.join(
    process.env.HOME ?? '',
    'Desktop/Handsy Platform/Human Geometry Assets/Participants/Chelle/Raw Captures/Chelle Transverse',
  ),

  /** Raw Width (mm) from Human Geometry Card v2.1, Section 1A. High confidence per the card. */
  widthMm: {
    LEFT_THUMB:   11.62,
    LEFT_INDEX:    9.33,
    LEFT_MIDDLE:  10.72,
    LEFT_RING:     8.90,
    LEFT_PINKY:    7.01,
    RIGHT_THUMB:  12.35,
    RIGHT_INDEX:   9.75,
    RIGHT_MIDDLE: 10.91,
    RIGHT_RING:    9.33,
    RIGHT_PINKY:   7.84,
  } as Record<string, number>,

  images: [
    { seq: 1,  hand: 'LEFT'  as const, finger: 'THUMB'  as const, localFile: 'Chelle Left Thumb Transverse.jpg'   },
    { seq: 2,  hand: 'LEFT'  as const, finger: 'INDEX'  as const, localFile: 'Chelle Left Index Transverse.jpg'   },
    { seq: 3,  hand: 'LEFT'  as const, finger: 'MIDDLE' as const, localFile: 'Chelle Left Middle Transverse.jpg'  },
    { seq: 4,  hand: 'LEFT'  as const, finger: 'RING'   as const, localFile: 'Chelle Left Ring Transverse.jpg'    },
    { seq: 5,  hand: 'LEFT'  as const, finger: 'PINKY'  as const, localFile: 'Chelle Left Pinky Transverse.jpg'   },
    { seq: 6,  hand: 'RIGHT' as const, finger: 'THUMB'  as const, localFile: 'Chelle Right Thumb Transverse.jpg'  },
    { seq: 7,  hand: 'RIGHT' as const, finger: 'INDEX'  as const, localFile: 'Chelle Right Index Transverse.jpg'  },
    { seq: 8,  hand: 'RIGHT' as const, finger: 'MIDDLE' as const, localFile: 'Chelle Right Middle Transverse.jpg' },
    { seq: 9,  hand: 'RIGHT' as const, finger: 'RING'   as const, localFile: 'Chelle Right Ring Transverse.jpg'   },
    { seq: 10, hand: 'RIGHT' as const, finger: 'PINKY'  as const, localFile: 'Chelle Right Pinky Transverse.jpg'  },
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
      '    Get it from: npx tsx prisma/whoami-db.ts\n\n' +
      '    Usage:\n      SEED_ARTIST_ID=<id> npx tsx prisma/seed-participant-transverse-chelle.ts\n',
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

  // ── 4. GeometryPackage — pre-populate widthData from Card v2.1 raw widths ──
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
  console.log(`  Wmax loaded : ${Object.keys(chordMeasurements).length} fingers (mm-scaled IC available immediately, from Card v2.1 raw widths)\n`);
  console.log('  Open the transverse measurement workspace:');
  console.log(`\n    http://localhost:3000/measure/transverse?sessionId=${sid}\n`);
  console.log('  IC measurements will be written to GeometryPackage.icData');
  console.log('  as each finger is accepted in the UI.\n');
}

main()
  .catch(err => { console.error('\n⛔ ', err); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
