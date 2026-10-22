/**
 * prisma/compare-transverse-validation.ts
 *
 * HANDSY Phase 2A — UNBLINDING comparison for a completed transverse
 * re-click run. Run this ONLY after all fingers are saved by
 * prisma/validate-transverse.ts (it refuses on partial runs unless
 * --allow-partial is given).
 *
 * Reads:
 *   • the versioned re-click run file written by validate-transverse.ts
 *   • the ORIGINAL measurements from GeometryPackage.icData.icMeasurements
 *     (read-only — nothing in the database is modified)
 *
 * Writes (versioned, alongside the run file):
 *   validation/transverse/phase-2a/<slug>/<slug>-transverse-comparison-v<N>.csv
 *   validation/transverse/phase-2a/<slug>/<slug>-transverse-summary-v<N>.json
 *
 * ── Variables compared ───────────────────────────────────────────────────────
 *   chordLengthPx, sagittaPx, arcScore (continuous h/c), IC_px, sagittaMm, icMm
 *
 *   IC_px is recomputed for BOTH runs from (chord, sagitta) with the sagitta
 *   formula IC = (c² + 4h²) / 4h — the same recomputation used by
 *   export-participant.ts / export-transverse-ic.ts — so both sides use an
 *   identical definition.
 *
 *   chordWidthMm is EXCLUDED from difference statistics: it is the top-down
 *   Wmax assigned verbatim in both runs (identical by construction, not a
 *   transverse click output). It appears in the CSV flagged as such.
 *
 * ── Statistics (participant-level, per variable) ─────────────────────────────
 *   n                  fingers with both values present
 *   meanSignedDiff     mean(re-click − original)
 *   meanAbsError       mean|d|
 *   maxAbsError        max|d|
 *   withinSubjectSd    Sw = sqrt( Σd² / (2n) )   (duplicate-measurement form)
 *   repeatabilityCoef  RC = 1.96 · √2 · Sw ≈ 2.77 · Sw  (Bland–Altman)
 *
 *   Coefficient of variation is intentionally NOT computed: with exactly two
 *   measurements per finger, per-finger CV = (|d|/√2)/pairMean is a rescaled
 *   absolute difference and adds no information. Decide before adding it.
 *
 * ── ARC classification ───────────────────────────────────────────────────────
 *   The repository defines only the continuous arcScore (sagitta/chord). No
 *   categorical ARC banding exists in code, so ARC-class agreement cannot be
 *   computed. The CSV/summary carry explicit placeholders until a banding
 *   definition (Human Geometry Card) is supplied.
 *
 * ── Landmark-movement diagnostics (per finger, repeated on each CSV row) ─────
 *   left_endpoint_movement_px   Euclidean distance original P1 → re-click P1
 *   right_endpoint_movement_px  Euclidean distance original P2 → re-click P2
 *   apex_movement_px            Euclidean distance original apex → re-click apex
 *   Endpoints are paired by protocol click order (P1 = left lateral edge,
 *   P2 = right lateral edge in both runs). If the swapped pairing would give a
 *   smaller total distance, the row is flagged ENDPOINT_ORDER_SUSPECT in notes
 *   (the protocol-order pairing is still what is reported).
 *
 *   Auto-apex diagnostics: original/reclick auto-apex accepted, confidence,
 *   and a compact provenance string (method, score, accepted, correction px).
 *
 *   Summary additions: mean/max apex movement, mean/max endpoint movement
 *   (endpoint stats pool BOTH endpoints — 2 values per finger).
 *
 * Usage:
 *   npx tsx prisma/compare-transverse-validation.ts <ParticipantName>
 *                                                   [--run-version 1]
 *                                                   [--allow-partial]
 *                                                   [--originals-json <file>]
 *   e.g.:
 *   npx tsx prisma/compare-transverse-validation.ts Lily
 *
 *   --originals-json <file>
 *     Offline mode: source the ORIGINAL measurements from an existing
 *     export-transverse-ic.ts / export-participant.ts JSON instead of the
 *     database. The file's sessionId must match the run file's sessionId.
 *     Useful for reproducible reanalysis without DB access. Note: export
 *     files carry only summary apex provenance (confidence/accepted/
 *     correction), not the full computerProposal record.
 */

