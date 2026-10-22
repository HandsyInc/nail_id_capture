/**
 * prisma/seed-participant-longitudinal-kiva.ts
 *
 * Reusable seed script: loads Kiva's longitudinal (side-view) captures into
 * a fresh CaptureSession so the /measure/longitudinal (D4.10) workspace can
 * be used on them.
 *
 * Mirrors prisma/seed-participant-longitudinal.ts (Lily) / -chelle.ts /
 * -alexa.ts exactly, minus the widthData pre-population step -- D4.10 has no
 * chord-mm cross-reference to preload yet (mm scaling is architecturally
 * blocked; see components/measure/LongitudinalCanvas.tsx buildResult()
 * comment). Kept as a separate file per participant, same pattern as the
 * transverse seeders.
 *
 * Usage:
 *   SEED_ARTIST_ID=<id> npx tsx prisma/seed-participant-longitudinal-kiva.ts
 *
 * Get SEED_ARTIST_ID from:  npx tsx prisma/whoami-db.ts
 * Override image folder:    PARTICIPANT_IMAGE_DIR=<absolute path>
 *
 * After seeding, open:
 *   http://localhost:3000/measure/longitudinal?sessionId=<printed id>
 *
 * ── Before running ────────────────────────────────────────────────────────────
 * This creates a NEW Client + CaptureSession record, same as every other
 * participant seed script -- Kiva currently has no transverse IC data in the
 * app either (her transverse raw-capture set has a missing L Middle and an
 * injured R Index photo, a separate known issue unrelated to this
 * longitudinal seed), so this session stands alone.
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
  name:  'Kiva',
  email: 'kiva-longitudinal@gethandsy.com',
  slug:  'kiva',

  defaultImageDir: path.join(
    process.env.HOME ?? '',
    'Desktop/Handsy Platform/Human Geometry Assets/Participants/Kiva/Raw Captures/Kiva Longitudinal',
  ),

  /**
   * Longitudinal images in order. Filenames below are copied verbatim from
   * what's on disk today, including one upstream typo ("RIght" instead of
   * "Right" on Pinky only) -- do not "fix" this here, fix it on disk if you
   * want, but the script must match what actually exists.
   */
  images: [
    { seq: 1,  hand: 'LEFT'  as const, finger: 'THUMB'  as const, localFile: 'Kiva Left Thumb Longitudinal.jpg'   },
    { seq: 2,  hand: 'LEFT'  as const, finger: 'INDEX'  as const, localFile: 'Kiva Left Index Longitudinal.jpg'   },
    { seq: 3,  hand: 'LEFT'  as const, finger: 'MIDDLE' as const, localFile: 'Kiva Left Middle Longitudinal.jpg'  },
    { seq: 4,  hand: 'LEFT'  as const, finger: 'RING'   as const, localFile: 'Kiva Left Ring Longitudinal.jpg'    },
    { seq: 5,  hand: 'LEFT'  as const, finger: 'PINKY'  as const, localFile: 'Kiva Left Pinky Longitudinal.jpg'   },
    { seq: 6,  hand: 'RIGHT' as const, finger: 'THUMB'  as const, localFile: 'Kiva Right Thumb Longitudinal.jpg'  },
    { seq: 7,  hand: 'RIGHT' as const, finger: 'INDEX'  as const, localFile: 'Kiva Right Index Longitudinal.jpg'  },
    { seq: 8,  hand: 'RIGHT' as const, finger: 'MIDDLE' as const, localFile: 'Kiva Right Middle Longitudinal.jpg' },
    { seq: 9,  hand: 'RIGHT' as const, finger: 'RING'   as const, localFile: 'Kiva Right Ring Longitudinal.jpg'   },
    { seq: 10, hand: 'RIGHT' as const, finger: 'PINKY'  as const, localFile: 'Kiva RIght Pinky Longitudinal.jpg'  }, // note: upstream filename typo preserved
  ],
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// Infrastructure — identical to seed-participant-longitudinal.ts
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
  return `participant-seed/${slug}/longitudinal-${hand.toLowerCase()}-${finger.toLowerCase()}.jpg`;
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
      '    Usage:\n      SEED_ARTIST_ID=<id> npx tsx prisma/seed-participant-longitudinal-kiva.ts\n',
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
      captureLinkToken:     `${PARTICIPANT.slug}-longitudinal-${Date.now()}`,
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
        imageType:      'LONGITUDINAL',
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
  // No GeometryPackage pre-population -- D4.10 has nothing to preload (no
  // chord-mm cross-reference exists yet). A GeometryPackage will be
  // auto-created by /api/measure/longitudinal/accept on the first finger accepted.

  const sid = session.id;
  console.log('\n══ Done ══════════════════════════════════════════════════════\n');
  console.log(`  Participant : ${PARTICIPANT.name}`);
  console.log(`  Session ID  : ${sid}`);
  console.log(`  Images      : ${PARTICIPANT.images.length} LONGITUDINAL captures`);
  console.log('  mm scale    : none preloaded -- D4.10 mm scaling is architecturally blocked today.');
  console.log('                h/L and AP% will still compute as valid pixel-space ratios.\n');
  console.log('  Open the longitudinal measurement workspace:');
  console.log(`\n    http://localhost:3000/measure/longitudinal?sessionId=${sid}\n`);
  console.log('  Measurements will be written to GeometryPackage.longitudinalData');
  console.log('  as each finger is accepted in the UI.\n');
}

main()
  .catch(err => { console.error('\n⛔ ', err); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
