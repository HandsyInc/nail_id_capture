/**
 * prisma/validate-transverse.ts
 *
 * HANDSY Phase 2A — blinded intra-rater transverse re-click run.
 *
 * Starts a local, single-purpose measurement server for one participant's
 * best/complete TRANSVERSE session (selected with the exact same logic as
 * prisma/export-participant.ts). The operator re-clicks every finger using
 * the same 3-click rule as the production workspace:
 *
 *   P1 (left lateral edge) → P2 (right lateral edge) → apex
 *   (auto-apex proposal via PERP_BISECTOR_GRADIENT, identical port of
 *   components/measure/TransverseCanvas.tsx — Accept / click-to-override /
 *   Re-pick, then Redo or Confirm & Save)
 *
 * ── Blinding guarantees ──────────────────────────────────────────────────────
 *   • GeometryPackage.icData is fetched ONLY to count measured fingers for
 *     session selection (parity with export-participant.ts). No original
 *     click coordinates, measurement values, geometry-card values, or ARC
 *     values are ever printed, served to the browser, or written to disk
 *     by this script.
 *   • The top-down widthMm (GeometryPackage.widthData Wmax) is used
 *     server-side at save time to derive mm-space values exactly as the
 *     production pipeline does, but it is NOT displayed in the UI.
 *   • The re-click UI shows px-space diagnostics of the NEW clicks only.
 *
 * ── Data-separation guarantees ───────────────────────────────────────────────
 *   • The database is opened read-only by convention: this script contains
 *     no prisma.*.update / .create / .delete calls. All output goes to a
 *     versioned JSON run file:
 *       validation/transverse/phase-2a/<slug>/<slug>-transverse-reclick-v1.json
 *   • Writes are atomic (temp file + rename). Completed fingers are never
 *     silently overwritten: re-measuring a saved finger requires
 *     --redo-finger HAND_FINGER, and the superseded attempt is preserved in
 *     the record's supersededAttempts array.
 *   • Safe resume: on restart, completed fingers are skipped automatically.
 *
 * Usage:
 *   npx tsx prisma/validate-transverse.ts <ParticipantName> [--port 4599]
 *                                         [--run-version 1]
 *                                         [--redo-finger HAND_FINGER]
 *   e.g.:
 *   npx tsx prisma/validate-transverse.ts Lily
 *
 * After all fingers are complete, run the (unblinding) comparison:
 *   npx tsx prisma/compare-transverse-validation.ts <ParticipantName>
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

const RUN_TYPE = 'PHASE_2A_RECLICK' as const;
/**
 * The finalized HANDSY Measurement Protocol v1.0 click rule, as implemented
 * by the production transverse workspace at the time of this validation:
 * P1 left lateral edge → P2 right lateral edge → apex (auto-proposal
 * accept/override/re-pick permitted). If MP v1.0 is ever re-issued, bump this.
 */
const PROTOCOL_VERSION = 'HANDSY-MP-1.0';
/** Matches GeometryPackage.pipelineVersion used for the original measurements. */
const PIPELINE_VERSION = 'founder-measure-v1';
const SCRIPT_VERSION = 'validate-transverse-v1';
const MEASUREMENT_METHOD = 'SAGITTA_CLIENT_EXTRACT' as const; // parity with accept route

// ─────────────────────────────────────────────────────────────────────────────
// CLI args
// ─────────────────────────────────────────────────────────────────────────────

