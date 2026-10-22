/**
 * prisma/export-transverse-ic.ts
 *
 * Exports all D4.9 transverse IC measurements for a capture session to a
 * JSON file, for hand-off into the Handsy Human Geometry Library.
 *
 * This is a read-only export -- it does not touch the Human Geometry Library
 * spreadsheet itself, and does not modify anything in the app's database.
 * Run this locally (it needs your local DATABASE_URL); the output file is
 * what gets shared for the import step.
 *
 * Usage:
 *   SESSION_ID=<id> npx tsx prisma/export-transverse-ic.ts
 *   SESSION_ID=<id> npx tsx prisma/export-transverse-ic.ts --out lily_transverse_export.json
 *
 * Unlike audit-d4-9.ts (which only checks 3 hardcoded fingers for a smoke
 * test), this walks every TRANSVERSE image actually attached to the session,
 * so it works for all 10 fingers.
 */

import path from 'path';
import fs   from 'fs';
import { config }       from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { PrismaPg }     from '@prisma/adapter-pg';
import { Pool }         from 'pg';

config({ path: path.resolve(process.cwd(), '.env.local') });
config({ path: path.resolve(process.cwd(), '.env') });

const pool    = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma  = new PrismaClient({ adapter });

const RAW_SESSION_ID = process.env.SESSION_ID;
if (!RAW_SESSION_ID) {
  console.error('\nUsage: SESSION_ID=<id> npx tsx prisma/export-transverse-ic.ts [--out file.json]\n');
  process.exit(1);
}

