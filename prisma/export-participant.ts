/**
 * prisma/export-participant.ts
 *
 * Generic, name-driven replacement for the ad-hoc find-alexa-sessions.ts +
 * run-alexa-exports.sh combo built while onboarding Alexa. That workflow
 * required copying a CaptureSession.id by hand between two script runs,
 * which failed repeatedly on "Session not found" -- traced back to "l" vs
 * "1" transcription errors when a cuid got read off a screenshot/terminal
 * instead of used programmatically. This script removes the manual step
 * entirely: give it a participant name, it finds the right sessions and
 * writes both export files itself. Nothing to copy, nothing to retype.
 *
 * What it does, for a given participant display name:
 *   1. Finds the Client row(s) matching that name (case-insensitive).
 *   2. Across all of that participant's CaptureSessions, picks the best
 *      TRANSVERSE session and the best LONGITUDINAL session independently --
 *      "best" means: has a current GeometryPackage with that type's data
 *      field populated, preferring 10/10 fingers measured. If a fully-measured
 *      (10/10) session exists for a type, it wins outright regardless of age;
 *      otherwise the partially-measured session for that type is used and
 *      flagged as partial in the console output (not an error -- a participant
 *      may legitimately be mid-capture).
 *
 *      If MORE THAN ONE session qualifies, this script EXITS rather than
 *      choosing. Silently preferring one is how a participant's card can be
 *      rebuilt from a different capture session than the one it was approved
 *      from -- see validation/studies/S2b_alexa_provenance_trace.md. Name the
 *      approved session explicitly with --transverse-session <CaptureSession.id>
 *      and/or --longitudinal-session <CaptureSession.id>.
 *   3. Exports each found session using the exact same field mapping as
 *      export-transverse-ic.ts / export-longitudinal.ts (this script
 *      inlines that logic rather than importing it, matching this repo's
 *      existing convention of duplicating infra code across sibling
 *      scripts -- see the seed-participant-*.ts family for precedent).
 *   4. Writes both JSON files to participant's Working Analysis folder:
 *        Desktop/Handsy Platform/Human Geometry Assets/Participants/<Name>/Working Analysis/<slug>-transverse-ic-export.json
 *        Desktop/Handsy Platform/Human Geometry Assets/Participants/<Name>/Working Analysis/<slug>-longitudinal-export.json
 *      Override the base participants directory with PARTICIPANTS_DIR, or
 *      the exact output paths with --transverse-out / --longitudinal-out.
 *
 * This is still read-only against the app database -- it does not modify
 * CaptureSession, GeometryPackage, or anything else. Run it locally (it
 * needs your local DATABASE_URL).
 *
 * Usage:
 *   npx tsx prisma/export-participant.ts <ParticipantName>
 *   npx tsx prisma/export-participant.ts Samantha
 *   npx tsx prisma/export-participant.ts Kiva
 *
 *   # Alexa has two measured TRANSVERSE sessions; the approved one is pinned
 *   # in her Working Analysis PROVENANCE note.
 *   npx tsx prisma/export-participant.ts Alexa \
 *     --transverse-session cmrdrj68y0001ju8zh0ncl34k \
 *     --longitudinal-session cmrdrenuw0001hb8zya1tfbuu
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

const PARTICIPANT_NAME = process.argv[2];
if (!PARTICIPANT_NAME) {
  console.error('\nUsage: npx tsx prisma/export-participant.ts <ParticipantName>\n');
  console.error('  e.g.: npx tsx prisma/export-participant.ts Alexa\n');
  process.exit(1);
}

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

const PARTICIPANTS_DIR = process.env.PARTICIPANTS_DIR ?? path.join(
  process.env.HOME ?? '',
  'Desktop/Handsy Platform/Human Geometry Assets/Participants',
);

const SLUG = PARTICIPANT_NAME.toLowerCase();
const WORKING_ANALYSIS_DIR = path.join(PARTICIPANTS_DIR, PARTICIPANT_NAME, 'Working Analysis');
const TRANSVERSE_OUT   = argValue('--transverse-out')   ?? path.join(WORKING_ANALYSIS_DIR, `${SLUG}-transverse-ic-export.json`);
const LONGITUDINAL_OUT = argValue('--longitudinal-out') ?? path.join(WORKING_ANALYSIS_DIR, `${SLUG}-longitudinal-export.json`);

// Explicit session pins. When a participant has more than one qualifying
// session for a capture type, this script refuses to guess (see pickBest) and
// requires the caller to name the session. Nothing else about the export
// changes -- these only select which CaptureSession is read.
const TRANSVERSE_SESSION   = argValue('--transverse-session');
const LONGITUDINAL_SESSION = argValue('--longitudinal-session');

type Point = { x: number; y: number };

type ICRecord = {
  captureImageId:  string;
  hand:            string;
  finger:          string;
  chordEndpointsPx: [Point, Point];
  apexPx:          Point;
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

/** Recompute IC in px the same way the UI does, since it isn't persisted. */
function circumscribedRadiusPx(chordPx: number, sagittaPx: number): number | null {
  if (sagittaPx <= 0.1) return null;
  return (chordPx * chordPx + 4 * sagittaPx * sagittaPx) / (4 * sagittaPx);
}

