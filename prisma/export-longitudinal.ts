/**
 * prisma/export-longitudinal.ts
 *
 * Exports all D4.10 longitudinal measurements for a capture session to a
 * JSON file, for hand-off into the Handsy Human Geometry Library.
 *
 * Mirrors prisma/export-transverse-ic.ts exactly, reading
 * GeometryPackage.longitudinalData instead of icData. This is a read-only
 * export -- it does not touch the Human Geometry Library spreadsheet itself,
 * and does not modify anything in the app's database.
 *
 * Usage:
 *   SESSION_ID=<id> npx tsx prisma/export-longitudinal.ts
 *   SESSION_ID=<id> npx tsx prisma/export-longitudinal.ts --out lily_longitudinal_export.json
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
  console.error('\nUsage: SESSION_ID=<id> npx tsx prisma/export-longitudinal.ts [--out file.json]\n');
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
const OUT_PATH  = outArgIdx !== -1 ? process.argv[outArgIdx + 1] : `longitudinal-export-${SESSION_ID}.json`;

type Point = { x: number; y: number };

type LongitudinalRecord = {
  captureImageId:      string;
  hand:                string;
  finger:              string;
  cuticlePx:           Point;
  freeEdgePx:          Point;
  apexPx:              Point;
  chordLengthPx:       number;
  heightPx:            number;
  apexPositionRatio:   number;
  lengthMm:            number | null;
  heightMm:            number | null;
  hOverL:              number | null;
  apexPositionPercent: number | null;
  apexProvenance: {
    computerProposal?: { confidence?: 'high' | 'low'; method?: string } | null;
    acceptedProposal?: boolean;
    correctionMagnitude?: number | null;
  } | null;
  regionBlurScore: number | null;
  acceptedAt:      string;
};

/**
 * On a lookup miss, list recent CaptureSessions for any client whose name
 * looks like the one implied by SESSION_ID's context (we don't know the
 * client name here, so this lists the most recently created sessions overall)
 * so a bad copy-paste is obvious instead of a bare "not found".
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
        where:   { imageType: 'LONGITUDINAL' },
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
    select:  { id: true, version: true, pipelineVersion: true, longitudinalData: true },
  });

  if (!gp) {
    console.error('\nNo current GeometryPackage found for this session -- nothing accepted yet.\n');
    process.exit(1);
  }

  const longData = (gp.longitudinalData as Record<string, unknown> | null) ?? {};
  const longMeasurements = (longData.longitudinalMeasurements as Record<string, LongitudinalRecord>) ?? {};

  const rows = session.images.map(img => {
    const key = `${img.hand}_${img.finger}`;
    const rec = longMeasurements[key];

    if (!rec) {
      return {
        finger_key:      key,
        captureImageId:  img.id,
        hand:            img.hand,
        finger:          img.finger,
        status:          'NOT_MEASURED',
      };
    }

    // h/L and AP% are dimensionless ratios -- valid today even though mm
    // scaling (lengthMm/heightMm/hOverL/apexPositionPercent) remains
    // architecturally blocked and null. Compute the px-space equivalents
    // here so the export is usable without waiting on that unblock.
    const h_L_ratio_px = rec.chordLengthPx > 0 ? rec.heightPx / rec.chordLengthPx : null;
    const AP_pct_px    = rec.apexPositionRatio * 100;

    return {
      finger_key:      key,
      captureImageId:  img.id,
      hand:            img.hand,
      finger:          img.finger,
      status:          'MEASURED',
      // ── Human Geometry Library field mapping ──────────────────────────────
      h_L_ratio:       rec.hOverL ?? h_L_ratio_px,
      AP_pct:          rec.apexPositionPercent ?? AP_pct_px,
      h_L_ratio_source: rec.hOverL !== null ? 'mm' : 'px_ratio (mm scaling blocked -- see D4.10 notes)',
      AP_pct_source:    rec.apexPositionPercent !== null ? 'mm' : 'px_ratio (mm scaling blocked -- see D4.10 notes)',
      coverage_distance_mm: null, // not producible by D4.10 today -- requires absolute mm, still blocked
      longitudinal_method: 'LONGITUDINAL_FOUNDER_CLICK',
      // ── Provenance / confidence signals ────────────────────────────────────
      apex_auto_confidence:   rec.apexProvenance?.computerProposal?.confidence ?? null,
      apex_proposal_accepted: rec.apexProvenance?.acceptedProposal ?? null,
      apex_correction_px:     rec.apexProvenance?.correctionMagnitude ?? null,
      region_blur_score:      rec.regionBlurScore,
      accepted_at:            rec.acceptedAt,
      // ── Raw pixel data, kept for audit trail ───────────────────────────────
      cuticlePx:        rec.cuticlePx,
      freeEdgePx:        rec.freeEdgePx,
      apexPx:            rec.apexPx,
      chordLengthPx:     rec.chordLengthPx,
      heightPx:          rec.heightPx,
      apexPositionRatio: rec.apexPositionRatio,
    };
  });

  const output = {
    exportedAt:             new Date().toISOString(),
    sessionId:              session.id,
    clientName:             session.client?.name ?? null,
    geometryPackageId:      gp.id,
    geometryPackageVersion: gp.version,
    pipelineVersion:        gp.pipelineVersion,
    fingerCount:            rows.length,
    measuredCount:          rows.filter(r => r.status === 'MEASURED').length,
    fingers:                rows,
  };

  fs.writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));

  console.log(`\n══ Longitudinal export — ${session.client?.name ?? session.id} ══\n`);
  console.log(`  Session:            ${session.id}`);
  console.log(`  GeometryPackage:    ${gp.id} (v${gp.version}, ${gp.pipelineVersion})`);
  console.log(`  Fingers measured:   ${output.measuredCount} / ${output.fingerCount}`);
  console.log(`  Written to:         ${OUT_PATH}\n`);

  for (const r of rows) {
    if (r.status === 'NOT_MEASURED') {
      console.log(`  ⨯ ${r.finger_key.padEnd(14)} not measured yet`);
    } else {
      console.log(`  ✓ ${r.finger_key.padEnd(14)} h/L=${r.h_L_ratio?.toFixed(4)}  AP%=${r.AP_pct?.toFixed(1)}  (${r.h_L_ratio_source})  blur=${r.region_blur_score ?? '—'}`);
    }
  }
  console.log('');
}

main()
  .catch(err => { console.error(err); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
