/**
 * prisma/compare-longitudinal-validation.ts
 *
 * HANDSY Phase 2B — UNBLINDING comparison for a completed longitudinal
 * re-click run. Run this ONLY after all fingers are saved by
 * prisma/validate-longitudinal.ts (it refuses on partial runs unless
 * --allow-partial is given).
 *
 * The longitudinal counterpart of prisma/compare-transverse-validation.ts.
 * Same architecture — run-file loader, read-only originals sourcing (DB or
 * export JSON), per-variable Bland–Altman repeatability, per-landmark movement
 * diagnostics, CSV + summary JSON outputs — adapted to the longitudinal
 * geometry model.
 *
 * Reads:
 *   • the versioned re-click run file written by validate-longitudinal.ts
 *   • the ORIGINAL measurements from
 *     GeometryPackage.longitudinalData.longitudinalMeasurements
 *     (read-only — nothing in the database is modified)
 *
 * Writes (versioned, alongside the run file):
 *   validation/longitudinal/phase-2b/<slug>/<slug>-longitudinal-comparison-v<N>.csv
 *   validation/longitudinal/phase-2b/<slug>/<slug>-longitudinal-summary-v<N>.json
 *
 * ── Variables compared ───────────────────────────────────────────────────────
 *   chordLengthPx (L), heightPx (h), hOverL_px (h/L), apexPositionPercent_px (AP%)
 *
 *   ALL of these are recomputed for BOTH runs from the raw cuticlePx / freeEdgePx
 *   / apexPx landmarks via deriveLongitudinal() — a line-for-line port of the
 *   production LongitudinalCanvas.buildResult (also used by
 *   validate-longitudinal.ts and /api/measure/longitudinal/accept). NO stored
 *   derived geometry (chordLengthPx / heightPx / apexPositionRatio / hOverLPx /
 *   apexPositionPercentPx) is read on either side — the raw landmarks are the
 *   sole canonical input. This is a deliberate strengthening over Phase 2A
 *   (which trusted stored chord/sagitta and recomputed only IC): the comparison
 *   is now independent of any historical derived-value discrepancies while
 *   remaining faithful to the production geometry model.
 *
 *   mm-space variables (lengthMm / heightMm / hOverL / apexPositionPercent) are
 *   EXCLUDED: the D4.10 longitudinal pipeline blocks mm scaling (they are
 *   always null — see LongitudinalCanvas.buildResult). h/L and AP% are valid
 *   dimensionless ratios in px-space and are compared there.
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
 * ── Profile classification ────────────────────────────────────────────────────
 *   The repository defines only continuous h/L and AP% — no categorical
 *   longitudinal-profile banding exists in code, so profile-class agreement
 *   cannot be computed. The CSV/summary carry explicit placeholders until a
 *   banding definition (Human Geometry Card) is supplied.
 *
 * ── Landmark-movement diagnostics (per finger, repeated on each CSV row) ─────
 *   cuticle_movement_px    Euclidean distance original C → re-click C
 *   freeEdge_movement_px   Euclidean distance original F → re-click F
 *   apex_movement_px       Euclidean distance original A → re-click A
 *
 *   Unlike the transverse P1/P2 lateral edges (symmetric, hence the
 *   ENDPOINT_ORDER_SUSPECT swap check), the longitudinal cuticle and free edge
 *   are distinct anatomical landmarks and cannot be swapped — so there is no
 *   order-swap check, and the three landmarks are reported SEPARATELY (not
 *   pooled) so each gets its own repeatability signal.
 *
 *   Provenance: D4.10 longitudinal measurement is purely founder-placed
 *   (method LONGITUDINAL_FOUNDER_CLICK; computerProposal always null), so the
 *   auto-apex accepted/confidence columns are null by construction. attemptCount
 *   is surfaced as the available correction signal.
 *
 *   Summary additions: mean/max movement per landmark (cuticle, free edge, apex).
 *
 * Usage:
 *   npx tsx prisma/compare-longitudinal-validation.ts <ParticipantName>
 *                                                     [--run-version 1]
 *                                                     [--allow-partial]
 *                                                     [--originals-json <file>]
 *   e.g.:
 *   npx tsx prisma/compare-longitudinal-validation.ts Lily
 *
 *   --originals-json <file>
 *     Offline mode: source the ORIGINAL measurements from an existing
 *     export-longitudinal.ts JSON instead of the database. The file's sessionId
 *     must match the run file's sessionId. Useful for reproducible reanalysis
 *     without DB access. Note: export files carry only summary apex provenance
 *     (confidence/accepted/correction), not the full computerProposal record.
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
  npx tsx prisma/compare-longitudinal-validation.ts <ParticipantName> [options]

  e.g.: npx tsx prisma/compare-longitudinal-validation.ts Lily

Options:
  --run-version <n>        Which re-click run file version to compare (default 1)
  --allow-partial          Compare even if not all fingers are saved (NOT recommended)
  --originals-json <file>  Source originals from an export-longitudinal JSON
                           instead of the database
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
const RUN_DIR = path.join(process.cwd(), 'validation', 'longitudinal', 'phase-2b', SLUG);
const RUN_FILE = path.join(RUN_DIR, `${SLUG}-longitudinal-reclick-v${RUN_VERSION}.json`);
const CSV_OUT = path.join(RUN_DIR, `${SLUG}-longitudinal-comparison-v${RUN_VERSION}.csv`);
const SUMMARY_OUT = path.join(RUN_DIR, `${SLUG}-longitudinal-summary-v${RUN_VERSION}.json`);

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
  attemptCount?: number | null;
} | null;

// NOTE: cuticlePx / freeEdgePx / apexPx are the ONLY canonical inputs the
// comparison reads. The stored derived fields below (chordLengthPx, heightPx,
// apexPositionRatio, hOverLPx, apexPositionPercentPx) are retained as optional
// documentation of the on-disk record shape but are never read — all geometry
// is recomputed from the raw landmarks via deriveLongitudinal().
type OriginalRecord = {
  captureImageId: string;
  hand: string;
  finger: string;
  cuticlePx: Point;
  freeEdgePx: Point;
  apexPx: Point;
  chordLengthPx?: number;        // stored, NOT read
  heightPx?: number;             // stored, NOT read
  apexPositionRatio?: number;    // stored, NOT read
  regionBlurScore?: number | null;
  apexProvenance?: ApexProvenance;
  acceptedAt: string;
};

type ReclickRecord = {
  fingerKey: string;
  hand: string;
  finger: string;
  captureImageId: string;
  cuticlePx: Point;
  freeEdgePx: Point;
  apexPx: Point;
  chordLengthPx?: number;        // stored, NOT read
  heightPx?: number;             // stored, NOT read
  apexPositionRatio?: number;    // stored, NOT read
  hOverLPx?: number | null;      // stored, NOT read
  apexPositionPercentPx?: number; // stored, NOT read
  regionBlurScore?: number | null;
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

// ─────────────────────────────────────────────────────────────────────────────
// Production-parity geometry — recomputed from RAW landmarks only
//
// Exact port of components/measure/LongitudinalCanvas.buildResult (which is
// also what validate-longitudinal.ts deriveLongitudinal() and the production
// /api/measure/longitudinal/accept path use). The comparison trusts ONLY the
// raw cuticlePx / freeEdgePx / apexPx landmarks: chordLengthPx, heightPx,
// apexPositionRatio, h/L and AP% are ALL recomputed here, on both the original
// and re-click sides, so no historically-stored derived geometry can leak into
// the comparison. This is the deliberate Phase 2B strengthening over Phase 2A
// (which trusted stored chord/sagitta and recomputed only IC).
// ─────────────────────────────────────────────────────────────────────────────

/** Perpendicular distance from point P to the line through A and B. */
function pointToLineDist(P: Point, A: Point, B: Point): number {
  const dx = B.x - A.x, dy = B.y - A.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-8) return Math.hypot(P.x - A.x, P.y - A.y);
  return Math.abs(dy * P.x - dx * P.y + B.x * A.y - B.y * A.x) / len;
}