import path from 'path';
import fs from 'fs';
import { config } from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

config({ path: path.resolve(process.cwd(), '.env.local') });
config({ path: path.resolve(process.cwd(), '.env') });

const USAGE = `
Usage:
  npx tsx prisma/compare-transverse-validation.ts <ParticipantName> [options]

  e.g.: npx tsx prisma/compare-transverse-validation.ts Lily

Options:
  --run-version <n>        Which re-click run file version to compare (default 1)
  --allow-partial          Compare even if not all fingers are saved (NOT recommended)
  --originals-json <file>  Source originals from an export-transverse-ic/
                           export-participant JSON instead of the database
`;

const PARTICIPANT_NAME = process.argv[2];
if (!PARTICIPANT_NAME || PARTICIPANT_NAME.startsWith('--')) {
  console.error(USAGE);
  process.exit(1);
}

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

const RUN_VERSION = Number(argValue('--run-version') ?? 1);
if (!Number.isInteger(RUN_VERSION) || RUN_VERSION < 1) {
  console.error(`\n⛔  --run-version must be a positive integer.\n`);
  process.exit(1);
}
const ALLOW_PARTIAL = process.argv.includes('--allow-partial');
const ORIGINALS_JSON = argValue('--originals-json') ?? null;

const SLUG = PARTICIPANT_NAME.toLowerCase();
const RUN_DIR = path.join(process.cwd(), 'validation', 'transverse', 'phase-2a', SLUG);
const RUN_FILE = path.join(RUN_DIR, `${SLUG}-transverse-reclick-v${RUN_VERSION}.json`);
const CSV_OUT = path.join(RUN_DIR, `${SLUG}-transverse-comparison-v${RUN_VERSION}.csv`);
const SUMMARY_OUT = path.join(RUN_DIR, `${SLUG}-transverse-summary-v${RUN_VERSION}.json`);

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

type Point = { x: number; y: number };

/** Shape of the apex provenance carried by both original and re-click records. */
type ApexProvenance = {
  computerProposal?: {
    confidence?: 'high' | 'low' | null;
    method?: string | null;
    score?: number | null;
  } | null;
  acceptedProposal?: boolean | null;
  correctionMagnitude?: number | null;
} | null;

type OriginalRecord = {
  captureImageId: string;
  hand: string;
  finger: string;
  chordEndpointsPx: [Point, Point];
  apexPx: Point;
  chordLengthPx: number;
  sagittaPx: number;
  arcScore: number;
  chordWidthMm: number | null;
  sagittaMm: number | null;
  icMm: number | null;
  apexProvenance?: ApexProvenance;
  acceptedAt: string;
};

type ReclickRecord = {
  fingerKey: string;
  hand: string;
  finger: string;
  captureImageId: string;
  chordEndpointsPx: [Point, Point];
  apexPx: Point;
  chordLengthPx: number;
  sagittaPx: number;
  arcScore: number;
  icPx: number | null;
  chordWidthMm: number | null;
  sagittaMm: number | null;
  icMm: number | null;
  apexProvenance?: ApexProvenance;
  measuredAt: string;
  validationRunId: string;
  protocolVersion: string;
  pipelineVersion: string;
};

type RunFile = {
  validationRunId: string;
  runType: string;
  participant: string;
  sessionId: string;
  geometryPackageId: string;
  protocolVersion: string;
  pipelineVersion: string;
  runVersion: number;
  expectedFingerKeys: string[];
  completedFingerKeys: string[];
  measurements: Record<string, ReclickRecord>;
};

