/**
 * prisma/export-geometry-package.ts   —   READ-ONLY GeometryPackage exporter
 * ===========================================================================
 * Exports ONE existing dev GeometryPackage that contains real
 * widthData.chordMeasurements AND icData.icMeasurements, as a test fixture for
 * the fresh-capture Contract A reader.
 *
 * GUARDRAILS (enforced by construction):
 *   - READ ONLY. Runs SELECT statements only. No INSERT/UPDATE/DELETE/DDL.
 *   - Emits the RAW widthData and icData exactly as stored — the reader takes
 *     Wmax_mm from widthData.chordMeasurements[HF].width_mm (authoritative),
 *     NEVER from icData.chordWidthMm.
 *   - The active public capture token (CaptureSession.captureLinkToken) is
 *     NEVER written raw — only a sha256 hash + prefix, so the fixture is safe
 *     to commit.
 *   - Does not touch the frozen engine, the HGL, or any frozen geometry asset.
 *
 * Session-join provenance (verified from app code):
 *   - The W(z) export's `sessionId` is a CaptureSession.id (same id space as
 *     GeometryPackage.captureSessionId); its per-finger `imageId`s are
 *     CaptureImage.id. A W(z) export corresponds to this package iff each of
 *     its imageIds resolves to CaptureImage.sessionId == captureSessionId
 *     (i.e. the same CaptureSession). This exporter emits the session's
 *     TOP_DOWN and TRANSVERSE CaptureImage ids so that correspondence can be
 *     proven rather than assumed.
 *
 * Usage:
 *   npx tsx prisma/export-geometry-package.ts [--participant <name>] [--session <captureSessionId>]
 *   (default: auto-pick the most complete current package, 10/10 width & IC)
 *
 * Output: prisma/fixtures/geometry_package_<participant>_<sessShort>.json
 */
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { config } from "dotenv";
import { Pool } from "pg";

config({ path: path.resolve(process.cwd(), ".env.local") });
config({ path: path.resolve(process.cwd(), ".env") });

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

const WANT_PARTICIPANT = arg("--participant");
const WANT_SESSION = arg("--session");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

// ── read-only guard: refuse to run anything that isn't a SELECT ──────────────
async function q(text: string, params: any[] = []) {
  const head = text.trim().slice(0, 6).toUpperCase();
  if (head !== "SELECT" && !text.trim().toUpperCase().startsWith("WITH")) {
    throw new Error("read-only exporter refused a non-SELECT statement");
  }
  return pool.query(text, params);
}

const numCount = (o: any, sub: string, field: string): number => {
  const m = o && o[sub];
  if (!m || typeof m !== "object") return 0;
  return Object.values(m).filter((v: any) => v && typeof v[field] === "number").length;
};