const USAGE = `
Usage:
  npx tsx prisma/validate-transverse.ts <ParticipantName> [options]

  e.g.: npx tsx prisma/validate-transverse.ts Lily

Options:
  --port <n>              Local server port (default 4599)
  --run-version <n>       Run file version suffix (default 1 → ...-reclick-v1.json)
  --redo-finger <KEY>     Re-open one completed finger, e.g. --redo-finger LEFT_INDEX
                          (the previous attempt is preserved in supersededAttempts)

This run is BLINDED: no original transverse measurements are shown or printed.
When all fingers are complete, run:
  npx tsx prisma/compare-transverse-validation.ts <ParticipantName>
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

const PORT = Number(argValue('--port') ?? 4599);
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
const RUN_DIR = path.join(process.cwd(), 'validation', 'transverse', 'phase-2a', SLUG);
const RUN_FILE = path.join(RUN_DIR, `${SLUG}-transverse-reclick-v${RUN_VERSION}.json`);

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
  chordEndpointsPx: [Point, Point]; // [P1, P2]
  apexPx: Point;
  // Derived by the existing pipeline math (buildResult parity)
  chordLengthPx: number;
  sagittaPx: number;
  arcScore: number;                 // sagitta / chord (continuous h/c — no categorical ARC exists in repo)
  icPx: number | null;              // null when arc degenerate/flat
  chordWidthMm: number | null;      // top-down Wmax input — NOT a transverse measurement
  sagittaMm: number | null;
  icMm: number | null;
  // Provenance
  apexProvenance: unknown | null;   // same shape as lib/measure/provenance.ts MeasurementProvenance<Point>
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
  widthMm: number | null; // server-side only; never sent to browser
};

// ─────────────────────────────────────────────────────────────────────────────
// Pipeline math — exact parity with TransverseCanvas.buildResult
// ─────────────────────────────────────────────────────────────────────────────

function pointToLineDist(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  if (dx === 0 && dy === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / Math.hypot(dx, dy);
}

function circumscribedCircleR(P1: Point, P2: Point, P3: Point): number | null {
  const ax = P2.x - P1.x, ay = P2.y - P1.y;
  const bx = P3.x - P1.x, by = P3.y - P1.y;
  const D = 2 * (ax * by - ay * bx);
  if (Math.abs(D) < 1e-8) return null;
  const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by;
  const ux = (by * a2 - ay * b2) / D;
  const uy = (ax * b2 - bx * a2) / D;
  return Math.hypot(ux, uy);
}

function deriveTransverse(p1: Point, p2: Point, apex: Point, widthMm: number | null) {
  const chordLengthPx = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const sagittaPx = pointToLineDist(apex, p1, p2);
  const arcScore = chordLengthPx > 0 ? sagittaPx / chordLengthPx : 0;
  const circleR = circumscribedCircleR(p1, p2, apex);
  const icPxRaw = circleR ?? (sagittaPx > 0.1
    ? (chordLengthPx * chordLengthPx + 4 * sagittaPx * sagittaPx) / (4 * sagittaPx)
    : Infinity);
  const icPx = Number.isFinite(icPxRaw) ? icPxRaw : null;

  let chordWidthMm: number | null = null;
  let sagittaMm: number | null = null;
  let icMm: number | null = null;
  if (widthMm !== null && chordLengthPx > 0) {
    const scale = widthMm / chordLengthPx;
    chordWidthMm = widthMm;
    sagittaMm = sagittaPx * scale;
    if (sagittaMm >= 0.1) {
      icMm = (widthMm * widthMm + 4 * sagittaMm * sagittaMm) / (4 * sagittaMm);
    }
  }
  return { chordLengthPx, sagittaPx, arcScore, icPx, chordWidthMm, sagittaMm, icMm };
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
    validationRunId: `phase2a-transverse-${SLUG}-v${RUN_VERSION}-${crypto.randomBytes(6).toString('hex')}`,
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
// Session selection — exact parity with export-participant.ts pickBest logic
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
            // icData fetched ONLY to count measured fingers. Values are never
            // printed, served, or persisted by this script (blinding).
            select: { id: true, version: true, pipelineVersion: true, icData: true, widthData: true },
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
    gp: { id: string; version: number; pipelineVersion: string; widthData: unknown } | null;
    icCount: number;
  };

  const candidates: Candidate[] = [];
  for (const client of clients) {
    for (const s of client.captureSessions) {
      const gp = s.geometryPackages[0] ?? null;
      const icMeasurements = (gp?.icData as any)?.icMeasurements ?? null;
      candidates.push({
        id: s.id,
        createdAt: s.createdAt,
        imageTypes: [...new Set(s.images.map(i => i.imageType))],
        gp: gp ? { id: gp.id, version: gp.version, pipelineVersion: gp.pipelineVersion, widthData: gp.widthData } : null,
        icCount: icMeasurements ? Object.keys(icMeasurements).length : 0,
      });
    }
  }

  if (candidates.length === 0) {
    console.error(`\n⛔  Client "${PARTICIPANT_NAME}" exists but has no CaptureSessions.\n`);
    process.exit(1);
  }

  // pickBest parity: fully-measured (10/10) wins outright; else most recent.
  const relevant = candidates.filter(c => c.imageTypes.includes('TRANSVERSE') && c.icCount > 0);
  if (relevant.length === 0) {
    console.error(
      `\n⛔  No TRANSVERSE session with any measured fingers found for "${PARTICIPANT_NAME}".` +
      `\n    A Phase 2A re-click run requires an original measured session to validate against.\n`,
    );
    process.exit(1);
  }
  const complete = relevant.filter(c => c.icCount === 10);
  const poolC = complete.length > 0 ? complete : relevant;
  const chosen = poolC.reduce((best, cur) => (cur.createdAt > best.createdAt ? cur : best));

  if (chosen.icCount < 10) {
    console.error(
      `\n⛔  Best TRANSVERSE session for "${PARTICIPANT_NAME}" is PARTIAL (${chosen.icCount}/10 measured).` +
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
  console.log(`\n══ HANDSY Phase 2A — blinded transverse re-click ══`);
  console.log(`   Participant: ${PARTICIPANT_NAME}\n`);

  const chosen = await resolveSession();

  // Fetch TRANSVERSE images for the chosen session (all fingers, both hands).
  const session = await prisma.captureSession.findUniqueOrThrow({
    where: { id: chosen.id },
    select: {
      id: true,
      createdAt: true,
      client: { select: { name: true } },
      images: {
        where: { imageType: 'TRANSVERSE' },
        orderBy: { sequenceNumber: 'asc' },
        select: { id: true, hand: true, finger: true, sequenceNumber: true, storageKey: true },
      },
    },
  });

  if (session.images.length === 0) {
    console.error(`\n⛔  Session ${session.id} has no TRANSVERSE images.\n`);
    process.exit(1);
  }

  // Top-down Wmax inputs (NOT transverse measurements) — server-side only.
  const chordMeasurements: Record<string, { width_mm: number }> =
    ((chosen.gp?.widthData as Record<string, unknown> | null)?.chordMeasurements as Record<string, { width_mm: number }>) ?? {};

  const images: ImageMeta[] = session.images.map(img => ({
    fingerKey: `${img.hand}_${img.finger}`,
    hand: img.hand as string,
    finger: img.finger as string,
    captureImageId: img.id,
    storageKey: img.storageKey,
    sequenceNumber: img.sequenceNumber,
    widthMm: chordMeasurements[`${img.hand}_${img.finger}`]?.width_mm ?? null,
  }));

  const expectedFingerKeys = images.map(i => i.fingerKey);

  // ── Session metadata (no measurement values) ──────────────────────────────
  console.log(`  Session         : ${session.id}  (created ${session.createdAt.toISOString()})`);
  console.log(`  Client          : ${session.client?.name}`);
  console.log(`  GeometryPackage : ${chosen.gp!.id}  v${chosen.gp!.version}  (${chosen.gp!.pipelineVersion})`);
  console.log(`  Original run    : ${chosen.icCount}/10 fingers measured  ✓ complete`);
  console.log(`  Transverse imgs : ${images.length}  (${expectedFingerKeys.join(', ')})`);
  const missingW = images.filter(i => i.widthMm === null).map(i => i.fingerKey);
  if (missingW.length > 0) {
    console.log(`  ⚠ No top-down Wmax for: ${missingW.join(', ')} — mm-space values will be null for these.`);
  }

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
    console.log(`    Next: npx tsx prisma/compare-transverse-validation.ts ${PARTICIPANT_NAME}\n`);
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
        // Blinded state: identity + progress only. No widthMm, no originals.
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
          p1: Point; p2: Point; apex: Point;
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
        if (!isPt(payload.p1) || !isPt(payload.p2) || !isPt(payload.apex)) return bad('p1, p2, apex must be finite {x,y} points');
        if (!Number.isInteger(payload.imageWidthPx) || !Number.isInteger(payload.imageHeightPx) || payload.imageWidthPx <= 0 || payload.imageHeightPx <= 0) {
          return bad('imageWidthPx/imageHeightPx must be positive integers');
        }

        const derived = deriveTransverse(payload.p1, payload.p2, payload.apex, meta.widthMm);

        const record: ReclickRecord = {
          fingerKey: payload.fingerKey,
          participant: PARTICIPANT_NAME,
          hand: meta.hand,
          finger: meta.finger,
          captureImageId: meta.captureImageId,
          storageKey: meta.storageKey,
          imageWidthPx: payload.imageWidthPx,
          imageHeightPx: payload.imageHeightPx,
          chordEndpointsPx: [payload.p1, payload.p2],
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
          console.log(`    Next    : npx tsx prisma/compare-transverse-validation.ts ${PARTICIPANT_NAME}\n`);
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
// Blinded UI — vanilla-JS port of TransverseCanvas (identical click rule,
// identical auto-apex detector, identical blur score). Shows NEW-click
// px diagnostics only; never displays originals, widthMm, or ARC values.
// ─────────────────────────────────────────────────────────────────────────────

const PAGE_HTML = /* html */ `<!doctype html>
<meta charset="utf-8">
<title>HANDSY Phase 2A — blinded transverse re-click</title>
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
  .pill.suggest { background:rgba(251,191,36,.15); border-color:rgba(251,191,36,.45); color:#fcd34d; }
  .pill.warn { background:rgba(245,158,11,.15); border-color:rgba(245,158,11,.4); color:#fbbf24; }
  canvas { max-width:100%; max-height:66vh; border-radius:6px; user-select:none; }
  .bar { display:flex; gap:.5rem; align-items:center; flex-wrap:wrap; }
  .bar .meta { font-size:.78rem; color:#6b7280; margin-right:auto; }
  button.b { padding:.4rem 1rem; font-size:.8rem; font-weight:600; border-radius:5px; border:none; background:#2563eb; color:#fff; cursor:pointer; }
  button.g { padding:.4rem .85rem; font-size:.8rem; border-radius:5px; border:1px solid #4b5563; background:transparent; color:#9ca3af; cursor:pointer; }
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
  <div class="bar" id="autobar" style="display:none">
    <div class="meta" id="autometa"></div>
    <button class="g" id="repick">Re-pick apex</button>
    <button class="b" id="acceptApex">Accept apex →</button>
  </div>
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
let phase = { step: 'idle' };
let attemptCount = 0;
let saving = false;
const cv = document.getElementById('cv');
const ctx2 = () => cv.getContext('2d');

// ── Geometry (parity with TransverseCanvas) ─────────────────────────────────
function pointToLineDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  if (dx === 0 && dy === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / Math.hypot(dx, dy);
}
function circumscribedCircle(P1, P2, P3) {
  const ax = P2.x - P1.x, ay = P2.y - P1.y, bx = P3.x - P1.x, by = P3.y - P1.y;
  const D = 2 * (ax * by - ay * bx);
  if (Math.abs(D) < 1e-8) return null;
  const a2 = ax*ax + ay*ay, b2 = bx*bx + by*by;
  const ux = (by * a2 - ay * b2) / D, uy = (ax * b2 - bx * a2) / D;
  return { r: Math.hypot(ux, uy) };
}
function buildPxResult(p1, p2, apex) {
  const chordPx = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const sagittaPx = pointToLineDist(apex, p1, p2);
  const arcScore = chordPx > 0 ? sagittaPx / chordPx : 0;
  const circle = circumscribedCircle(p1, p2, apex);
  const icPx = circle ? circle.r : (sagittaPx > 0.1 ? (chordPx*chordPx + 4*sagittaPx*sagittaPx) / (4*sagittaPx) : Infinity);
  return { chordPx, sagittaPx, arcScore, icPx };
}

// ── Auto-apex detector — exact port of TransverseCanvas.detectApex ─────────
function detectApex(canvas, p1, p2) {
  const chordPx = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  if (chordPx < 30) return null;
  const midX = (p1.x + p2.x) / 2, midY = (p1.y + p2.y) / 2;
  const cdx = (p2.x - p1.x) / chordPx, cdy = (p2.y - p1.y) / chordPx;
  const perps = [ { x: -cdy, y: cdx }, { x: cdy, y: -cdx } ];
  const minT = Math.max(4, chordPx * 0.03);
  const maxT = chordPx * 0.45;
  if (maxT <= minT) return null;
  const pad = 8;
  const x0 = Math.max(0, Math.floor(midX - maxT - pad));
  const y0 = Math.max(0, Math.floor(midY - maxT - pad));
  const x1 = Math.min(canvas.width - 1, Math.ceil(midX + maxT + pad));
  const y1 = Math.min(canvas.height - 1, Math.ceil(midY + maxT + pad));
  let imgData;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    imgData = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
  } catch { return null; }
  const iw = imgData.width, ih = imgData.height, px = imgData.data;
  function gray(gx, gy) {
    const lx = Math.round(gx) - x0, ly = Math.round(gy) - y0;
    if (lx < 0 || ly < 0 || lx >= iw || ly >= ih) return 0;
    const i = (ly * iw + lx) * 4;
    return 0.299 * px[i] + 0.587 * px[i+1] + 0.114 * px[i+2];
  }
  function sobel(gx, gy) {
    const gxv = -gray(gx-1,gy-1) + gray(gx+1,gy-1) - 2*gray(gx-1,gy) + 2*gray(gx+1,gy) - gray(gx-1,gy+1) + gray(gx+1,gy+1);
    const gyv = -gray(gx-1,gy-1) - 2*gray(gx,gy-1) - gray(gx+1,gy-1) + gray(gx-1,gy+1) + 2*gray(gx,gy+1) + gray(gx+1,gy+1);
    return Math.hypot(gxv, gyv);
  }
  const OFFS = [-5, -2, 0, 2, 5];
  function buildProfile(perp) {
    const profile = [];
    for (let t = minT; t <= maxT; t += 2) {
      const bx = midX + perp.x * t, by = midY + perp.y * t;
      let sum = 0;
      for (const off of OFFS) sum += sobel(bx + cdx * off, by + cdy * off);
      profile.push({ t, score: sum / OFFS.length });
    }
    return profile;
  }
  const profileA = buildProfile(perps[0]), profileB = buildProfile(perps[1]);
  const peakA = Math.max(...profileA.map(p => p.score));
  const peakB = Math.max(...profileB.map(p => p.score));
  if (peakA < 8 && peakB < 8) return null;
  const chosenProfile = peakA >= peakB ? profileA : profileB;
  const chosenPerp = peakA >= peakB ? perps[0] : perps[1];
  const peakScore = peakA >= peakB ? peakA : peakB;
  const peakT = chosenProfile.find(p => p.score === peakScore).t;
  const outerThreshold = peakScore * 0.28;
  let outerT = -1, outerScore = 0;
  for (const { t, score } of chosenProfile) {
    if (score > outerThreshold) { outerT = t; outerScore = score; }
  }
  if (outerT < 0) return null;
  const arcScore = outerT / chordPx, peakArcScore = peakT / chordPx;
  if (arcScore < 0.05 || arcScore > 0.42) return null;
  const proposedApex = { x: midX + chosenPerp.x * outerT, y: midY + chosenPerp.y * outerT };
  const fractionOfPeak = outerScore / peakScore;
  const confidence = (outerScore >= 12 && arcScore >= 0.05 && arcScore <= 0.30) ? 'high' : 'low';
  return {
    value: proposedApex,
    score: Math.round(outerScore * 10) / 10,
    confidence,
    method: 'PERP_BISECTOR_GRADIENT',
    extra: {
      arcScore: Math.round(arcScore * 1000) / 1000,
      peakArcScore: Math.round(peakArcScore * 1000) / 1000,
      peakScore: Math.round(peakScore * 10) / 10,
      fractionOfPeak: Math.round(fractionOfPeak * 100) / 100,
    },
  };
}

// ── Blur score — exact port of computeBlurScore ─────────────────────────────
function computeBlurScore(canvas, p1, p2) {
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const chordPx = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const midX = (p1.x + p2.x) / 2, midY = (p1.y + p2.y) / 2;
    const half = Math.max(50, chordPx * 0.6);
    const rx0 = Math.max(0, Math.floor(midX - half));
    const ry0 = Math.max(0, Math.floor(midY - half * 0.8));
    const rw = Math.min(canvas.width - rx0, Math.ceil(half * 2));
    const rh = Math.min(canvas.height - ry0, Math.ceil(half * 1.6));
    if (rw < 20 || rh < 20) return null;
    const { data, width } = ctx.getImageData(rx0, ry0, rw, rh);
    function g(x, y) { const i = (y * width + x) * 4; return 0.299*data[i] + 0.587*data[i+1] + 0.114*data[i+2]; }
    let sumSq = 0, n = 0;
    for (let y = 1; y < rh - 1; y += 2) {
      for (let x = 1; x < width - 1; x += 2) {
        const lap = 4*g(x,y) - g(x-1,y) - g(x+1,y) - g(x,y-1) - g(x,y+1);
        sumSq += lap * lap; n++;
      }
    }
    return n > 0 ? Math.round(sumSq / n) : null;
  } catch { return null; }
}

// ── Provenance builder — parity with buildPointProvenance ────────────────────
function buildApexProvenance(proposal, accepted, proposalAccepted, attempts) {
  if (!proposal) {
    return { computerProposal: null, founderValue: accepted, acceptedProposal: null, correctionMagnitude: null, attemptCount: attempts };
  }
  const dx = accepted.x - proposal.value.x, dy = accepted.y - proposal.value.y;
  return {
    computerProposal: proposal,
    founderValue: accepted,
    acceptedProposal: proposalAccepted,
    correctionMagnitude: Math.round(Math.hypot(dx, dy) * 10) / 10,
    attemptCount: attempts,
  };
}

// ── Drawing (parity with TransverseCanvas.redraw) ────────────────────────────
const COL = { chord:'#60a5fa', apex:'#34d399', suggest:'#fbbf24', ghost:'#6b7280', sag:'#f59e0b', arc:'#a78bfa' };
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
  function ring(p, color, label) {
    c.beginPath(); c.setLineDash([5,4]); c.arc(p.x, p.y, R*1.5, 0, Math.PI*2); c.strokeStyle = color; c.lineWidth = Math.max(2, LW*.9); c.globalAlpha = .9; c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
    c.beginPath(); c.arc(p.x, p.y, R*.45, 0, Math.PI*2); c.fillStyle = color; c.globalAlpha = .7; c.fill(); c.globalAlpha = 1;
    if (label) { c.font = 'bold ' + F + 'px system-ui'; c.fillStyle = color; c.globalAlpha = .9; c.fillText(label, p.x + R*1.8, p.y + F*.35); c.globalAlpha = 1; }
  }
  function line(a, b, color, dashed, alpha) {
    c.beginPath(); if (dashed) c.setLineDash([Math.round(LW*3), Math.round(LW*2)]);
    c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.strokeStyle = color; c.lineWidth = LW; c.globalAlpha = alpha == null ? .8 : alpha; c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
  }
  if (phase.step === 'idle') return;
  const p1 = phase.p1 || (phase.result && phase.result.p1) || null;
  const p2 = phase.p2 || (phase.result && phase.result.p2) || null;
  if (p1) dot(p1, COL.chord, 'P1');
  if (p1 && p2) { line(p1, p2, COL.chord, false); dot(p2, COL.chord, 'P2'); }
  if (phase.step === 'apex_manual' && phase.autoCandidate && phase.autoCandidate.confidence === 'low') {
    dot(phase.autoCandidate.value, COL.ghost);
    c.font = Math.round(F*.7) + 'px system-ui'; c.fillStyle = COL.ghost; c.globalAlpha = .7;
    c.fillText('auto?', phase.autoCandidate.value.x + R + 4, phase.autoCandidate.value.y + F*.3); c.globalAlpha = 1;
  }
  if (phase.step === 'apex_auto') {
    const mid = { x:(p1.x+p2.x)/2, y:(p1.y+p2.y)/2 };
    line(mid, phase.candidate.value, COL.sag, true);
    ring(phase.candidate.value, COL.suggest, 'apex?');
  }
  if (phase.step === 'done') {
    const r = phase.result;
    const mid = { x:(r.p1.x+r.p2.x)/2, y:(r.p1.y+r.p2.y)/2 };
    line(mid, r.apex, COL.sag, true);
    const qx = 2*r.apex.x - .5*(r.p1.x + r.p2.x), qy = 2*r.apex.y - .5*(r.p1.y + r.p2.y);
    c.beginPath(); c.moveTo(r.p1.x, r.p1.y); c.quadraticCurveTo(qx, qy, r.p2.x, r.p2.y);
    c.strokeStyle = COL.arc; c.lineWidth = LW; c.globalAlpha = .7; c.stroke(); c.globalAlpha = 1;
    dot(r.apex, COL.apex, 'apex');
    c.font = F + 'px monospace'; c.fillStyle = COL.chord;
    c.fillText('chord ' + r.px.chordPx.toFixed(0) + ' px', mid.x + 8, mid.y - 8);
    c.fillStyle = COL.sag;
    c.fillText('h ' + r.px.sagittaPx.toFixed(1) + ' px', (mid.x + r.apex.x)/2 + 8, (mid.y + r.apex.y)/2);
  }
}

// ── UI helpers ───────────────────────────────────────────────────────────────
function el(id) { return document.getElementById(id); }
function setPill(text, cls) {
  const p = el('pill');
  if (!text) { p.style.display = 'none'; return; }
  p.style.display = ''; p.textContent = text; p.className = 'pill' + (cls ? ' ' + cls : '');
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
function renderPhase() {
  el('autobar').style.display = phase.step === 'apex_auto' ? '' : 'none';
  el('donebar').style.display = phase.step === 'done' ? '' : 'none';
  el('diag').style.display = phase.step === 'done' ? '' : 'none';
  if (phase.step === 'idle') setPill('Step 1 — Click the left lateral edge (sidewall endpoint)');
  else if (phase.step === 'placed_p1') setPill('Step 2 — Click the right lateral edge (sidewall endpoint)');
  else if (phase.step === 'apex_auto') {
    const hi = phase.candidate.confidence === 'high';
    setPill(hi ? 'Auto-detected apex · Accept below or click anywhere to reposition' : 'Weak auto-detection · Accept if correct, click canvas to reposition, or Re-pick', hi ? 'suggest' : 'warn');
    el('autometa').innerHTML = 'outer arc ' + phase.candidate.extra.arcScore.toFixed(3) + ' · inner peak arc ' + phase.candidate.extra.peakArcScore.toFixed(3) + ' · <span style="color:' + (hi ? '#34d399' : '#f59e0b') + '">' + phase.candidate.confidence + ' confidence</span>';
  }
  else if (phase.step === 'apex_manual') setPill('Step 3 — Click the apex — highest visible point of the arc');
  else if (phase.step === 'done') {
    setPill(null);
    const r = phase.result;
    el('doneMeta').textContent = 'Review the overlay, then Confirm & Save (or Redo).';
    const rows = [
      ['P1 (left edge, px)', 'x=' + r.p1.x.toFixed(0) + '  y=' + r.p1.y.toFixed(0)],
      ['P2 (right edge, px)', 'x=' + r.p2.x.toFixed(0) + '  y=' + r.p2.y.toFixed(0)],
      ['Apex (px)', 'x=' + r.apex.x.toFixed(0) + '  y=' + r.apex.y.toFixed(0)],
      ['Chord px', r.px.chordPx.toFixed(2)],
      ['Sagitta px', r.px.sagittaPx.toFixed(2)],
      ['Arc score (h/W)', r.px.arcScore.toFixed(4)],
      ['IC px (circumscribed)', isFinite(r.px.icPx) ? r.px.icPx.toFixed(2) : '∞ (flat arc)'],
      ['Region blur score', r.blurScore === null ? '—' : String(r.blurScore)],
      ['Attempt count', String(attemptCount)],
    ];
    el('diag').innerHTML = '<div style="color:#4b5563;letter-spacing:.07em;text-transform:uppercase;font-size:.62rem;font-family:system-ui;margin-bottom:.4rem">Phase 2A re-click · ' + current.hand + ' ' + current.finger + ' · px-space only (mm derived at save, blinded)</div>' +
      rows.map(x => '<div><span class="lbl">' + x[0] + '</span>' + x[1] + '</div>').join('');
  }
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
    // Clear the stale per-finger phase and hide its action bars — otherwise
    // the last finger's "Confirm & Save" button lingers on the completion
    // screen and clicking it dereferences current.fingerKey on null.
    phase = { step: 'idle' };
    el('autobar').style.display = 'none';
    el('donebar').style.display = 'none';
    el('diag').style.display = 'none';
    el('title').textContent = 'All fingers complete';
    cv.style.display = 'none'; el('loading').style.display = 'none';
    setPill(null);
    el('allDone').style.display = '';
    el('allDone').textContent = '✓ All ' + STATE.fingers.length + ' fingers saved. Close this tab and run: npx tsx prisma/compare-transverse-validation.ts ' + STATE.participant;
    return;
  }
  current = next; phase = { step: 'idle' }; attemptCount = 0;
  renderNav();
  el('title').textContent = 'Transverse re-click — ' + current.hand + ' ' + current.finger;
  el('allDone').style.display = 'none';
  cv.style.display = 'none'; el('loading').style.display = '';
  img = new Image();
  img.onload = () => { el('loading').style.display = 'none'; cv.style.display = ''; renderPhase(); };
  img.onerror = () => { el('loading').textContent = '⛔ image failed to load — check the terminal'; };
  img.src = '/api/image?fingerKey=' + encodeURIComponent(current.fingerKey) + '&t=' + Date.now();
}
cv.addEventListener('click', e => {
  if (saving || !current || phase.step === 'done') return;
  const rect = cv.getBoundingClientRect();
  const pt = { x: (e.clientX - rect.left) * (cv.width / rect.width), y: (e.clientY - rect.top) * (cv.height / rect.height) };
  if (phase.step === 'apex_auto') { finish(pt, phase.candidate, false); return; }
  if (phase.step === 'idle') { attemptCount += 1; phase = { step: 'placed_p1', p1: pt }; renderPhase(); return; }
  if (phase.step === 'placed_p1') {
    const p1 = phase.p1, p2 = pt;
    // detector must read clean image pixels — redraw image only first
    const c = ctx2(); c.drawImage(img, 0, 0);
    const candidate = detectApex(cv, p1, p2);
    const blurScore = computeBlurScore(cv, p1, p2);
    phase = candidate
      ? { step: 'apex_auto', p1, p2, candidate, blurScore }
      : { step: 'apex_manual', p1, p2, autoCandidate: null, blurScore };
    renderPhase(); return;
  }
  if (phase.step === 'apex_manual') { finish(pt, phase.autoCandidate, false); }
});
function finish(apex, autoProposal, proposalAccepted) {
  const p1 = phase.p1, p2 = phase.p2, blurScore = phase.blurScore;
  const px = buildPxResult(p1, p2, apex);
  const provenance = buildApexProvenance(autoProposal, apex, proposalAccepted, attemptCount);
  phase = { step: 'done', result: { p1, p2, apex, px, blurScore, provenance } };
  renderPhase();
}
el('acceptApex').onclick = () => { if (phase.step === 'apex_auto') finish(phase.candidate.value, phase.candidate, true); };
el('repick').onclick = () => {
  if (phase.step !== 'apex_auto') return;
  phase = { step: 'apex_manual', p1: phase.p1, p2: phase.p2, autoCandidate: phase.candidate, blurScore: phase.blurScore };
  renderPhase();
};
el('redo').onclick = () => { if (phase.step === 'done') { phase = { step: 'idle' }; renderPhase(); } };
el('confirm').onclick = async () => {
  // Guard: no per-finger save may run once all fingers are complete
  // (current === null on the completion screen).
  if (phase.step !== 'done' || saving || !current) return;
  saving = true; el('confirm').textContent = 'Saving…';
  const r = phase.result;
  try {
    const res = await fetch('/api/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fingerKey: current.fingerKey,
        imageWidthPx: img.naturalWidth, imageHeightPx: img.naturalHeight,
        p1: r.p1, p2: r.p2, apex: r.apex,
        apexProvenance: r.provenance,
        regionBlurScore: r.blurScore,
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
