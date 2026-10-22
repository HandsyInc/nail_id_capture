/**
 * prisma/validate-longitudinal.ts
 *
 * HANDSY Phase 2B — blinded intra-rater LONGITUDINAL re-click run.
 *
 * The longitudinal counterpart of prisma/validate-transverse.ts. Starts a
 * local, single-purpose measurement server for one participant's best/complete
 * LONGITUDINAL session (selected with the same logic export-longitudinal.ts /
 * export-participant.ts use). The operator re-clicks every finger using the
 * exact production longitudinal click rule from
 * components/measure/LongitudinalCanvas.tsx:
 *
 *   C (cuticle midpoint) → F (free-edge midpoint) → A (apex)
 *   then drag any landmark to refine → Redo or Confirm & Save.
 *
 * There is NO auto-apex proposal in the longitudinal pipeline (D4.10 is purely
 * founder-placed, method LONGITUDINAL_FOUNDER_CLICK, computerProposal always
 * null) — so this script has no accept/re-pick apex step. That is the single
 * biggest structural difference from validate-transverse.ts; everything else
 * (DB/R2 clients, HTTP server, atomic resume-safe run file, --redo-finger,
 * blinding) is a faithful mirror.
 *
 * ── Blinding guarantees ──────────────────────────────────────────────────────
 *   • GeometryPackage.longitudinalData is fetched ONLY to count measured
 *     fingers for session selection (parity with export-longitudinal.ts). No
 *     original click coordinates, h/L, AP%, or any other measured value is ever
 *     printed, served to the browser, or written to disk by this script.
 *   • The re-click UI shows px-space diagnostics of the NEW clicks only.
 *
 * ── Data-separation guarantees ───────────────────────────────────────────────
 *   • The database is opened read-only by convention: this script contains no
 *     prisma.*.update / .create / .delete calls. All output goes to a versioned
 *     JSON run file:
 *       validation/longitudinal/phase-2b/<slug>/<slug>-longitudinal-reclick-v1.json
 *   • Writes are atomic (temp file + rename). Completed fingers are never
 *     silently overwritten: re-measuring a saved finger requires
 *     --redo-finger HAND_FINGER, and the superseded attempt is preserved in the
 *     run file's supersededByRedo array.
 *   • Safe resume: on restart, completed fingers are skipped automatically.
 *
 * ── mm-space ─────────────────────────────────────────────────────────────────
 *   Longitudinal mm scaling is architecturally blocked in the production
 *   pipeline (see LongitudinalCanvas.buildResult): lengthMm/heightMm/hOverL/
 *   apexPositionPercent are always null. This script preserves that exactly —
 *   it does NOT fetch top-down widthData and does NOT derive mm values. h/L and
 *   AP% are px-space ratios, identical to what /api/measure/longitudinal/accept
 *   and export-longitudinal.ts produce today.
 *
 * Usage:
 *   npx tsx prisma/validate-longitudinal.ts <ParticipantName> [--port 4699]
 *                                           [--run-version 1]
 *                                           [--redo-finger HAND_FINGER]
 *   e.g.:
 *   npx tsx prisma/validate-longitudinal.ts Lily
 *
 * After all fingers are complete, run the (unblinding) comparison:
 *   npx tsx prisma/compare-longitudinal-validation.ts <ParticipantName>
 */

import path from 'path';
import fs from 'fs';
import http from 'http';
import crypto from 'crypto';
import { config } from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';

config({ path: path.resolve(process.cwd(), '.env.local') });
config({ path: path.resolve(process.cwd(), '.env') });

// ─────────────────────────────────────────────────────────────────────────────
// Constants — provenance tags stored in every saved record
// ─────────────────────────────────────────────────────────────────────────────

const RUN_TYPE = 'PHASE_2B_RECLICK' as const;
/**
 * The finalized HANDSY Measurement Protocol v1.0 longitudinal click rule, as
 * implemented by the production longitudinal workspace at the time of this
 * validation: C cuticle midpoint → F free-edge midpoint → A apex, drag to
 * refine (no auto-proposal). If MP v1.0 is ever re-issued, bump this.
 */
const PROTOCOL_VERSION = 'HANDSY-MP-1.0';
/** Matches GeometryPackage.pipelineVersion used for the original measurements. */
const PIPELINE_VERSION = 'founder-measure-v1';
const SCRIPT_VERSION = 'validate-longitudinal-v1';
const MEASUREMENT_METHOD = 'LONGITUDINAL_FOUNDER_CLICK' as const; // parity with accept route

/** Full-hand finger count — a complete session measures all 10 (parity with
 *  validate-transverse.ts, which gates on icCount === 10). */
const FULL_HAND_SET = 10;

// ─────────────────────────────────────────────────────────────────────────────
// CLI args
// ─────────────────────────────────────────────────────────────────────────────