type SessionCandidate = {
  id:        string;
  createdAt: Date;
  imageTypes: string[];
  gp: {
    id: string;
    version: number;
    pipelineVersion: string;
    icData: unknown;
    longitudinalData: unknown;
  } | null;
  icCount:   number;
  longCount: number;
};

async function main() {
  const clients = await prisma.client.findMany({
    where: { name: { equals: PARTICIPANT_NAME, mode: 'insensitive' } },
    select: {
      id: true,
      createdAt: true,
      captureSessions: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          createdAt: true,
          images: { select: { imageType: true } },
          geometryPackages: {
            where:   { isCurrent: true },
            orderBy: { version: 'desc' },
            take:    1,
            select:  { id: true, version: true, pipelineVersion: true, icData: true, longitudinalData: true },
          },
        },
      },
    },
  });

  if (clients.length === 0) {
    console.error(`\nNo Client found with name "${PARTICIPANT_NAME}" (case-insensitive). Check spelling, or that this DB is the one the seed scripts wrote to.\n`);
    process.exit(1);
  }

  const candidates: SessionCandidate[] = [];
  for (const client of clients) {
    for (const s of client.captureSessions) {
      const gp = s.geometryPackages[0] ?? null;
      const icMeasurements   = (gp?.icData as any)?.icMeasurements ?? null;
      const longMeasurements = (gp?.longitudinalData as any)?.longitudinalMeasurements ?? null;
      candidates.push({
        id:        s.id,
        createdAt: s.createdAt,
        imageTypes: [...new Set(s.images.map(i => i.imageType))],
        gp:        gp as SessionCandidate['gp'],
        icCount:   icMeasurements   ? Object.keys(icMeasurements).length   : 0,
        longCount: longMeasurements ? Object.keys(longMeasurements).length : 0,
      });
    }
  }

  if (candidates.length === 0) {
    console.error(`\nClient "${PARTICIPANT_NAME}" exists but has no CaptureSessions at all.\n`);
    process.exit(1);
  }

  /** Pick the candidate session for a capture type.
   *
   *  Fully-measured (10/10) sessions win outright regardless of age. If exactly
   *  one qualifies, it is used. If MORE THAN ONE qualifies the script refuses to
   *  guess and exits -- silently preferring one (previously: most recently
   *  created) is how a participant's card can be rebuilt from a different
   *  capture session than the one it was approved from, without anyone
   *  noticing. Pass --transverse-session / --longitudinal-session to choose. */
  function pickBest(
    imageType: string,
    countKey: 'icCount' | 'longCount',
    pinnedId?: string,
  ): SessionCandidate | null {
    const relevant = candidates.filter(c => c.imageTypes.includes(imageType) && c[countKey] > 0);
    if (relevant.length === 0) return null;

    const flag = `--${imageType.toLowerCase()}-session`;

    if (pinnedId) {
      const hit = relevant.find(c => c.id === pinnedId);
      if (!hit) {
        console.error(`\n${flag} ${pinnedId} is not a measured ${imageType} session for ${PARTICIPANT_NAME}.`);
        console.error('  Measured sessions of this type:');
        for (const c of relevant) {
          console.error(`    ${c.id}  ${c.createdAt.toISOString()}  ${c[countKey]}/10`);
        }
        console.error('');
        process.exit(1);
      }
      return hit;
    }

    const complete = relevant.filter(c => c[countKey] === 10);
    const pool = complete.length > 0 ? complete : relevant;

    if (pool.length > 1) {
      console.error(`\nAMBIGUOUS: ${pool.length} qualifying ${imageType} sessions for ${PARTICIPANT_NAME}.`);
      console.error('  Refusing to guess -- the wrong choice silently rewrites the geometry card.\n');
      for (const c of pool) {
        console.error(`    ${c.id}  ${c.createdAt.toISOString()}  ${c[countKey]}/10`);
      }
      console.error(`\n  Re-run naming the approved session explicitly, e.g.:`);
      console.error(`    npx tsx prisma/export-participant.ts ${PARTICIPANT_NAME} ${flag} ${pool[0].id}\n`);
      process.exit(1);
    }

    return pool[0];
  }

  const transverseSession   = pickBest('TRANSVERSE', 'icCount', TRANSVERSE_SESSION);
  const longitudinalSession = pickBest('LONGITUDINAL', 'longCount', LONGITUDINAL_SESSION);

  console.log(`\n══ Resolving sessions for ${PARTICIPANT_NAME} ══\n`);
  console.log(`  Clients matched      : ${clients.length}`);
  console.log(`  CaptureSessions found: ${candidates.length}`);

  if (transverseSession) {
    console.log(`  Transverse session   : ${transverseSession.id}  (${transverseSession.icCount}/10 measured${transverseSession.icCount < 10 ? ' -- PARTIAL' : ''})`);
  } else {
    console.log('  Transverse session   : none found with any measured fingers -- skipping transverse export.');
  }
  if (longitudinalSession) {
    console.log(`  Longitudinal session : ${longitudinalSession.id}  (${longitudinalSession.longCount}/10 measured${longitudinalSession.longCount < 10 ? ' -- PARTIAL' : ''})`);
  } else {
    console.log('  Longitudinal session : none found with any measured fingers -- skipping longitudinal export.');
  }

  fs.mkdirSync(WORKING_ANALYSIS_DIR, { recursive: true });

  if (transverseSession) await exportTransverse(transverseSession);
  if (longitudinalSession) await exportLongitudinal(longitudinalSession);

  if (!transverseSession && !longitudinalSession) {
    console.log(`\nNo measured sessions of either type found for ${PARTICIPANT_NAME} -- nothing exported.\n`);
  }
  console.log('');
}