type DerivedGeometry = {
  chordLengthPx: number;
  heightPx: number;
  apexPositionRatio: number;
  hOverL_px: number | null;
  apexPositionPercent_px: number;
};

/**
 * Recompute the full longitudinal geometry from the three raw landmarks.
 * Line-for-line parity with LongitudinalCanvas.buildResult / the re-click
 * script's deriveLongitudinal():
 *   chordLengthPx     = |cuticle → freeEdge|
 *   heightPx          = perpendicular distance apex → chord CF
 *   apexPositionRatio = clamp( scalar projection of apex onto C→F, 0, 1 )
 * then the px-space canonical descriptors:
 *   h/L  = heightPx / chordLengthPx   (null when chord degenerate)
 *   AP%  = apexPositionRatio * 100
 */
function deriveLongitudinal(cuticle: Point, freeEdge: Point, apex: Point): DerivedGeometry {
  const chordLengthPx = Math.hypot(freeEdge.x - cuticle.x, freeEdge.y - cuticle.y);
  const heightPx = pointToLineDist(apex, cuticle, freeEdge);
  const dx = freeEdge.x - cuticle.x, dy = freeEdge.y - cuticle.y;
  const lenSq = dx * dx + dy * dy;
  const rawRatio = lenSq > 1e-8
    ? ((apex.x - cuticle.x) * dx + (apex.y - cuticle.y) * dy) / lenSq
    : 0.5;
  const apexPositionRatio = Math.max(0, Math.min(1, rawRatio));
  const hOverL_px = chordLengthPx > 0 ? heightPx / chordLengthPx : null;
  const apexPositionPercent_px = apexPositionRatio * 100;
  return { chordLengthPx, heightPx, apexPositionRatio, hOverL_px, apexPositionPercent_px };
}