// Defensive: strip whitespace/quotes that commonly sneak in when an id is
// copy-pasted out of a wrapped terminal line (an 80-col terminal will wrap a
// long cuid across two lines, and copying that selection can inject a
// newline/space into the middle of the id) or out of shell history.
const SESSION_ID = RAW_SESSION_ID.trim().replace(/^['"]|['"]$/g, '');
if (SESSION_ID !== RAW_SESSION_ID) {
  console.warn(`  (note: trimmed whitespace/quotes from SESSION_ID -- raw env value was ${JSON.stringify(RAW_SESSION_ID)})`);
}

const outArgIdx = process.argv.indexOf('--out');
const OUT_PATH  = outArgIdx !== -1 ? process.argv[outArgIdx + 1] : `transverse-ic-export-${SESSION_ID}.json`;

type ICRecord = {
  captureImageId:  string;
  hand:            string;
  finger:          string;
  chordEndpointsPx: [{ x: number; y: number }, { x: number; y: number }];
  apexPx:          { x: number; y: number };
  chordLengthPx:   number;
  sagittaPx:       number;
  arcScore:        number;
  chordWidthMm:    number | null;
  sagittaMm:       number | null;
  icMm:            number | null;
  apexProvenance:  {
    computerProposal?: { confidence?: 'high' | 'low'; method?: string } | null;
    acceptedProposal?: boolean;
    correctionMagnitude?: number | null;
  } | null;
  regionBlurScore: number | null;
  acceptedAt:      string;
};

/** Recompute IC in px the same way the UI does, since it isn't persisted. */
function circumscribedRadiusPx(chordPx: number, sagittaPx: number): number | null {
  if (sagittaPx <= 0.1) return null;
  return (chordPx * chordPx + 4 * sagittaPx * sagittaPx) / (4 * sagittaPx);
}

/**
 * On a lookup miss, list recent CaptureSessions across the database so a bad
 * copy-paste is obvious instead of a bare "not found".
 */
async function reportCandidates() {
  const candidates = await prisma.captureSession.findMany({
    orderBy: { createdAt: 'desc' },
    take:    8,
    select: {
      id:        true,
      createdAt: true,
      client:    { select: { name: true } },
      images:    { select: { imageType: true }, distinct: ['imageType'] },
    },
  });
  if (candidates.length === 0) return;
  console.error('\n  Most recent CaptureSessions on this database (check for a copy-paste mismatch):\n');
  for (const c of candidates) {
    const types = c.images.map(i => i.imageType).join(', ') || '(no images)';
    console.error(`    ${c.id}   ${(c.client?.name ?? '(no client)').padEnd(10)} ${types}   created ${c.createdAt.toISOString()}`);
  }
  console.error('\n  Re-copy the id directly from that list -- watch for whitespace/line-wrap artifacts introduced when copying wrapped terminal text.\n');
}

async function main() {
  const session = await prisma.captureSession.findUnique({
    where:  { id: SESSION_ID },
    select: {
      id: true,
      client: { select: { name: true } },
      images: {
        where:   { imageType: 'TRANSVERSE' },
        orderBy: { sequenceNumber: 'asc' },
        select:  { id: true, hand: true, finger: true, sequenceNumber: true },
      },
    },
  });

  if (!session) {
    console.error(`Session ${SESSION_ID} not found.`);
    await reportCandidates();
    process.exit(1);
  }

  const gp = await prisma.geometryPackage.findFirst({
    where:   { captureSessionId: SESSION_ID, isCurrent: true },
    orderBy: { version: 'desc' },
    select:  { id: true, version: true, pipelineVersion: true, icData: true },
  });

  if (!gp) {
    console.error('\nNo current GeometryPackage found for this session -- nothing accepted yet.\n');
    process.exit(1);
  }

  const icData = (gp.icData as Record<string, unknown> | null) ?? {};
  const icMeasurements = (icData.icMeasurements as Record<string, ICRecord>) ?? {};

  const rows = session.images.map(img => {
    const key = `${img.hand}_${img.finger}`;
    const rec = icMeasurements[key];

    if (!rec) {
      return {
        finger_key:      key,
        captureImageId:  img.id,
        hand:            img.hand,
        finger:          img.finger,
        status:          'NOT_MEASURED',
      };
    }

    const icPx = circumscribedRadiusPx(rec.chordLengthPx, rec.sagittaPx);

    return {
      finger_key:      key,
      captureImageId:  img.id,
      hand:            img.hand,
      finger:          img.finger,
      status:          'MEASURED',
      // ── Human Geometry Library field mapping ──────────────────────────────
      IC_mm:           rec.icMm,
      h_mm:            rec.sagittaMm,
      h_c_ratio:       rec.arcScore,
      IC_px:           icPx !== null ? Math.round(icPx * 100) / 100 : null,
      chord_width_mm:  rec.chordWidthMm,
      chord_source:    'transverse_edge_clicks',
      // ── Provenance / confidence signals ────────────────────────────────────
      apex_auto_confidence:     rec.apexProvenance?.computerProposal?.confidence ?? null,
      apex_proposal_accepted:   rec.apexProvenance?.acceptedProposal ?? null,
      apex_correction_px:       rec.apexProvenance?.correctionMagnitude ?? null,
      region_blur_score:        rec.regionBlurScore,
      accepted_at:              rec.acceptedAt,
      // ── Raw pixel data, kept for audit trail ───────────────────────────────
      chordEndpointsPx: rec.chordEndpointsPx,
      apexPx:           rec.apexPx,
      chordLengthPx:    rec.chordLengthPx,
      sagittaPx:        rec.sagittaPx,
    };
  });

  const output = {
    exportedAt:       new Date().toISOString(),
    sessionId:        session.id,
    clientName:       session.client?.name ?? null,
    geometryPackageId: gp.id,
    geometryPackageVersion: gp.version,
    pipelineVersion:  gp.pipelineVersion,
    fingerCount:      rows.length,
    measuredCount:    rows.filter(r => r.status === 'MEASURED').length,
    fingers:          rows,
  };

  fs.writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));

  console.log(`\n══ Transverse IC export — ${session.client?.name ?? session.id} ══\n`);
  console.log(`  Session:            ${session.id}`);
  console.log(`  GeometryPackage:    ${gp.id} (v${gp.version}, ${gp.pipelineVersion})`);
  console.log(`  Fingers measured:   ${output.measuredCount} / ${output.fingerCount}`);
  console.log(`  Written to:         ${OUT_PATH}\n`);

  for (const r of rows) {
    if (r.status === 'NOT_MEASURED') {
      console.log(`  ⨯ ${r.finger_key.padEnd(14)} not measured yet`);
    } else {
      console.log(`  ✓ ${r.finger_key.padEnd(14)} IC=${r.IC_mm?.toFixed(2)}mm  h=${r.h_mm?.toFixed(2)}mm  h/c=${r.h_c_ratio?.toFixed(3)}  blur=${r.region_blur_score ?? '—'}`);
    }
  }
  console.log('');
}

main()
  .catch(err => { console.error(err); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