// ── Transverse export -- field mapping mirrors export-transverse-ic.ts exactly ──
async function exportTransverse(candidate: SessionCandidate) {
  const session = await prisma.captureSession.findUniqueOrThrow({
    where:  { id: candidate.id },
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

  const gp = candidate.gp!;
  const icData = (gp.icData as Record<string, unknown> | null) ?? {};
  const icMeasurements = (icData.icMeasurements as Record<string, ICRecord>) ?? {};

  const rows = session.images.map(img => {
    const key = `${img.hand}_${img.finger}`;
    const rec = icMeasurements[key];

    if (!rec) {
      return { finger_key: key, captureImageId: img.id, hand: img.hand, finger: img.finger, status: 'NOT_MEASURED' as const };
    }

    const icPx = circumscribedRadiusPx(rec.chordLengthPx, rec.sagittaPx);

    return {
      finger_key:      key,
      captureImageId:  img.id,
      hand:            img.hand,
      finger:          img.finger,
      status:          'MEASURED' as const,
      IC_mm:           rec.icMm,
      h_mm:            rec.sagittaMm,
      h_c_ratio:       rec.arcScore,
      IC_px:           icPx !== null ? Math.round(icPx * 100) / 100 : null,
      chord_width_mm:  rec.chordWidthMm,
      chord_source:    'transverse_edge_clicks',
      apex_auto_confidence:   rec.apexProvenance?.computerProposal?.confidence ?? null,
      apex_proposal_accepted: rec.apexProvenance?.acceptedProposal ?? null,
      apex_correction_px:     rec.apexProvenance?.correctionMagnitude ?? null,
      region_blur_score:      rec.regionBlurScore,
      accepted_at:            rec.acceptedAt,
      chordEndpointsPx: rec.chordEndpointsPx,
      apexPx:           rec.apexPx,
      chordLengthPx:    rec.chordLengthPx,
      sagittaPx:        rec.sagittaPx,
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

  fs.writeFileSync(TRANSVERSE_OUT, JSON.stringify(output, null, 2));

  console.log(`\n  ── Transverse IC export ──`);
  console.log(`     Fingers measured: ${output.measuredCount} / ${output.fingerCount}`);
  console.log(`     Written to      : ${TRANSVERSE_OUT}`);
  for (const r of rows) {
    if (r.status === 'NOT_MEASURED') {
      console.log(`       ⨯ ${r.finger_key.padEnd(14)} not measured yet`);
    } else {
      console.log(`       ✓ ${r.finger_key.padEnd(14)} IC=${r.IC_mm?.toFixed(2)}mm  h=${r.h_mm?.toFixed(2)}mm  h/c=${r.h_c_ratio?.toFixed(3)}  blur=${r.region_blur_score ?? '—'}`);
    }
  }
}

// ── Longitudinal export -- field mapping mirrors export-longitudinal.ts exactly ──
async function exportLongitudinal(candidate: SessionCandidate) {
  const session = await prisma.captureSession.findUniqueOrThrow({
    where:  { id: candidate.id },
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

  const gp = candidate.gp!;
  const longData = (gp.longitudinalData as Record<string, unknown> | null) ?? {};
  const longMeasurements = (longData.longitudinalMeasurements as Record<string, LongitudinalRecord>) ?? {};

  const rows = session.images.map(img => {
    const key = `${img.hand}_${img.finger}`;
    const rec = longMeasurements[key];

    if (!rec) {
      return { finger_key: key, captureImageId: img.id, hand: img.hand, finger: img.finger, status: 'NOT_MEASURED' as const };
    }

    const h_L_ratio_px = rec.chordLengthPx > 0 ? rec.heightPx / rec.chordLengthPx : null;
    const AP_pct_px    = rec.apexPositionRatio * 100;

    return {
      finger_key:      key,
      captureImageId:  img.id,
      hand:            img.hand,
      finger:          img.finger,
      status:          'MEASURED' as const,
      h_L_ratio:       rec.hOverL ?? h_L_ratio_px,
      AP_pct:          rec.apexPositionPercent ?? AP_pct_px,
      h_L_ratio_source: rec.hOverL !== null ? 'mm' : 'px_ratio (mm scaling blocked -- see D4.10 notes)',
      AP_pct_source:    rec.apexPositionPercent !== null ? 'mm' : 'px_ratio (mm scaling blocked -- see D4.10 notes)',
      coverage_distance_mm: null,
      longitudinal_method: 'LONGITUDINAL_FOUNDER_CLICK',
      apex_auto_confidence:   rec.apexProvenance?.computerProposal?.confidence ?? null,
      apex_proposal_accepted: rec.apexProvenance?.acceptedProposal ?? null,
      apex_correction_px:     rec.apexProvenance?.correctionMagnitude ?? null,
      region_blur_score:      rec.regionBlurScore,
      accepted_at:            rec.acceptedAt,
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

  fs.writeFileSync(LONGITUDINAL_OUT, JSON.stringify(output, null, 2));

  console.log(`\n  ── Longitudinal export ──`);
  console.log(`     Fingers measured: ${output.measuredCount} / ${output.fingerCount}`);
  console.log(`     Written to      : ${LONGITUDINAL_OUT}`);
  for (const r of rows) {
    if (r.status === 'NOT_MEASURED') {
      console.log(`       ⨯ ${r.finger_key.padEnd(14)} not measured yet`);
    } else {
      console.log(`       ✓ ${r.finger_key.padEnd(14)} h/L=${r.h_L_ratio?.toFixed(4)}  AP%=${r.AP_pct?.toFixed(1)}  (${r.h_L_ratio_source})  blur=${r.region_blur_score ?? '—'}`);
    }
  }
}

main()
  .catch(err => { console.error(err); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