function dist(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** True/false/null (null = no auto-detection candidate / unknown). Always null
 *  for D4.10 longitudinal — kept for structural parity with the transverse
 *  comparison. */
function apexAccepted(p: ApexProvenance | undefined): boolean | null {
  if (!p) return null;
  return p.acceptedProposal ?? null;
}

function apexConfidence(p: ApexProvenance | undefined): string | null {
  return p?.computerProposal?.confidence ?? null;
}

/** attemptCount is the correction signal for purely-manual longitudinal apex. */
function apexAttemptCount(p: ApexProvenance | undefined): number | null {
  return p?.attemptCount ?? null;
}

/** Compact human-readable provenance string for the CSV. */
function provSummary(p: ApexProvenance | undefined): string {
  if (!p || !p.computerProposal) {
    const attempts = p?.attemptCount;
    return attempts != null
      ? `no-auto-candidate (manual apex, attempts=${attempts})`
      : 'no-auto-candidate (manual apex)';
  }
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
  longitudinalMeasurements: Record<string, OriginalRecord>;
};

/** Row shape of export-longitudinal.ts output. */
type ExportFingerRow = {
  finger_key: string;
  captureImageId: string;
  hand: string;
  finger: string;
  status: 'MEASURED' | 'NOT_MEASURED';
  h_L_ratio?: number | null;
  AP_pct?: number | null;
  region_blur_score?: number | null;
  apex_auto_confidence?: 'high' | 'low' | null;
  apex_proposal_accepted?: boolean | null;
  apex_correction_px?: number | null;
  accepted_at?: string;
  cuticlePx?: Point;
  freeEdgePx?: Point;
  apexPx?: Point;
  chordLengthPx?: number;
  heightPx?: number;
  apexPositionRatio?: number;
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
  const isPt = (p: unknown): p is Point =>
    !!p && typeof (p as Point).x === 'number' && typeof (p as Point).y === 'number';
  const longitudinalMeasurements: Record<string, OriginalRecord> = {};
  for (const f of exp.fingers) {
    if (f.status !== 'MEASURED') continue;
    // Raw landmarks are the ONLY hard requirement — the comparison recomputes
    // all geometry from them. Stored derived fields are neither required nor read.
    if (!isPt(f.cuticlePx) || !isPt(f.freeEdgePx) || !isPt(f.apexPx)) {
      console.error(`⛔  --originals-json row ${f.finger_key} is missing raw landmark fields (cuticlePx/freeEdgePx/apexPx).\n`);
      process.exit(1);
    }
    longitudinalMeasurements[f.finger_key] = {
      captureImageId: f.captureImageId,
      hand: f.hand,
      finger: f.finger,
      cuticlePx: f.cuticlePx,
      freeEdgePx: f.freeEdgePx,
      apexPx: f.apexPx,
      regionBlurScore: f.region_blur_score ?? null,
      // Export files carry summary provenance only (no method/score). For D4.10
      // longitudinal this is always the manual case (no computerProposal).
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
    longitudinalMeasurements,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Comparison
// ─────────────────────────────────────────────────────────────────────────────

type VariableName = 'chordLengthPx' | 'heightPx' | 'hOverL_px' | 'apexPositionPercent_px';

const VARIABLES: { name: VariableName; units: string; pctAppropriate: boolean }[] = [
  { name: 'chordLengthPx', units: 'px', pctAppropriate: true },
  { name: 'heightPx', units: 'px', pctAppropriate: true },
  { name: 'hOverL_px', units: 'ratio (h/L)', pctAppropriate: true },
  { name: 'apexPositionPercent_px', units: '% (AP%)', pctAppropriate: true },
];

/**
 * Extract the compared variables from a record's RAW landmarks only.
 * Every value is recomputed via deriveLongitudinal(); no stored derived
 * geometry (chordLengthPx, heightPx, apexPositionRatio, hOverLPx,
 * apexPositionPercentPx) is read from the record.
 */
function extractVars(rec: { cuticlePx: Point; freeEdgePx: Point; apexPx: Point }): Record<VariableName, number | null> {
  const g = deriveLongitudinal(rec.cuticlePx, rec.freeEdgePx, rec.apexPx);
  return {
    chordLengthPx: g.chordLengthPx,
    heightPx: g.heightPx,
    hOverL_px: g.hOverL_px,
    apexPositionPercent_px: g.apexPositionPercent_px,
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
  console.log(`\n══ HANDSY Phase 2B — longitudinal validation comparison ══`);
  console.log(`   Participant: ${PARTICIPANT_NAME}\n`);

  // ── Load re-click run file ─────────────────────────────────────────────────
  if (!fs.existsSync(RUN_FILE)) {
    console.error(`⛔  Run file not found: ${RUN_FILE}`);
    console.error(`    Run the blinded pass first: npx tsx prisma/validate-longitudinal.ts ${PARTICIPANT_NAME}\n`);
    process.exit(1);
  }
  const run = JSON.parse(fs.readFileSync(RUN_FILE, 'utf8')) as RunFile;

  const missing = run.expectedFingerKeys.filter(k => !run.completedFingerKeys.includes(k));
  if (missing.length > 0 && !ALLOW_PARTIAL) {
    console.error(`⛔  Re-click run is incomplete — missing: ${missing.join(', ')}`);
    console.error(`    Finish it with: npx tsx prisma/validate-longitudinal.ts ${PARTICIPANT_NAME}`);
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
      select: { id: true, version: true, pipelineVersion: true, longitudinalData: true },
    });
    if (!gp) {
      console.error(`⛔  GeometryPackage ${run.geometryPackageId} (from run file) not found in DB.\n`);
      process.exit(1);
    }
    originals = {
      source: 'database:GeometryPackage.longitudinalData',
      geometryPackageId: gp.id,
      geometryPackageVersion: gp.version,
      originalPipelineVersion: gp.pipelineVersion,
      longitudinalMeasurements:
        (((gp.longitudinalData as Record<string, unknown> | null) ?? {}).longitudinalMeasurements as Record<string, OriginalRecord>) ?? {},
    };
  }
  const longitudinalMeasurements = originals.longitudinalMeasurements;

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
    originalHOverL: number | null;
    reclickHOverL: number | null;
    originalAPPercent: number | null;
    reclickAPPercent: number | null;
    originalProfileClass: null;      // banding undefined in repo — placeholder
    reclickProfileClass: null;
    profileAgreement: null;
    protocolCompliance: 'PENDING_REVIEW';
    notes: string;
    // Landmark-movement diagnostics (three distinct landmarks, reported separately)
    cuticleMovementPx: number | null;
    freeEdgeMovementPx: number | null;
    apexMovementPx: number | null;
    // Provenance — null by construction for D4.10 (purely founder-placed)
    originalAutoApexAccepted: boolean | null;
    reclickAutoApexAccepted: boolean | null;
    originalAutoApexConfidence: string | null;
    reclickAutoApexConfidence: string | null;
    originalAttemptCount: number | null;
    reclickAttemptCount: number | null;
  };
  const fingerSummaries: FingerSummary[] = [];
  const diffs: Record<VariableName, number[]> = {
    chordLengthPx: [], heightPx: [], hOverL_px: [], apexPositionPercent_px: [],
  };
  const cuticleMovements: { fingerKey: string; d: number }[] = [];
  const freeEdgeMovements: { fingerKey: string; d: number }[] = [];
  const apexMovements: { fingerKey: string; d: number }[] = [];

  for (const key of run.expectedFingerKeys) {
    const re = run.measurements[key];
    if (!re) continue; // partial mode
    const orig = longitudinalMeasurements[key];
    if (!orig) {
      console.log(`  ⚠ ${key}: no ORIGINAL measurement found in GeometryPackage — skipped from stats.`);
      const reVars = extractVars(re); // recomputed from raw C/F/A only
      fingerSummaries.push({
        fingerKey: key, hand: re.hand, finger: re.finger, captureImageId: re.captureImageId,
        imageIdMatch: false,
        originalHOverL: null, reclickHOverL: round(reVars.hOverL_px, 4),
        originalAPPercent: null, reclickAPPercent: round(reVars.apexPositionPercent_px, 2),
        originalProfileClass: null, reclickProfileClass: null, profileAgreement: null,
        protocolCompliance: 'PENDING_REVIEW', notes: 'ORIGINAL_MISSING',
        cuticleMovementPx: null, freeEdgeMovementPx: null, apexMovementPx: null,
        originalAutoApexAccepted: null, reclickAutoApexAccepted: apexAccepted(re.apexProvenance),
        originalAutoApexConfidence: null, reclickAutoApexConfidence: apexConfidence(re.apexProvenance),
        originalAttemptCount: null, reclickAttemptCount: apexAttemptCount(re.apexProvenance),
      });
      continue;
    }

    const imageIdMatch = orig.captureImageId === re.captureImageId;
    if (!imageIdMatch) {
      console.log(`  ⚠ ${key}: captureImageId mismatch (original ${orig.captureImageId}, re-click ${re.captureImageId}) — flagged in output.`);
    }

    const o = extractVars(orig);
    const r = extractVars(re);

    // ── Landmark movement (C, F, A are distinct — no swap check) ─────────────
    const cuticleMove = dist(orig.cuticlePx, re.cuticlePx);
    const freeEdgeMove = dist(orig.freeEdgePx, re.freeEdgePx);
    const apexMove = dist(orig.apexPx, re.apexPx);
    cuticleMovements.push({ fingerKey: key, d: cuticleMove });
    freeEdgeMovements.push({ fingerKey: key, d: freeEdgeMove });
    apexMovements.push({ fingerKey: key, d: apexMove });

    // ── AP% boundary flag — apex projected onto/beyond a chord endpoint clamps
    //    the recomputed apexPositionRatio to 0 or 1 (AP% to 0 or 100); a
    //    degenerate placement that makes AP% unreliable (directly relevant to
    //    the AP% error-amplification risk). Evaluated on the RAW-landmark
    //    recomputed AP%, not any stored ratio. ──
    const atBoundary = (apPct: number | null) => apPct !== null && (apPct <= 0 || apPct >= 100);
    const boundaryNote = atBoundary(o.apexPositionPercent_px) || atBoundary(r.apexPositionPercent_px)
      ? 'AP_AT_BOUNDARY: apexPositionRatio clamped to 0/1 (apex outside chord span)'
      : '';

    // ── Provenance diagnostics (null/manual by construction for D4.10) ───────
    const landmarkDiag = {
      cuticle_movement_px: round(cuticleMove, 2),
      freeEdge_movement_px: round(freeEdgeMove, 2),
      apex_movement_px: round(apexMove, 2),
      original_region_blur: orig.regionBlurScore ?? null,
      reclick_region_blur: re.regionBlurScore ?? null,
      original_auto_apex_accepted: apexAccepted(orig.apexProvenance),
      reclick_auto_apex_accepted: apexAccepted(re.apexProvenance),
      original_auto_apex_confidence: apexConfidence(orig.apexProvenance),
      reclick_auto_apex_confidence: apexConfidence(re.apexProvenance),
      original_attempt_count: apexAttemptCount(orig.apexProvenance),
      reclick_attempt_count: apexAttemptCount(re.apexProvenance),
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
        original_PROFILE_class: 'NA_BANDING_UNDEFINED',
        reclick_PROFILE_class: 'NA_BANDING_UNDEFINED',
        PROFILE_agreement: 'NA_BANDING_UNDEFINED',
        protocol_compliance: 'PENDING_REVIEW',
        notes: boundaryNote,
        ...landmarkDiag,
      });
    }

    fingerSummaries.push({
      fingerKey: key, hand: re.hand, finger: re.finger, captureImageId: re.captureImageId,
      imageIdMatch,
      originalHOverL: round(o.hOverL_px, 4),
      reclickHOverL: round(r.hOverL_px, 4),
      originalAPPercent: round(o.apexPositionPercent_px, 2),
      reclickAPPercent: round(r.apexPositionPercent_px, 2),
      originalProfileClass: null, reclickProfileClass: null, profileAgreement: null,
      protocolCompliance: 'PENDING_REVIEW', notes: boundaryNote,
      cuticleMovementPx: round(cuticleMove, 2),
      freeEdgeMovementPx: round(freeEdgeMove, 2),
      apexMovementPx: round(apexMove, 2),
      originalAutoApexAccepted: apexAccepted(orig.apexProvenance),
      reclickAutoApexAccepted: apexAccepted(re.apexProvenance),
      originalAutoApexConfidence: apexConfidence(orig.apexProvenance),
      reclickAutoApexConfidence: apexConfidence(re.apexProvenance),
      originalAttemptCount: apexAttemptCount(orig.apexProvenance),
      reclickAttemptCount: apexAttemptCount(re.apexProvenance),
    });
  }

  if (csvRows.length === 0) {
    console.error(`⛔  Nothing to compare — no overlapping measurements found.\n`);
    process.exit(1);
  }

  // ── Participant-level summaries ────────────────────────────────────────────
  // Per-landmark movement summaries (cuticle, free edge, apex reported separately).
  const meanOf = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  const maxOf = (ms: { fingerKey: string; d: number }[]) => ms.length ? ms.reduce((a, b) => (b.d > a.d ? b : a)) : null;
  const maxCuticle = maxOf(cuticleMovements);
  const maxFreeEdge = maxOf(freeEdgeMovements);
  const maxApex = maxOf(apexMovements);
  const landmarkMovementSummary = {
    definition: 'Euclidean distance (px, natural image coordinates) between original and re-click landmark positions. Cuticle (C), free edge (F), and apex (A) are distinct anatomical landmarks and are reported SEPARATELY (not pooled), unlike the transverse P1/P2 lateral edges. There is no order-swap check because C and F are not interchangeable.',
    n_fingers: apexMovements.length,
    meanCuticleMovementPx: round(meanOf(cuticleMovements.map(m => m.d)), 2),
    maxCuticleMovementPx: maxCuticle ? round(maxCuticle.d, 2) : null,
    maxCuticleMovementFinger: maxCuticle ? maxCuticle.fingerKey : null,
    meanFreeEdgeMovementPx: round(meanOf(freeEdgeMovements.map(m => m.d)), 2),
    maxFreeEdgeMovementPx: maxFreeEdge ? round(maxFreeEdge.d, 2) : null,
    maxFreeEdgeMovementFinger: maxFreeEdge ? maxFreeEdge.fingerKey : null,
    meanApexMovementPx: round(meanOf(apexMovements.map(m => m.d)), 2),
    maxApexMovementPx: maxApex ? round(maxApex.d, 2) : null,
    maxApexMovementFinger: maxApex ? maxApex.fingerKey : null,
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
      geometryRecomputation: 'ALL geometry (chordLengthPx, heightPx, apexPositionRatio, hOverL_px, apexPositionPercent_px) is recomputed on both sides from the raw cuticlePx/freeEdgePx/apexPx landmarks via deriveLongitudinal() — a line-for-line port of production LongitudinalCanvas.buildResult. No stored derived geometry is read; the raw landmarks are the sole canonical input. Deliberate strengthening over Phase 2A, which recomputed only the final IC from stored chord/sagitta.',
      hOverLDefinition: 'hOverL_px = heightPx / chordLengthPx, both recomputed from raw landmarks (null when chord degenerate).',
      apPercentDefinition: 'apexPositionPercent_px = apexPositionRatio * 100, where apexPositionRatio is the scalar projection of A onto chord C→F from C, clamped to [0,1] — recomputed from raw landmarks. AP_AT_BOUNDARY flags fingers where the clamp engaged (AP% at 0 or 100).',
      mmSpaceBlocked: 'mm-space variables (lengthMm/heightMm/hOverL/apexPositionPercent) are architecturally blocked in the D4.10 longitudinal pipeline (always null — see LongitudinalCanvas.buildResult) and are therefore omitted from this comparison. h/L and AP% are compared in px-space, where they are valid dimensionless ratios.',
      profileClassification: 'No categorical longitudinal-profile banding exists in the repository (only continuous h/L and AP%). profileAgreementRate is null until a banding definition is supplied.',
      autoDetection: 'D4.10 longitudinal measurement is purely founder-placed (method LONGITUDINAL_FOUNDER_CLICK); no auto-apex proposal exists, so apex-accepted/confidence columns are null by construction. attemptCount is the available correction signal.',
      landmarkReporting: 'Cuticle, free edge, and apex movement are reported separately (not pooled) because they are semantically distinct landmarks with potentially different repeatability.',
    },
    profileAgreementRate: null as number | null,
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
    if (s.n === 0) { console.log(`     ${s.variable.padEnd(22)} n=0 — skipped`); continue; }
    console.log(
      `     ${s.variable.padEnd(22)} n=${s.n}  meanΔ=${s.meanSignedDiff}  MAE=${s.meanAbsError}  max|Δ|=${s.maxAbsError}  Sw=${s.withinSubjectSd}  RC=${s.repeatabilityCoefficient} ${s.units}`,
    );
  }
  console.log(`\n  ── Landmark movement (original → re-click, px) ──`);
  console.log(`     cuticle  : mean=${landmarkMovementSummary.meanCuticleMovementPx}  max=${landmarkMovementSummary.maxCuticleMovementPx} (${landmarkMovementSummary.maxCuticleMovementFinger})`);
  console.log(`     freeEdge : mean=${landmarkMovementSummary.meanFreeEdgeMovementPx}  max=${landmarkMovementSummary.maxFreeEdgeMovementPx} (${landmarkMovementSummary.maxFreeEdgeMovementFinger})`);
  console.log(`     apex     : mean=${landmarkMovementSummary.meanApexMovementPx}  max=${landmarkMovementSummary.maxApexMovementPx} (${landmarkMovementSummary.maxApexMovementFinger})`);

  console.log(`\n  ✓ CSV     : ${path.relative(process.cwd(), CSV_OUT)}`);
  console.log(`  ✓ Summary : ${path.relative(process.cwd(), SUMMARY_OUT)}\n`);
}

main()
  .catch(err => { console.error('\n⛔ ', err); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