async function main() {
  // 1) candidate packages with width + IC completeness + participant
  const gps = await q(`
    SELECT gp.id, gp."handsyFitId", gp."captureSessionId", gp.version, gp."isCurrent",
           gp."pipelineVersion", gp."widthData", gp."icData", gp."createdAt",
           cs.type AS sess_type, cs.status AS sess_status, cl.name AS participant
    FROM "GeometryPackage" gp
    LEFT JOIN "CaptureSession" cs ON cs.id = gp."captureSessionId"
    LEFT JOIN "Client" cl ON cl.id = cs."clientId"
  `);

  let rows = gps.rows.map((r: any) => ({
    ...r,
    widthN: numCount(r.widthData, "chordMeasurements", "width_mm"),
    icN: numCount(r.icData, "icMeasurements", "arcScore"),
  }));

  if (WANT_PARTICIPANT) rows = rows.filter((r: any) => (r.participant || "").toLowerCase() === WANT_PARTICIPANT.toLowerCase());
  if (WANT_SESSION) rows = rows.filter((r: any) => r.captureSessionId === WANT_SESSION);

  // rank: both complete (10/10) first, then current, then most fingers, then newest
  rows.sort((a: any, b: any) => {
    const ab = (a.widthN >= 10 && a.icN >= 10) ? 1 : 0;
    const bb = (b.widthN >= 10 && b.icN >= 10) ? 1 : 0;
    if (ab !== bb) return bb - ab;
    if (!!a.isCurrent !== !!b.isCurrent) return (b.isCurrent ? 1 : 0) - (a.isCurrent ? 1 : 0);
    if (a.widthN + a.icN !== b.widthN + b.icN) return (b.widthN + b.icN) - (a.widthN + a.icN);
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });

  console.log("\n── GeometryPackage candidates (width/IC completeness) ──");
  for (const r of rows.slice(0, 12)) {
    console.log(`  ${(r.participant || "?").padEnd(10)} width=${r.widthN}/10 ic=${r.icN}/10 cur=${!!r.isCurrent} sess=${r.captureSessionId} gp=${r.id}`);
  }

  const best = rows[0];
  if (!best || best.widthN < 1 || best.icN < 1) {
    console.error("\nNo GeometryPackage with BOTH widthData.chordMeasurements and icData.icMeasurements was found. Nothing exported.");
    process.exit(2);
  }
  if (best.widthN < 10 || best.icN < 10) {
    console.warn(`\nWARNING: best candidate is partial (width=${best.widthN}/10, ic=${best.icN}/10). Exporting anyway; the reader will fail-clearly on missing fingers.`);
  }

  // 2) session context: image ids by type (for the W(z) provenance join) + token hash
  const imgs = await q(
    `SELECT id, "imageType", hand, finger, "sequenceNumber" FROM "CaptureImage" WHERE "sessionId" = $1 ORDER BY "sequenceNumber" ASC`,
    [best.captureSessionId]
  );
  const byType = (t: string) => imgs.rows.filter((i: any) => i.imageType === t).map((i: any) => ({ id: i.id, hand: i.hand, finger: i.finger }));

  const tok = await q(`SELECT "captureLinkToken" FROM "CaptureSession" WHERE id = $1`, [best.captureSessionId]);
  const rawToken: string | null = tok.rows[0]?.captureLinkToken ?? null;
  const tokenHash = rawToken
    ? { sha256: crypto.createHash("sha256").update(rawToken).digest("hex"), prefix: rawToken.slice(0, 4) + "…" }
    : null;

  const fixture = {
    _note: "READ-ONLY export. RAW widthData + icData as stored. Wmax_mm := widthData.chordMeasurements[HF].width_mm (authoritative); do NOT use icData.chordWidthMm.",
    exportedAt: new Date().toISOString(),
    participant: best.participant,
    geometryPackageId: best.id,
    handsyFitId: best.handsyFitId,
    captureSessionId: best.captureSessionId, // CaptureSession.id — join key for W(z) correspondence
    captureLinkToken_sha256: tokenHash,       // token REDACTED (hash only)
    captureSessionType: best.sess_type,
    version: best.version,
    isCurrent: best.isCurrent,
    pipelineVersion: best.pipelineVersion,
    completeness: { width_fingers: best.widthN, ic_fingers: best.icN },
    // RAW geometry — the reader consumes these directly
    widthData: best.widthData,
    icData: best.icData,
    // provenance for pairing a W(z) export (imageId -> CaptureImage.sessionId must == captureSessionId)
    sessionImages: {
      TOP_DOWN: byType("TOP_DOWN"),
      TRANSVERSE: byType("TRANSVERSE"),
      LONGITUDINAL: byType("LONGITUDINAL"),
    },
  };

  const outDir = path.resolve(process.cwd(), "prisma", "fixtures");
  fs.mkdirSync(outDir, { recursive: true });
  const short = String(best.captureSessionId).slice(-6);
  const outPath = path.join(outDir, `geometry_package_${String(best.participant || "unknown").toLowerCase()}_${short}.json`);
  fs.writeFileSync(outPath, JSON.stringify(fixture, null, 2));

  console.log(`\n✓ Exported: ${outPath}`);
  console.log(`  participant=${best.participant} width=${best.widthN}/10 ic=${best.icN}/10 captureSessionId=${best.captureSessionId}`);
  console.log(`  token: REDACTED (sha256 ${tokenHash?.sha256.slice(0, 12)}…)`);
  console.log(`\nW(z) pairing check: a wz-session export corresponds to this package iff its sessionId == ${best.captureSessionId}`);
  console.log(`  (equivalently, each wz imageId resolves to CaptureImage.sessionId == ${best.captureSessionId}).`);
  console.log(`  If no wz export has that sessionId, the width/IC package and the W(z) profile are from DIFFERENT sessions — do not combine them.`);
}

main()
  .catch((e) => { console.error("EXPORT ERROR:", e.message); process.exit(1); })
  .finally(async () => { await pool.end(); });