/** Same recomputation as export-participant.ts / export-transverse-ic.ts. */
function circumscribedRadiusPx(chordPx: number, sagittaPx: number): number | null {
  if (sagittaPx <= 0.1) return null;
  return (chordPx * chordPx + 4 * sagittaPx * sagittaPx) / (4 * sagittaPx);
}

function dist(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** True/false/null (null = auto-detection produced no candidate / unknown). */
function apexAccepted(p: ApexProvenance | undefined): boolean | null {
  if (!p) return null;
  return p.acceptedProposal ?? null;
}

function apexConfidence(p: ApexProvenance | undefined): string | null {
  return p?.computerProposal?.confidence ?? null;
}

/** Compact human-readable provenance string for the CSV. */
function provSummary(p: ApexProvenance | undefined): string {
  if (!p || !p.computerProposal) return 'no-auto-candidate (manual apex)';
  const cp = p.computerProposal;
  const parts = [
    `auto=${cp.method ?? 'UNKNOWN_METHOD'}`,
    `conf=${cp.confidence ?? '?'}`,
    cp.score !== null && cp.score !== undefined ? `score=${cp.score}` : null,
    `accepted=${p.acceptedProposal ?? '?'}`,
    p.correctionMagnitude !== null && p.correctionMagnitude !== undefined
      ? `correction=${p.correctionMagnitude}px` : null,
  ].filter(Boolean);
  return parts.join(' ');
}

// ─────────────────────────────────────────────────────────────────────────────
// Originals loading — DB (default) or --originals-json export file
// ─────────────────────────────────────────────────────────────────────────────

type OriginalsSource = {
  source: string;
  geometryPackageId: string;
  geometryPackageVersion: number;
  originalPipelineVersion: string;
  icMeasurements: Record<string, OriginalRecord>;
};

/** Row shape of export-transverse-ic.ts / export-participant.ts transverse output. */
type ExportFingerRow = {
  finger_key: string;
  captureImageId: string;
  hand: string;
  finger: string;
  status: 'MEASURED' | 'NOT_MEASURED';
  h_c_ratio?: number;
  chord_width_mm?: number | null;
  h_mm?: number | null;
  IC_mm?: number | null;
  apex_auto_confidence?: 'high' | 'low' | null;
  apex_proposal_accepted?: boolean | null;
  apex_correction_px?: number | null;
  accepted_at?: string;
  chordEndpointsPx?: [Point, Point];
  apexPx?: Point;
  chordLengthPx?: number;
  sagittaPx?: number;
};

function loadOriginalsFromExportJson(file: string, expectedSessionId: string): OriginalsSource {
  const abs = path.resolve(process.cwd(), file);
  if (!fs.existsSync(abs)) {
    console.error(`⛔  --originals-json file not found: ${abs}\n`);
    process.exit(1);
  }
  const exp = JSON.parse(fs.readFileSync(abs, 'utf8')) as {
    sessionId: string;
    geometryPackageId: string;
    geometryPackageVersion: number;
    pipelineVersion: string;
    fingers: ExportFingerRow[];
  };
  if (exp.sessionId !== expectedSessionId) {
    console.error(
      `⛔  --originals-json session mismatch: export is for session ${exp.sessionId},` +
      `\n    but the re-click run file is for session ${expectedSessionId}.\n`,
    );
    process.exit(1);
  }
  const icMeasurements: Record<string, OriginalRecord> = {};
  for (const f of exp.fingers) {
    if (f.status !== 'MEASURED') continue;
    if (!f.chordEndpointsPx || !f.apexPx || typeof f.chordLengthPx !== 'number' || typeof f.sagittaPx !== 'number') {
      console.error(`⛔  --originals-json row ${f.finger_key} is missing raw click fields (chordEndpointsPx/apexPx/chordLengthPx/sagittaPx).\n`);
      process.exit(1);
    }
    icMeasurements[f.finger_key] = {
      captureImageId: f.captureImageId,
      hand: f.hand,
      finger: f.finger,
      chordEndpointsPx: f.chordEndpointsPx,
      apexPx: f.apexPx,
      chordLengthPx: f.chordLengthPx,
      sagittaPx: f.sagittaPx,
      arcScore: f.h_c_ratio ?? (f.chordLengthPx > 0 ? f.sagittaPx / f.chordLengthPx : 0),
      chordWidthMm: f.chord_width_mm ?? null,
      sagittaMm: f.h_mm ?? null,
      icMm: f.IC_mm ?? null,
      // Export files carry summary provenance only (no method/score).
      apexProvenance: (f.apex_auto_confidence ?? null) === null && (f.apex_proposal_accepted ?? null) === null
        ? null
        : {
            computerProposal: f.apex_auto_confidence != null ? { confidence: f.apex_auto_confidence, method: null, score: null } : null,
            acceptedProposal: f.apex_proposal_accepted ?? null,
            correctionMagnitude: f.apex_correction_px ?? null,
          },
      acceptedAt: f.accepted_at ?? '',
    };
  }
  return {
    source: `export-json:${path.relative(process.cwd(), abs)}`,
    geometryPackageId: exp.geometryPackageId,
    geometryPackageVersion: exp.geometryPackageVersion,
    originalPipelineVersion: exp.pipelineVersion,
    icMeasurements,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Comparison
// ─────────────────────────────────────────────────────────────────────────────

type VariableName = 'chordLengthPx' | 'sagittaPx' | 'arcScore' | 'IC_px' | 'sagittaMm' | 'icMm';

const VARIABLES: { name: VariableName; units: string; pctAppropriate: boolean }[] = [
  { name: 'chordLengthPx', units: 'px', pctAppropriate: true },
  { name: 'sagittaPx', units: 'px', pctAppropriate: true },
  { name: 'arcScore', units: 'ratio (h/c)', pctAppropriate: true },
  { name: 'IC_px', units: 'px', pctAppropriate: true },
  { name: 'sagittaMm', units: 'mm', pctAppropriate: true },
  { name: 'icMm', units: 'mm', pctAppropriate: true },
];

function extractVars(rec: { chordLengthPx: number; sagittaPx: number; arcScore: number; sagittaMm: number | null; icMm: number | null }): Record<VariableName, number | null> {
  return {
    chordLengthPx: rec.chordLengthPx,
    sagittaPx: rec.sagittaPx,
    arcScore: rec.arcScore,
    IC_px: circumscribedRadiusPx(rec.chordLengthPx, rec.sagittaPx),
    sagittaMm: rec.sagittaMm,
    icMm: rec.icMm,
  };
}

function round(v: number | null, dp: number): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

function csvEscape(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function main() {
  console.log(`\n══ HANDSY Phase 2A — transverse validation comparison ══`);
  console.log(`   Participant: ${PARTICIPANT_NAME}\n`);

  // ── Load re-click run file ─────────────────────────────────────────────────
  if (!fs.existsSync(RUN_FILE)) {
    console.error(`⛔  Run file not found: ${RUN_FILE}`);
    console.error(`    Run the blinded pass first: npx tsx prisma/validate-transverse.ts ${PARTICIPANT_NAME}\n`);
    process.exit(1);
  }
  const run = JSON.parse(fs.readFileSync(RUN_FILE, 'utf8')) as RunFile;

  const missing = run.expectedFingerKeys.filter(k => !run.completedFingerKeys.includes(k));
  if (missing.length > 0 && !ALLOW_PARTIAL) {
    console.error(`⛔  Re-click run is incomplete — missing: ${missing.join(', ')}`);
    console.error(`    Finish it with: npx tsx prisma/validate-transverse.ts ${PARTICIPANT_NAME}`);
    console.error(`    (or pass --allow-partial to compare anyway — not recommended)\n`);
    process.exit(1);
  }
  if (missing.length > 0) {
    console.log(`  ⚠ --allow-partial: comparing ${run.completedFingerKeys.length}/${run.expectedFingerKeys.length} fingers.\n`);
  }

  // ── Load ORIGINAL measurements (read-only) ─────────────────────────────────
  let originals: OriginalsSource;
  if (ORIGINALS_JSON) {
    originals = loadOriginalsFromExportJson(ORIGINALS_JSON, run.sessionId);
    if (originals.geometryPackageId !== run.geometryPackageId) {
      console.error(
        `⛔  --originals-json GeometryPackage mismatch: export has ${originals.geometryPackageId},` +
        `\n    run file has ${run.geometryPackageId}.\n`,
      );
      process.exit(1);
    }
  } else {
    const gp = await prisma.geometryPackage.findUnique({
      where: { id: run.geometryPackageId },
      select: { id: true, version: true, pipelineVersion: true, icData: true },
    });
    if (!gp) {
      console.error(`⛔  GeometryPackage ${run.geometryPackageId} (from run file) not found in DB.\n`);
      process.exit(1);
    }
    originals = {
      source: 'database:GeometryPackage.icData',
      geometryPackageId: gp.id,
      geometryPackageVersion: gp.version,
      originalPipelineVersion: gp.pipelineVersion,
      icMeasurements:
        (((gp.icData as Record<string, unknown> | null) ?? {}).icMeasurements as Record<string, OriginalRecord>) ?? {},
    };
  }
  const icMeasurements = originals.icMeasurements;

  console.log(`  Run file        : ${path.relative(process.cwd(), RUN_FILE)}`);
  console.log(`  validationRunId : ${run.validationRunId}`);
  console.log(`  Session         : ${run.sessionId}`);
  console.log(`  Originals source: ${originals.source}`);
  console.log(`  GeometryPackage : ${originals.geometryPackageId} v${originals.geometryPackageVersion} (${originals.originalPipelineVersion})`);
  console.log(`  Fingers compared: ${run.completedFingerKeys.length}\n`);

  // ── Per-finger comparison rows ─────────────────────────────────────────────
  type CsvRow = Record<string, unknown>;
  const csvRows: CsvRow[] = [];
  type FingerSummary = {
    fingerKey: string;
    hand: string;
    finger: string;
    captureImageId: string;
    imageIdMatch: boolean;
    originalArcScore: number | null;
    reclickArcScore: number | null;
    originalArcClass: null;      // banding undefined in repo — placeholder
    reclickArcClass: null;
    arcAgreement: null;
    protocolCompliance: 'PENDING_REVIEW';
    notes: string;
    // Landmark-movement diagnostics
    leftEndpointMovementPx: number | null;
    rightEndpointMovementPx: number | null;
    apexMovementPx: number | null;
    originalAutoApexAccepted: boolean | null;
    reclickAutoApexAccepted: boolean | null;
    originalAutoApexConfidence: string | null;
    reclickAutoApexConfidence: string | null;
  };
  const fingerSummaries: FingerSummary[] = [];
  const diffs: Record<VariableName, number[]> = {
    chordLengthPx: [], sagittaPx: [], arcScore: [], IC_px: [], sagittaMm: [], icMm: [],
  };
  const apexMovements: { fingerKey: string; d: number }[] = [];
  const endpointMovements: { fingerKey: string; endpoint: 'P1_left' | 'P2_right'; d: number }[] = [];

  for (const key of run.expectedFingerKeys) {
    const re = run.measurements[key];
    if (!re) continue; // partial mode
    const orig = icMeasurements[key];
    if (!orig) {
      console.log(`  ⚠ ${key}: no ORIGINAL measurement found in GeometryPackage — skipped from stats.`);
      fingerSummaries.push({
        fingerKey: key, hand: re.hand, finger: re.finger, captureImageId: re.captureImageId,
        imageIdMatch: false, originalArcScore: null, reclickArcScore: round(re.arcScore, 4),
        originalArcClass: null, reclickArcClass: null, arcAgreement: null,
        protocolCompliance: 'PENDING_REVIEW', notes: 'ORIGINAL_MISSING',
        leftEndpointMovementPx: null, rightEndpointMovementPx: null, apexMovementPx: null,
        originalAutoApexAccepted: null, reclickAutoApexAccepted: apexAccepted(re.apexProvenance),
        originalAutoApexConfidence: null, reclickAutoApexConfidence: apexConfidence(re.apexProvenance),
      });
      continue;
    }

    const imageIdMatch = orig.captureImageId === re.captureImageId;
    if (!imageIdMatch) {
      console.log(`  ⚠ ${key}: captureImageId mismatch (original ${orig.captureImageId}, re-click ${re.captureImageId}) — flagged in output.`);
    }

    const o = extractVars(orig);
    const r = extractVars(re);

    // ── Landmark movement (protocol-order pairing: P1=left, P2=right) ───────
    const leftMove = dist(orig.chordEndpointsPx[0], re.chordEndpointsPx[0]);
    const rightMove = dist(orig.chordEndpointsPx[1], re.chordEndpointsPx[1]);
    const apexMove = dist(orig.apexPx, re.apexPx);
    const swappedTotal = dist(orig.chordEndpointsPx[0], re.chordEndpointsPx[1])
                       + dist(orig.chordEndpointsPx[1], re.chordEndpointsPx[0]);
    const endpointOrderSuspect = swappedTotal < leftMove + rightMove;
    const movementNote = endpointOrderSuspect
      ? 'ENDPOINT_ORDER_SUSPECT: swapped P1/P2 pairing gives smaller total distance'
      : '';
    apexMovements.push({ fingerKey: key, d: apexMove });
    endpointMovements.push({ fingerKey: key, endpoint: 'P1_left', d: leftMove });
    endpointMovements.push({ fingerKey: key, endpoint: 'P2_right', d: rightMove });

    // ── Auto-apex diagnostics ────────────────────────────────────────────────
    const apexDiag = {
      left_endpoint_movement_px: round(leftMove, 2),
      right_endpoint_movement_px: round(rightMove, 2),
      apex_movement_px: round(apexMove, 2),
      original_auto_apex_accepted: apexAccepted(orig.apexProvenance),
      reclick_auto_apex_accepted: apexAccepted(re.apexProvenance),
      original_auto_apex_confidence: apexConfidence(orig.apexProvenance),
      reclick_auto_apex_confidence: apexConfidence(re.apexProvenance),
      original_apex_provenance: provSummary(orig.apexProvenance),
      reclick_apex_provenance: provSummary(re.apexProvenance),
    };

    for (const v of VARIABLES) {
      const ov = o[v.name], rv = r[v.name];
      const both = ov !== null && rv !== null;
      const signed = both ? rv! - ov! : null;
      if (signed !== null) diffs[v.name].push(signed);
      csvRows.push({
        participant: run.participant,
        hand: re.hand,
        finger: re.finger,
        finger_key: key,
        captureImageId: re.captureImageId,
        image_id_match: imageIdMatch,
        variable: v.name,
        units: v.units,
        original: round(ov, 4),
        reclick: round(rv, 4),
        signed_diff_reclick_minus_original: round(signed, 4),
        abs_diff: signed !== null ? round(Math.abs(signed), 4) : null,
        pct_diff: v.pctAppropriate && both && ov !== 0 ? round((signed! / ov!) * 100, 2) : null,
        original_ARC_class: 'NA_BANDING_UNDEFINED',
        reclick_ARC_class: 'NA_BANDING_UNDEFINED',
        ARC_agreement: 'NA_BANDING_UNDEFINED',
        protocol_compliance: 'PENDING_REVIEW',
        notes: movementNote,
        ...apexDiag,
      });
    }

    // chordWidthMm — identical-by-construction, shown but excluded from stats
    csvRows.push({
      participant: run.participant, hand: re.hand, finger: re.finger, finger_key: key,
      captureImageId: re.captureImageId, image_id_match: imageIdMatch,
      variable: 'chordWidthMm', units: 'mm',
      original: round(orig.chordWidthMm, 4), reclick: round(re.chordWidthMm, 4),
      signed_diff_reclick_minus_original: null, abs_diff: null, pct_diff: null,
      original_ARC_class: 'NA_BANDING_UNDEFINED', reclick_ARC_class: 'NA_BANDING_UNDEFINED',
      ARC_agreement: 'NA_BANDING_UNDEFINED', protocol_compliance: 'PENDING_REVIEW',
      notes: 'EXCLUDED_FROM_STATS: top-down Wmax input, identical by construction',
      ...apexDiag,
    });

    fingerSummaries.push({
      fingerKey: key, hand: re.hand, finger: re.finger, captureImageId: re.captureImageId,
      imageIdMatch,
      originalArcScore: round(orig.arcScore, 4),
      reclickArcScore: round(re.arcScore, 4),
      originalArcClass: null, reclickArcClass: null, arcAgreement: null,
      protocolCompliance: 'PENDING_REVIEW', notes: movementNote,
      leftEndpointMovementPx: round(leftMove, 2),
      rightEndpointMovementPx: round(rightMove, 2),
      apexMovementPx: round(apexMove, 2),
      originalAutoApexAccepted: apexAccepted(orig.apexProvenance),
      reclickAutoApexAccepted: apexAccepted(re.apexProvenance),
      originalAutoApexConfidence: apexConfidence(orig.apexProvenance),
      reclickAutoApexConfidence: apexConfidence(re.apexProvenance),
    });
  }

  if (csvRows.length === 0) {
    console.error(`⛔  Nothing to compare — no overlapping measurements found.\n`);
    process.exit(1);
  }

  // ── Participant-level summaries ────────────────────────────────────────────
  // Landmark-movement summaries. Endpoint stats pool BOTH endpoints (2 per finger).
  const meanOf = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  const maxApex = apexMovements.length ? apexMovements.reduce((a, b) => (b.d > a.d ? b : a)) : null;
  const maxEndpoint = endpointMovements.length ? endpointMovements.reduce((a, b) => (b.d > a.d ? b : a)) : null;
  const landmarkMovementSummary = {
    definition: 'Euclidean distance (px, natural image coordinates) between original and re-click landmark positions. Endpoints paired by protocol click order (P1=left, P2=right). Endpoint mean/max pool both endpoints (2 values per finger).',
    n_fingers: apexMovements.length,
    meanApexMovementPx: round(meanOf(apexMovements.map(m => m.d)), 2),
    maxApexMovementPx: maxApex ? round(maxApex.d, 2) : null,
    maxApexMovementFinger: maxApex ? maxApex.fingerKey : null,
    meanEndpointMovementPx: round(meanOf(endpointMovements.map(m => m.d)), 2),
    maxEndpointMovementPx: maxEndpoint ? round(maxEndpoint.d, 2) : null,
    maxEndpointMovementFinger: maxEndpoint ? `${maxEndpoint.fingerKey} (${maxEndpoint.endpoint})` : null,
  };

  const variableSummaries = VARIABLES.map(v => {
    const d = diffs[v.name];
    const n = d.length;
    if (n === 0) {
      return { variable: v.name, units: v.units, n: 0, meanSignedDiff: null, meanAbsError: null, maxAbsError: null, withinSubjectSd: null, repeatabilityCoefficient: null };
    }
    const meanSigned = d.reduce((a, b) => a + b, 0) / n;
    const mae = d.reduce((a, b) => a + Math.abs(b), 0) / n;
    const maxAbs = Math.max(...d.map(Math.abs));
    const sw = Math.sqrt(d.reduce((a, b) => a + b * b, 0) / (2 * n));
    return {
      variable: v.name,
      units: v.units,
      n,
      meanSignedDiff: round(meanSigned, 4),
      meanAbsError: round(mae, 4),
      maxAbsError: round(maxAbs, 4),
      withinSubjectSd: round(sw, 4),
      repeatabilityCoefficient: round(2.77 * sw, 4),
    };
  });

  const summary = {
    generatedAt: new Date().toISOString(),
    participant: run.participant,
    runType: run.runType,
    validationRunId: run.validationRunId,
    runVersion: run.runVersion,
    sessionId: run.sessionId,
    originalsSource: originals.source,
    geometryPackageId: originals.geometryPackageId,
    geometryPackageVersion: originals.geometryPackageVersion,
    originalPipelineVersion: originals.originalPipelineVersion,
    reclickProtocolVersion: run.protocolVersion,
    reclickPipelineVersion: run.pipelineVersion,
    fingersExpected: run.expectedFingerKeys.length,
    fingersCompared: fingerSummaries.filter(f => f.notes !== 'ORIGINAL_MISSING').length,
    statisticalNotes: {
      withinSubjectSd: 'Sw = sqrt( sum(d^2) / (2n) ) across fingers, duplicate-measurement form (Bland & Altman 1996).',
      repeatabilityCoefficient: 'RC = 1.96 * sqrt(2) * Sw ≈ 2.77 * Sw; the expected max |difference| between two measurements for 95% of pairs.',
      coefficientOfVariation: 'NOT computed. With two measurements per finger, per-finger CV = (|d|/sqrt(2))/pairMean is a rescaled absolute difference and adds no information. Decide explicitly before adding it.',
      icPxDefinition: 'IC_px recomputed on both sides as (c^2 + 4h^2)/(4h) from persisted chord/sagitta — same convention as export-participant.ts.',
      chordWidthMm: 'Excluded from statistics: top-down Wmax assigned in both runs, identical by construction.',
      mmSpaceCaveat: 'mm values use scale = Wmax/chordPx, so mm-space differences conflate click variation with scale variation. Interpret px-space and mm-space separately.',
      arcClassification: 'No categorical ARC banding exists in the repository (only continuous arcScore = sagitta/chord). arcAgreementRate is null until a banding definition is supplied.',
    },
    arcAgreementRate: null as number | null,
    landmarkMovementSummary,
    variableSummaries,
    fingers: fingerSummaries,
  };

  // ── Write outputs ──────────────────────────────────────────────────────────
  const headers = Object.keys(csvRows[0]);
  const csv = [headers.join(','), ...csvRows.map(r => headers.map(h => csvEscape(r[h])).join(','))].join('\n') + '\n';
  fs.writeFileSync(CSV_OUT, csv);
  fs.writeFileSync(SUMMARY_OUT, JSON.stringify(summary, null, 2));

  console.log(`  ── Per-variable repeatability (n = fingers) ──`);
  for (const s of variableSummaries) {
    if (s.n === 0) { console.log(`     ${s.variable.padEnd(14)} n=0 — skipped`); continue; }
    console.log(
      `     ${s.variable.padEnd(14)} n=${s.n}  meanΔ=${s.meanSignedDiff}  MAE=${s.meanAbsError}  max|Δ|=${s.maxAbsError}  Sw=${s.withinSubjectSd}  RC=${s.repeatabilityCoefficient} ${s.units}`,
    );
  }
  console.log(`\n  ── Landmark movement (original → re-click, px) ──`);
  console.log(`     apex     : mean=${landmarkMovementSummary.meanApexMovementPx}  max=${landmarkMovementSummary.maxApexMovementPx} (${landmarkMovementSummary.maxApexMovementFinger})`);
  console.log(`     endpoints: mean=${landmarkMovementSummary.meanEndpointMovementPx}  max=${landmarkMovementSummary.maxEndpointMovementPx} (${landmarkMovementSummary.maxEndpointMovementFinger})`);

  console.log(`\n  ✓ CSV     : ${path.relative(process.cwd(), CSV_OUT)}`);
  console.log(`  ✓ Summary : ${path.relative(process.cwd(), SUMMARY_OUT)}\n`);
}

main()
  .catch(err => { console.error('\n⛔ ', err); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