const USAGE = `
Usage:
  npx tsx prisma/validate-longitudinal.ts <ParticipantName> [options]

  e.g.: npx tsx prisma/validate-longitudinal.ts Lily

Options:
  --port <n>              Local server port (default 4699)
  --run-version <n>       Run file version suffix (default 1 → ...-reclick-v1.json)
  --redo-finger <KEY>     Re-open one completed finger, e.g. --redo-finger LEFT_INDEX
                          (the previous attempt is preserved in supersededByRedo)

This run is BLINDED: no original longitudinal measurements are shown or printed.
When all fingers are complete, run:
  npx tsx prisma/compare-longitudinal-validation.ts <ParticipantName>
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

const PORT = Number(argValue('--port') ?? 4699);
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) {
  console.error(`\n⛔  --port must be an integer in 1024–65535 (got "${argValue('--port')}").\n`);
  process.exit(1);
}

const RUN_VERSION = Number(argValue('--run-version') ?? 1);
if (!Number.isInteger(RUN_VERSION) || RUN_VERSION < 1) {
  console.error(`\n⛔  --run-version must be a positive integer (got "${argValue('--run-version')}").\n`);
  process.exit(1);
}

const REDO_FINGER = argValue('--redo-finger') ?? null;

const SLUG = PARTICIPANT_NAME.toLowerCase();
const RUN_DIR = path.join(process.cwd(), 'validation', 'longitudinal', 'phase-2b', SLUG);
const RUN_FILE = path.join(RUN_DIR, `${SLUG}-longitudinal-reclick-v${RUN_VERSION}.json`);

// ─────────────────────────────────────────────────────────────────────────────
// DB + R2 clients (read-only usage)
// ─────────────────────────────────────────────────────────────────────────────

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

function getR2() {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME } = process.env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME) {
    throw new Error(
      'Missing R2 env vars. Expected: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, ' +
      'R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME',
    );
  }
  return {
    client: new S3Client({
      region: 'auto',
      endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    }),
    bucketName: R2_BUCKET_NAME,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

type Point = { x: number; y: number };

/** One blinded re-click measurement — everything needed for later comparison. */
type ReclickRecord = {
  fingerKey: string;               // e.g. "LEFT_INDEX"
  participant: string;
  hand: string;
  finger: string;
  captureImageId: string;
  storageKey: string;
  imageWidthPx: number;            // natural dimensions — same coordinate system as originals
  imageHeightPx: number;
  // Raw new clicks (natural image px)
  cuticlePx: Point;                // C
  freeEdgePx: Point;               // F
  apexPx: Point;                   // A
  // Derived by the existing pipeline math (LongitudinalCanvas.buildResult parity)
  chordLengthPx: number;           // L = |C → F|
  heightPx: number;                // h = perpendicular distance A → chord CF
  apexPositionRatio: number;       // [0,1] projection of A along C→F from C
  hOverLPx: number | null;         // px-space h/L (heightPx / chordLengthPx)
  apexPositionPercentPx: number;   // px-space AP% (apexPositionRatio * 100)
  // mm-space — always null (architecturally blocked; parity with production)
  lengthMm: number | null;
  heightMm: number | null;
  hOverL: number | null;
  apexPositionPercent: number | null;
  // Provenance
  apexProvenance: unknown | null;  // MeasurementProvenance<Point> shape (computerProposal null)
  regionBlurScore: number | null;
  attemptCount: number;
  runType: typeof RUN_TYPE;
  protocolVersion: string;
  pipelineVersion: string;
  scriptVersion: string;
  method: typeof MEASUREMENT_METHOD;
  validationRunId: string;
  measuredAt: string;
  supersededAttempts?: ReclickRecord[];
};

type RunFile = {
  validationRunId: string;
  runType: typeof RUN_TYPE;
  participant: string;
  participantSlug: string;
  sessionId: string;
  geometryPackageId: string;
  protocolVersion: string;
  pipelineVersion: string;
  scriptVersion: string;
  runVersion: number;
  createdAt: string;
  updatedAt: string;
  expectedFingerKeys: string[];
  completedFingerKeys: string[];
  measurements: Record<string, ReclickRecord>;
};

type ImageMeta = {
  fingerKey: string;
  hand: string;
  finger: string;
  captureImageId: string;
  storageKey: string;
  sequenceNumber: number;
};

// ─────────────────────────────────────────────────────────────────────────────
// Pipeline math — exact parity with LongitudinalCanvas.buildResult
// ─────────────────────────────────────────────────────────────────────────────

function pointToLineDist(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-8) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len;
}

function deriveLongitudinal(cuticle: Point, freeEdge: Point, apex: Point) {
  const chordLengthPx = Math.hypot(freeEdge.x - cuticle.x, freeEdge.y - cuticle.y);
  const heightPx = pointToLineDist(apex, cuticle, freeEdge);
  const dx = freeEdge.x - cuticle.x, dy = freeEdge.y - cuticle.y;
  const lenSq = dx * dx + dy * dy;
  const rawRatio = lenSq > 1e-8
    ? ((apex.x - cuticle.x) * dx + (apex.y - cuticle.y) * dy) / lenSq
    : 0.5;
  const apexPositionRatio = Math.max(0, Math.min(1, rawRatio));

  const hOverLPx = chordLengthPx > 0 ? heightPx / chordLengthPx : null;
  const apexPositionPercentPx = apexPositionRatio * 100;

  // mm scaling is blocked in the production longitudinal pipeline — see
  // LongitudinalCanvas.buildResult. Preserve exactly: these stay null.
  const lengthMm: number | null = null;
  const heightMm: number | null = null;
  const hOverL: number | null = null;
  const apexPositionPercent: number | null = null;

  return {
    chordLengthPx, heightPx, apexPositionRatio,
    hOverLPx, apexPositionPercentPx,
    lengthMm, heightMm, hOverL, apexPositionPercent,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Run-file store — atomic, resume-safe
// ─────────────────────────────────────────────────────────────────────────────

function atomicWriteJson(file: string, data: unknown) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function loadOrCreateRunFile(
  sessionId: string,
  geometryPackageId: string,
  expectedFingerKeys: string[],
): RunFile {
  if (fs.existsSync(RUN_FILE)) {
    const existing = JSON.parse(fs.readFileSync(RUN_FILE, 'utf8')) as RunFile;
    if (existing.sessionId !== sessionId) {
      console.error(
        `\n⛔  Run file ${RUN_FILE}\n    was created for session ${existing.sessionId}, but the current` +
        `\n    selection resolved session ${sessionId}. Refusing to mix sessions.` +
        `\n    Use --run-version ${RUN_VERSION + 1} to start a fresh run, or investigate.\n`,
      );
      process.exit(1);
    }
    if (existing.runType !== RUN_TYPE) {
      console.error(`\n⛔  Run file has runType "${existing.runType}", expected "${RUN_TYPE}".\n`);
      process.exit(1);
    }
    console.log(`  ↻ Resuming existing run file (${existing.completedFingerKeys.length}/${expectedFingerKeys.length} fingers already saved).`);
    return existing;
  }
  const now = new Date().toISOString();
  const runFile: RunFile = {
    validationRunId: `phase2b-longitudinal-${SLUG}-v${RUN_VERSION}-${crypto.randomBytes(6).toString('hex')}`,
    runType: RUN_TYPE,
    participant: PARTICIPANT_NAME,
    participantSlug: SLUG,
    sessionId,
    geometryPackageId,
    protocolVersion: PROTOCOL_VERSION,
    pipelineVersion: PIPELINE_VERSION,
    scriptVersion: SCRIPT_VERSION,
    runVersion: RUN_VERSION,
    createdAt: now,
    updatedAt: now,
    expectedFingerKeys,
    completedFingerKeys: [],
    measurements: {},
  };
  fs.mkdirSync(RUN_DIR, { recursive: true });
  atomicWriteJson(RUN_FILE, runFile);
  console.log(`  ✓ Created new run file: ${path.relative(process.cwd(), RUN_FILE)}`);
  return runFile;
}

// ─────────────────────────────────────────────────────────────────────────────
// Session selection — parity with export-longitudinal.ts / export-participant.ts
// (counts longitudinalData.longitudinalMeasurements instead of icData)
// ─────────────────────────────────────────────────────────────────────────────

async function resolveSession() {
  const clients = await prisma.client.findMany({
    where: { name: { equals: PARTICIPANT_NAME, mode: 'insensitive' } },
    select: {
      id: true,
      captureSessions: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          createdAt: true,
          images: { select: { imageType: true } },
          geometryPackages: {
            where: { isCurrent: true },
            orderBy: { version: 'desc' },
            take: 1,
            // longitudinalData fetched ONLY to count measured fingers. Values
            // are never printed, served, or persisted by this script (blinding).
            select: { id: true, version: true, pipelineVersion: true, longitudinalData: true },
          },
        },
      },
    },
  });

  if (clients.length === 0) {
    console.error(`\n⛔  No Client found with name "${PARTICIPANT_NAME}" (case-insensitive).\n`);
    process.exit(1);
  }

  type Candidate = {
    id: string;
    createdAt: Date;
    imageTypes: string[];
    gp: { id: string; version: number; pipelineVersion: string } | null;
    longCount: number;
  };

  const candidates: Candidate[] = [];
  for (const client of clients) {
    for (const s of client.captureSessions) {
      const gp = s.geometryPackages[0] ?? null;
      const longMeasurements = (gp?.longitudinalData as any)?.longitudinalMeasurements ?? null;
      candidates.push({
        id: s.id,
        createdAt: s.createdAt,
        imageTypes: [...new Set(s.images.map(i => i.imageType))],
        gp: gp ? { id: gp.id, version: gp.version, pipelineVersion: gp.pipelineVersion } : null,
        longCount: longMeasurements ? Object.keys(longMeasurements).length : 0,
      });
    }
  }

  if (candidates.length === 0) {
    console.error(`\n⛔  Client "${PARTICIPANT_NAME}" exists but has no CaptureSessions.\n`);
    process.exit(1);
  }

  // pickBest parity: fully-measured (10/10) wins outright; else most recent.
  const relevant = candidates.filter(c => c.imageTypes.includes('LONGITUDINAL') && c.longCount > 0);
  if (relevant.length === 0) {
    console.error(
      `\n⛔  No LONGITUDINAL session with any measured fingers found for "${PARTICIPANT_NAME}".` +
      `\n    A Phase 2B re-click run requires an original measured session to validate against.\n`,
    );
    process.exit(1);
  }
  const complete = relevant.filter(c => c.longCount === FULL_HAND_SET);
  const poolC = complete.length > 0 ? complete : relevant;
  const chosen = poolC.reduce((best, cur) => (cur.createdAt > best.createdAt ? cur : best));

  if (chosen.longCount < FULL_HAND_SET) {
    console.error(
      `\n⛔  Best LONGITUDINAL session for "${PARTICIPANT_NAME}" is PARTIAL (${chosen.longCount}/${FULL_HAND_SET} measured).` +
      `\n    Refusing to silently validate an incomplete session.` +
      `\n    Complete the original measurements first, or investigate session ${chosen.id}.\n`,
    );
    process.exit(1);
  }

  return chosen;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n══ HANDSY Phase 2B — blinded longitudinal re-click ══`);
  console.log(`   Participant: ${PARTICIPANT_NAME}\n`);

  const chosen = await resolveSession();

  // Fetch LONGITUDINAL images for the chosen session (all fingers, both hands).
  const session = await prisma.captureSession.findUniqueOrThrow({
    where: { id: chosen.id },
    select: {
      id: true,
      createdAt: true,
      client: { select: { name: true } },
      images: {
        where: { imageType: 'LONGITUDINAL' },
        orderBy: { sequenceNumber: 'asc' },
        select: { id: true, hand: true, finger: true, sequenceNumber: true, storageKey: true },
      },
    },
  });

  if (session.images.length === 0) {
    console.error(`\n⛔  Session ${session.id} has no LONGITUDINAL images.\n`);
    process.exit(1);
  }

  const images: ImageMeta[] = session.images.map(img => ({
    fingerKey: `${img.hand}_${img.finger}`,
    hand: img.hand as string,
    finger: img.finger as string,
    captureImageId: img.id,
    storageKey: img.storageKey,
    sequenceNumber: img.sequenceNumber,
  }));

  const expectedFingerKeys = images.map(i => i.fingerKey);

  // ── Session metadata (no measurement values) ──────────────────────────────
  console.log(`  Session         : ${session.id}  (created ${session.createdAt.toISOString()})`);
  console.log(`  Client          : ${session.client?.name}`);
  console.log(`  GeometryPackage : ${chosen.gp!.id}  v${chosen.gp!.version}  (${chosen.gp!.pipelineVersion})`);
  console.log(`  Original run    : ${chosen.longCount}/${FULL_HAND_SET} fingers measured  ✓ complete`);
  console.log(`  Longitudinal img: ${images.length}  (${expectedFingerKeys.join(', ')})`);

  const runFile = loadOrCreateRunFile(session.id, chosen.gp!.id, expectedFingerKeys);

  // ── Optional: re-open one completed finger ─────────────────────────────────
  if (REDO_FINGER) {
    if (!expectedFingerKeys.includes(REDO_FINGER)) {
      console.error(`\n⛔  --redo-finger "${REDO_FINGER}" is not one of: ${expectedFingerKeys.join(', ')}\n`);
      process.exit(1);
    }
    if (!runFile.completedFingerKeys.includes(REDO_FINGER)) {
      console.log(`  (--redo-finger ${REDO_FINGER}: not completed yet — nothing to re-open.)`);
    } else {
      const prev = runFile.measurements[REDO_FINGER];
      runFile.completedFingerKeys = runFile.completedFingerKeys.filter(k => k !== REDO_FINGER);
      delete runFile.measurements[REDO_FINGER];
      // Preserve the superseded attempt so nothing is lost.
      (runFile as any).supersededByRedo = [ ...(((runFile as any).supersededByRedo) ?? []), prev ];
      runFile.updatedAt = new Date().toISOString();
      atomicWriteJson(RUN_FILE, runFile);
      console.log(`  ↺ Re-opened ${REDO_FINGER} (previous attempt preserved in run file).`);
    }
  }

  const remaining = expectedFingerKeys.filter(k => !runFile.completedFingerKeys.includes(k));
  if (remaining.length === 0) {
    console.log(`\n  ✓ All ${expectedFingerKeys.length} fingers already completed for this run.`);
    console.log(`    Next: npx tsx prisma/compare-longitudinal-validation.ts ${PARTICIPANT_NAME}\n`);
    process.exit(0);
  }

  // ── Start blinded server ────────────────────────────────────────────────────
  const { client: r2, bucketName } = getR2();
  const imageByKey = new Map(images.map(i => [i.fingerKey, i]));

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);

      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(PAGE_HTML);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/state') {
        // Blinded state: identity + progress only. No originals.
        const fingers = images.map(i => ({
          fingerKey: i.fingerKey,
          hand: i.hand,
          finger: i.finger,
          captureImageId: i.captureImageId,
          done: runFile.completedFingerKeys.includes(i.fingerKey),
        }));
        const next = fingers.find(f => !f.done) ?? null;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          participant: PARTICIPANT_NAME,
          runType: RUN_TYPE,
          validationRunId: runFile.validationRunId,
          protocolVersion: PROTOCOL_VERSION,
          fingers,
          nextKey: next?.fingerKey ?? null,
        }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/image') {
        const key = url.searchParams.get('fingerKey') ?? '';
        const meta = imageByKey.get(key);
        if (!meta) { res.writeHead(404); res.end('unknown fingerKey'); return; }
        const obj = await r2.send(new GetObjectCommand({ Bucket: bucketName, Key: meta.storageKey }));
        const bytes = await obj.Body!.transformToByteArray();
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' });
        res.end(Buffer.from(bytes));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/save') {
        const body = await new Promise<string>((resolve, reject) => {
          let data = '';
          req.on('data', c => { data += c; });
          req.on('end', () => resolve(data));
          req.on('error', reject);
        });
        const payload = JSON.parse(body) as {
          fingerKey: string;
          imageWidthPx: number;
          imageHeightPx: number;
          cuticle: Point; freeEdge: Point; apex: Point;
          apexProvenance: unknown | null;
          regionBlurScore: number | null;
          attemptCount: number;
        };

        const meta = imageByKey.get(payload.fingerKey);
        const bad = (msg: string) => {
          res.writeHead(422, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: msg }));
        };
        if (!meta) return bad(`Unknown fingerKey "${payload.fingerKey}"`);
        if (runFile.completedFingerKeys.includes(payload.fingerKey)) {
          return bad(`${payload.fingerKey} is already saved in this run. Use --redo-finger ${payload.fingerKey} to re-measure it.`);
        }
        const isPt = (p: any): p is Point => p && typeof p.x === 'number' && typeof p.y === 'number' && isFinite(p.x) && isFinite(p.y);
        if (!isPt(payload.cuticle) || !isPt(payload.freeEdge) || !isPt(payload.apex)) return bad('cuticle, freeEdge, apex must be finite {x,y} points');
        if (!Number.isInteger(payload.imageWidthPx) || !Number.isInteger(payload.imageHeightPx) || payload.imageWidthPx <= 0 || payload.imageHeightPx <= 0) {
          return bad('imageWidthPx/imageHeightPx must be positive integers');
        }

        const derived = deriveLongitudinal(payload.cuticle, payload.freeEdge, payload.apex);

        const record: ReclickRecord = {
          fingerKey: payload.fingerKey,
          participant: PARTICIPANT_NAME,
          hand: meta.hand,
          finger: meta.finger,
          captureImageId: meta.captureImageId,
          storageKey: meta.storageKey,
          imageWidthPx: payload.imageWidthPx,
          imageHeightPx: payload.imageHeightPx,
          cuticlePx: payload.cuticle,
          freeEdgePx: payload.freeEdge,
          apexPx: payload.apex,
          ...derived,
          apexProvenance: payload.apexProvenance ?? null,
          regionBlurScore: payload.regionBlurScore ?? null,
          attemptCount: payload.attemptCount ?? 1,
          runType: RUN_TYPE,
          protocolVersion: PROTOCOL_VERSION,
          pipelineVersion: PIPELINE_VERSION,
          scriptVersion: SCRIPT_VERSION,
          method: MEASUREMENT_METHOD,
          validationRunId: runFile.validationRunId,
          measuredAt: new Date().toISOString(),
        };

        runFile.measurements[payload.fingerKey] = record;
        runFile.completedFingerKeys.push(payload.fingerKey);
        runFile.updatedAt = record.measuredAt;
        atomicWriteJson(RUN_FILE, runFile);

        const done = runFile.completedFingerKeys.length;
        const total = expectedFingerKeys.length;
        console.log(`  ✓ saved ${payload.fingerKey.padEnd(13)} (${done}/${total})`);
        if (done === total) {
          console.log(`\n  ✓ All ${total} fingers complete.`);
          console.log(`    Run file: ${path.relative(process.cwd(), RUN_FILE)}`);
          console.log(`    Next    : npx tsx prisma/compare-longitudinal-validation.ts ${PARTICIPANT_NAME}\n`);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ saved: true, done, total }));
        return;
      }

      res.writeHead(404); res.end('not found');
    } catch (err) {
      console.error('  server error:', err);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(err) }));
    }
  });

  server.listen(PORT, () => {
    console.log(`\n  ── Blinded re-click interface ready ──`);
    console.log(`     Open:  http://localhost:${PORT}`);
    console.log(`     ${remaining.length} finger(s) remaining. Progress saves after every finger;`);
    console.log(`     it is safe to stop (Ctrl-C) and resume with the same command.\n`);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Blinded UI — vanilla-JS port of LongitudinalCanvas (identical click rule:
// C → F → A then drag-to-refine; identical blur score; NO auto-apex proposal,
// matching the production longitudinal pipeline). Shows NEW-click px
// diagnostics only; never displays originals.
// ─────────────────────────────────────────────────────────────────────────────

const PAGE_HTML = /* html */ `<!doctype html>
<meta charset="utf-8">
<title>HANDSY Phase 2B — blinded longitudinal re-click</title>
<style>
  body { margin:0; background:#111827; color:#f9fafb; font-family:system-ui,sans-serif; display:flex; height:100vh; }
  aside { width:190px; flex-shrink:0; border-right:1px solid #1f2937; padding:1.25rem 0; overflow-y:auto; }
  aside .hdr { padding:0 1rem .75rem; border-bottom:1px solid #1f2937; font-size:.75rem; color:#6b7280; }
  aside button { display:flex; align-items:center; gap:.5rem; padding:.5rem 1rem; width:100%; border:none; background:transparent; color:#9ca3af; font-size:.8rem; text-align:left; cursor:default; border-left:2px solid transparent; }
  aside button.active { background:rgba(99,102,241,.15); color:#a5b4fc; font-weight:600; border-left-color:#6366f1; }
  aside button.done { color:#34d399; }
  main { flex:1; padding:1.5rem 2rem; overflow-y:auto; display:flex; flex-direction:column; gap:.9rem; }
  h1 { margin:0; font-size:1rem; font-weight:600; padding-bottom:.75rem; border-bottom:1px solid #1f2937; }
  .pill { align-self:flex-start; padding:.3rem .9rem; border-radius:999px; font-size:.8rem; font-weight:500; background:rgba(99,102,241,.15); border:1px solid rgba(99,102,241,.4); color:#a5b4fc; }
  canvas { max-width:100%; max-height:66vh; border-radius:6px; user-select:none; }
  .bar { display:flex; gap:.5rem; align-items:center; flex-wrap:wrap; }
  .bar .meta { font-size:.78rem; color:#6b7280; margin-right:auto; }
  button.b { padding:.4rem 1rem; font-size:.8rem; font-weight:600; border-radius:5px; border:none; background:#2563eb; color:#fff; cursor:pointer; }
  button.g { padding:.4rem .85rem; font-size:.8rem; border-radius:5px; border:1px solid #4b5563; background:transparent; color:#9ca3af; cursor:pointer; }
  .guide { display:flex; flex-direction:column; gap:.3rem; padding:.5rem .8rem; background:rgba(17,24,39,.7); border:1px solid #1f2937; border-radius:6px; font-size:.72rem; max-width:640px; }
  .guide .row { display:flex; gap:.5rem; align-items:flex-start; transition:opacity .15s; }
  .guide .ic { flex-shrink:0; width:.9rem; text-align:center; font-weight:700; }
  .diag { padding:.75rem 1rem; background:rgba(17,24,39,.85); border:1px solid #374151; border-radius:6px; font-size:.75rem; font-family:monospace; line-height:1.8; max-width:640px; }
  .diag .lbl { color:#6b7280; display:inline-block; width:17rem; }
  .blind { font-size:.7rem; color:#f59e0b; }
  .doneAll { color:#34d399; font-size:1rem; }
</style>
<body>
<aside>
  <div class="hdr" id="hdr">loading…</div>
  <div id="nav"></div>
</aside>
<main>
  <h1 id="title">—</h1>
  <div class="blind">BLINDED RUN — original measurements are hidden by design. New-click px diagnostics only.</div>
  <div class="pill" id="pill" style="display:none"></div>
  <div style="position:relative"><canvas id="cv" style="display:none"></canvas><div id="loading" style="color:#6b7280;font-size:.85rem">Loading…</div></div>
  <div class="guide" id="guide" style="display:none"></div>
  <div class="bar" id="donebar" style="display:none">
    <div class="meta" id="doneMeta"></div>
    <button class="g" id="redo">Redo</button>
    <button class="b" id="confirm">Confirm &amp; Save →</button>
  </div>
  <div class="diag" id="diag" style="display:none"></div>
  <div class="doneAll" id="allDone" style="display:none"></div>
</main>
<script>
'use strict';
// ── State ────────────────────────────────────────────────────────────────────
let STATE = null;           // /api/state payload
let current = null;         // current finger object
let img = null;             // HTMLImageElement at natural size
// phase.step ∈ idle | placed_cuticle | placed_chord | ready
let phase = { step: 'idle' };
let attemptCount = 0;
let saving = false;
let drag = null;            // 'cuticle' | 'freeEdge' | 'apex' | null
const cv = document.getElementById('cv');
const ctx2 = () => cv.getContext('2d');

// ── Geometry (parity with LongitudinalCanvas) ───────────────────────────────
function pointToLineDist(P, A, B) {
  const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy);
  if (len < 1e-8) return Math.hypot(P.x - A.x, P.y - A.y);
  return Math.abs(dy * P.x - dx * P.y + B.x * A.y - B.y * A.x) / len;
}
function projectPointOnLine(P, A, B) {
  const dx = B.x - A.x, dy = B.y - A.y, lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return { x: A.x, y: A.y };
  const t = ((P.x - A.x) * dx + (P.y - A.y) * dy) / lenSq;
  return { x: A.x + t * dx, y: A.y + t * dy };
}
function buildResult(cuticle, freeEdge, apex) {
  const chordLengthPx = Math.hypot(freeEdge.x - cuticle.x, freeEdge.y - cuticle.y);
  const heightPx = pointToLineDist(apex, cuticle, freeEdge);
  const dx = freeEdge.x - cuticle.x, dy = freeEdge.y - cuticle.y, lenSq = dx * dx + dy * dy;
  const rawRatio = lenSq > 1e-8 ? ((apex.x - cuticle.x) * dx + (apex.y - cuticle.y) * dy) / lenSq : 0.5;
  const apexPositionRatio = Math.max(0, Math.min(1, rawRatio));
  const hOverLPx = chordLengthPx > 0 ? heightPx / chordLengthPx : 0;
  return { cuticle, freeEdge, apex, chordLengthPx, heightPx, apexPositionRatio, hOverLPx };
}

// ── Blur score — exact port of LongitudinalCanvas.computeBlurScore ──────────
function computeBlurScore(canvas, c, f) {
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const chordPx = Math.hypot(f.x - c.x, f.y - c.y);
    const midX = (c.x + f.x) / 2, midY = (c.y + f.y) / 2;
    const half = Math.max(50, chordPx * 0.6);
    const rx0 = Math.max(0, Math.floor(midX - half));
    const ry0 = Math.max(0, Math.floor(midY - half * 0.5));
    const rw = Math.min(canvas.width - rx0, Math.ceil(half * 2));
    const rh = Math.min(canvas.height - ry0, Math.ceil(half));
    if (rw < 20 || rh < 20) return null;
    const { data, width } = ctx.getImageData(rx0, ry0, rw, rh);
    function g(x, y) { const i = (y * width + x) * 4; return 0.299*data[i] + 0.587*data[i+1] + 0.114*data[i+2]; }
    let sumSq = 0, n = 0;
    for (let y = 1; y < rh - 1; y += 2) {
      for (let x = 1; x < rw - 1; x += 2) {
        const lap = 4*g(x,y) - g(x-1,y) - g(x+1,y) - g(x,y-1) - g(x,y+1);
        sumSq += lap * lap; n++;
      }
    }
    return n > 0 ? Math.round(sumSq / n) : null;
  } catch { return null; }
}

// ── Provenance builder — parity with buildPointProvenance(null, apex, false, n)
function buildApexProvenance(apex, attempts) {
  // D4.10: no computer proposal for longitudinal → acceptedProposal and
  // correctionMagnitude are null, matching production exactly.
  return {
    computerProposal: null,
    founderValue: apex,
    acceptedProposal: null,
    correctionMagnitude: null,
    attemptCount: attempts,
  };
}

// ── Hit testing (parity with LongitudinalCanvas) ────────────────────────────
function hitRadius() { return Math.max(20, Math.round(cv.width * 0.022)); }
function nearPoint(a, b, r) { return Math.hypot(a.x - b.x, a.y - b.y) < r; }

// ── Drawing (parity with LongitudinalCanvas.redraw) ─────────────────────────
const COL = { chord:'#60a5fa', apex:'#34d399', sag:'#f59e0b', arc:'#a78bfa' };
function redraw() {
  const c = ctx2(); if (!c || !img) return;
  cv.width = img.naturalWidth; cv.height = img.naturalHeight;
  c.drawImage(img, 0, 0);
  const R = Math.max(8, Math.round(img.naturalWidth * 0.006));
  const LW = Math.max(3, Math.round(img.naturalWidth * 0.003));
  const F = Math.max(22, Math.round(img.naturalWidth * 0.018));
  function dot(p, color, label) {
    c.beginPath(); c.arc(p.x, p.y, R, 0, Math.PI*2); c.fillStyle = color; c.globalAlpha = .9; c.fill(); c.globalAlpha = 1;
    c.strokeStyle = '#fff'; c.lineWidth = 2; c.stroke();
    if (label) { c.font = 'bold ' + F + 'px system-ui'; c.fillStyle = '#fff'; c.globalAlpha = .9; c.fillText(label, p.x + R + 6, p.y + F*.35); c.globalAlpha = 1; }
  }
  function line(a, b, color, dashed, alpha) {
    c.beginPath(); if (dashed) c.setLineDash([Math.round(LW*3), Math.round(LW*2)]);
    c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.strokeStyle = color; c.lineWidth = LW; c.globalAlpha = alpha == null ? .8 : alpha; c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
  }
  if (phase.step === 'idle') return;
  const cuticle = phase.step === 'placed_cuticle' ? phase.cuticle
                : phase.step === 'placed_chord'   ? phase.cuticle
                : phase.result.cuticle;
  dot(cuticle, COL.chord, 'C');
  if (phase.step === 'placed_chord' || phase.step === 'ready') {
    const freeEdge = phase.step === 'placed_chord' ? phase.freeEdge : phase.result.freeEdge;
    line(cuticle, freeEdge, COL.chord);
    dot(freeEdge, COL.chord, 'F');
  }
  if (phase.step === 'ready') {
    const r = phase.result;
    const foot = projectPointOnLine(r.apex, r.cuticle, r.freeEdge);
    line(r.apex, foot, COL.sag, true);
    const qx = 2*r.apex.x - .5*(r.cuticle.x + r.freeEdge.x);
    const qy = 2*r.apex.y - .5*(r.cuticle.y + r.freeEdge.y);
    c.beginPath(); c.moveTo(r.cuticle.x, r.cuticle.y); c.quadraticCurveTo(qx, qy, r.freeEdge.x, r.freeEdge.y);
    c.strokeStyle = COL.arc; c.lineWidth = LW; c.globalAlpha = .7; c.stroke(); c.globalAlpha = 1;
    dot(r.apex, COL.apex, 'A');
    const midX = (r.cuticle.x + r.freeEdge.x)/2, midY = (r.cuticle.y + r.freeEdge.y)/2;
    c.font = F + 'px monospace'; c.fillStyle = COL.chord;
    c.fillText('L ' + r.chordLengthPx.toFixed(0) + ' px', midX + 8, midY - 8);
    c.fillStyle = COL.sag;
    c.fillText('h ' + r.heightPx.toFixed(1) + ' px', (r.apex.x + foot.x)/2 + 8, (r.apex.y + foot.y)/2);
  }
}

// ── UI helpers ───────────────────────────────────────────────────────────────
function el(id) { return document.getElementById(id); }
function setPill(text) {
  const p = el('pill');
  if (!text) { p.style.display = 'none'; return; }
  p.style.display = ''; p.textContent = text; p.className = 'pill';
}
function renderNav() {
  const nav = el('nav'); nav.innerHTML = '';
  const doneN = STATE.fingers.filter(f => f.done).length;
  el('hdr').innerHTML = STATE.participant + ' · ' + STATE.runType + '<br><span style="color:#34d399">' + doneN + '</span><span style="color:#4b5563">/' + STATE.fingers.length + ' saved</span>';
  for (const f of STATE.fingers) {
    const b = document.createElement('button');
    b.textContent = (f.done ? '✓ ' : '· ') + f.hand[0] + f.finger.slice(0,3);
    b.className = (current && f.fingerKey === current.fingerKey ? 'active' : '') + (f.done ? ' done' : '');
    nav.appendChild(b);
  }
}
const GUIDES = [
  { id:'cuticle',  dot:'C', color:COL.chord, name:'Cuticle',   desc:'Center where the nail plate emerges from the skin.',                          activeOn:'idle' },
  { id:'freeEdge', dot:'F', color:COL.chord, name:'Free Edge',  desc:'Where the attached pink nail transitions to the white free edge — not the tip.', activeOn:'placed_cuticle' },
  { id:'apex',     dot:'A', color:COL.apex,  name:'Apex',       desc:'Highest point of the attached natural nail surface between C and F.',           activeOn:'placed_chord' },
];
function renderGuide() {
  const placed = new Set(
    phase.step === 'placed_cuticle' ? ['cuticle'] :
    phase.step === 'placed_chord'   ? ['cuticle','freeEdge'] :
    phase.step === 'ready'          ? ['cuticle','freeEdge','apex'] : []);
  const g = el('guide');
  g.style.display = (phase.step === 'idle' && !img) ? 'none' : '';
  let html = GUIDES.map(gd => {
    const active = gd.activeOn === phase.step;
    const isPlaced = placed.has(gd.id);
    const opacity = active ? 1 : isPlaced ? 0.65 : 0.3;
    const icon = isPlaced ? '✓' : active ? '▸' : '○';
    return '<div class="row" style="opacity:' + opacity + '">' +
      '<span class="ic" style="color:' + gd.color + '">' + icon + '</span>' +
      '<div><span style="color:' + (active ? '#e5e7eb' : isPlaced ? '#d1d5db' : '#6b7280') + ';font-weight:' + (active ? 700 : 500) + '">' + gd.name + '</span>' +
      '<span style="color:' + (active ? '#9ca3af' : '#4b5563') + '"> — ' + gd.desc + '</span></div></div>';
  }).join('');
  if (phase.step === 'ready') {
    html += '<div class="row" style="color:#9ca3af"><span class="ic" style="color:' + COL.arc + '">↔</span><span>Drag any landmark to refine, then Confirm &amp; Save.</span></div>';
  }
  g.innerHTML = html;
}
function renderPhase() {
  el('donebar').style.display = phase.step === 'ready' ? '' : 'none';
  el('diag').style.display = phase.step === 'ready' ? '' : 'none';
  if (phase.step === 'idle') setPill('Step 1 — Click the cuticle midpoint');
  else if (phase.step === 'placed_cuticle') setPill('Step 2 — Click the free-edge midpoint');
  else if (phase.step === 'placed_chord') setPill('Step 3 — Click the apex');
  else if (phase.step === 'ready') {
    setPill(null);
    const r = phase.result;
    el('doneMeta').textContent = 'Drag any landmark to refine, then Confirm & Save (or Redo).';
    const rows = [
      ['C — cuticle (px)',   'x=' + r.cuticle.x.toFixed(0) + '  y=' + r.cuticle.y.toFixed(0)],
      ['F — free edge (px)', 'x=' + r.freeEdge.x.toFixed(0) + '  y=' + r.freeEdge.y.toFixed(0)],
      ['A — apex (px)',      'x=' + r.apex.x.toFixed(0) + '  y=' + r.apex.y.toFixed(0)],
      ['Chord L (px)',       r.chordLengthPx.toFixed(2)],
      ['Height h (px)',      r.heightPx.toFixed(2)],
      ['h/L (px-space)',     r.hOverLPx.toFixed(4)],
      ['AP% (px-space)',     (r.apexPositionRatio * 100).toFixed(1) + ' %'],
      ['Region blur score',  phase.blurScore === null || phase.blurScore === undefined ? '—' : String(phase.blurScore)],
      ['Attempt count',      String(attemptCount)],
    ];
    el('diag').innerHTML = '<div style="color:#4b5563;letter-spacing:.07em;text-transform:uppercase;font-size:.62rem;font-family:system-ui;margin-bottom:.4rem">Phase 2B re-click · ' + current.hand + ' ' + current.finger + ' · px-space only (mm blocked in D4.10)</div>' +
      rows.map(x => '<div><span class="lbl">' + x[0] + '</span>' + x[1] + '</div>').join('');
  }
  renderGuide();
  redraw();
}

// ── Flow ─────────────────────────────────────────────────────────────────────
async function refreshState() {
  STATE = await (await fetch('/api/state')).json();
}
async function loadNext() {
  await refreshState();
  const next = STATE.fingers.find(f => !f.done);
  if (!next) {
    current = null; renderNav();
    phase = { step: 'idle' };
    el('donebar').style.display = 'none';
    el('diag').style.display = 'none';
    el('guide').style.display = 'none';
    el('title').textContent = 'All fingers complete';
    cv.style.display = 'none'; el('loading').style.display = 'none';
    setPill(null);
    el('allDone').style.display = '';
    el('allDone').textContent = '✓ All ' + STATE.fingers.length + ' fingers saved. Close this tab and run: npx tsx prisma/compare-longitudinal-validation.ts ' + STATE.participant;
    return;
  }
  current = next; phase = { step: 'idle' }; attemptCount = 0; drag = null;
  renderNav();
  el('title').textContent = 'Longitudinal re-click — ' + current.hand + ' ' + current.finger;
  el('allDone').style.display = 'none';
  cv.style.display = 'none'; el('loading').style.display = '';
  img = new Image();
  img.onload = () => { el('loading').style.display = 'none'; cv.style.display = ''; renderPhase(); };
  img.onerror = () => { el('loading').textContent = '⛔ image failed to load — check the terminal'; };
  img.src = '/api/image?fingerKey=' + encodeURIComponent(current.fingerKey) + '&t=' + Date.now();
}
function canvasPt(e) {
  const rect = cv.getBoundingClientRect();
  return { x: (e.clientX - rect.left) * (cv.width / rect.width), y: (e.clientY - rect.top) * (cv.height / rect.height) };
}

// mousedown — drag start OR next-point placement (parity with handleMouseDown)
cv.addEventListener('mousedown', e => {
  if (saving || !current) return;
  e.preventDefault();
  const pt = canvasPt(e);
  const hitR = hitRadius();

  if (phase.step === 'idle') {
    attemptCount += 1;
    phase = { step: 'placed_cuticle', cuticle: pt };
    renderPhase(); return;
  }
  if (phase.step === 'placed_cuticle') {
    if (nearPoint(pt, phase.cuticle, hitR)) { drag = 'cuticle'; return; }
    // detector/blur must read clean image pixels — redraw image only first
    const c = ctx2(); c.drawImage(img, 0, 0);
    const blurScore = computeBlurScore(cv, phase.cuticle, pt);
    phase = { step: 'placed_chord', cuticle: phase.cuticle, freeEdge: pt, blurScore };
    renderPhase(); return;
  }
  if (phase.step === 'placed_chord') {
    if (nearPoint(pt, phase.cuticle, hitR)) { drag = 'cuticle'; return; }
    if (nearPoint(pt, phase.freeEdge, hitR)) { drag = 'freeEdge'; return; }
    const result = buildResult(phase.cuticle, phase.freeEdge, pt);
    phase = { step: 'ready', result, blurScore: phase.blurScore };
    renderPhase(); return;
  }
  if (phase.step === 'ready') {
    const { cuticle, freeEdge, apex } = phase.result;
    if (nearPoint(pt, apex, hitR)) { drag = 'apex'; return; }
    if (nearPoint(pt, cuticle, hitR)) { drag = 'cuticle'; return; }
    if (nearPoint(pt, freeEdge, hitR)) { drag = 'freeEdge'; return; }
  }
});

// mousemove — drag update (parity with handleMouseMove)
cv.addEventListener('mousemove', e => {
  if (drag === null || saving) return;
  const pt = canvasPt(e);
  if (phase.step === 'placed_cuticle' && drag === 'cuticle') {
    phase = { step: 'placed_cuticle', cuticle: pt };
  } else if (phase.step === 'placed_chord') {
    if (drag === 'cuticle') phase = { ...phase, cuticle: pt };
    else if (drag === 'freeEdge') phase = { ...phase, freeEdge: pt };
  } else if (phase.step === 'ready') {
    const { cuticle, freeEdge, apex } = phase.result;
    const nc = drag === 'cuticle' ? pt : cuticle;
    const nf = drag === 'freeEdge' ? pt : freeEdge;
    const na = drag === 'apex' ? pt : apex;
    phase = { step: 'ready', result: buildResult(nc, nf, na), blurScore: phase.blurScore };
  }
  renderPhase();
});
function endDrag() { drag = null; }
cv.addEventListener('mouseup', endDrag);
window.addEventListener('mouseup', endDrag);

el('redo').onclick = () => { if (phase.step === 'ready') { phase = { step: 'idle' }; drag = null; renderPhase(); } };
el('confirm').onclick = async () => {
  if (phase.step !== 'ready' || saving || !current) return;
  saving = true; el('confirm').textContent = 'Saving…';
  const r = phase.result;
  const provenance = buildApexProvenance(r.apex, attemptCount);
  try {
    const res = await fetch('/api/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fingerKey: current.fingerKey,
        imageWidthPx: img.naturalWidth, imageHeightPx: img.naturalHeight,
        cuticle: r.cuticle, freeEdge: r.freeEdge, apex: r.apex,
        apexProvenance: provenance,
        regionBlurScore: phase.blurScore ?? null,
        attemptCount,
      }),
    });
    if (!res.ok) { const err = await res.json().catch(() => ({})); alert('Save failed: ' + (err.error || res.statusText)); return; }
    await loadNext();
  } catch (err) { alert('Save failed: ' + err); }
  finally { saving = false; el('confirm').textContent = 'Confirm & Save →'; }
};
loadNext();
</script>
</body>
`;

main().catch(err => {
  console.error('\n⛔ ', err);
  process.exit(1);
});
