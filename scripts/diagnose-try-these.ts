/**
 * Isolates why a public /try-these page 500s: database layer, or page logic?
 *
 *   npx tsx --tsconfig tsconfig.json scripts/diagnose-try-these.ts try_6b662ed7-00b5-41eb-a5b8-94c35e1c59b7
 *   npx tsx --tsconfig tsconfig.json scripts/diagnose-try-these.ts set_a0768739-0391-4b1d-ab2c-29bd673047c5
 *
 * Runs the EXACT queries the two public pages run, then the exact transform
 * they apply, printing the real error and stack at whichever step fails.
 * Next.js replaces server exceptions with an opaque digest in production;
 * this does not.
 *
 * STRICTLY READ-ONLY. Only findUnique/findMany. It creates, updates, deletes
 * and expires nothing — no token is touched.
 *
 * ── Testing PRODUCTION's environment, not just yours ─────────────────────
 *
 * The pages work locally and fail on Vercel, so the difference is
 * environmental. To run this against exactly what production has:
 *
 *   npx vercel env pull .env.prod-check --environment=production
 *   DATABASE_URL="$(grep '^DATABASE_URL=' .env.prod-check | cut -d= -f2- | tr -d '"')" \
 *     npx tsx --tsconfig tsconfig.json scripts/diagnose-try-these.ts <token>
 *   rm .env.prod-check
 *
 * If it succeeds with your local URL and fails with production's, the fault
 * is the production DATABASE_URL — not the page code.
 */

import { existsSync, readFileSync } from "fs";
import path from "path";

import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

import { buildTryTheseSheet } from "@/lib/try-these";

// ── Environment loading ─────────────────────────────────────────────────────
//
// `next dev` loads .env.local automatically; a bare `tsx` run does not, so a
// fresh Terminal has no DATABASE_URL and this script exited before doing any
// work. It now loads the same files Next does, in the same precedence order.
//
// Parsed inline rather than with dotenv: dotenv is present only as a
// transitive dependency of prisma (it is not in package.json), and a
// diagnostic that stops working because someone else's dependency tree moved
// is worse than fifteen lines of parsing.
//
// Two rules that matter:
//   * an existing shell variable is NEVER overwritten, so
//     `DATABASE_URL=... npx tsx …` still tests production's URL;
//   * .env.local wins over .env, matching Next.js.

const REPO_ROOT = path.resolve(__dirname, "..");

/** Where each variable came from, for the report. */
const envSource = new Map<string, string>();

function loadEnvFile(relPath: string): void {
  const full = path.join(REPO_ROOT, relPath);
  if (!existsSync(full)) return;

  for (const rawLine of readFileSync(full, "utf8").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const withoutExport = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = withoutExport.indexOf("=");
    if (eq <= 0) continue;

    const key = withoutExport.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    // Everything after the FIRST '=' is the value — connection strings
    // contain '=' in their query string.
    let value = withoutExport.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length > 1) ||
      (value.startsWith("'") && value.endsWith("'") && value.length > 1)
    ) {
      value = value.slice(1, -1);
    }

    // Never clobber what the shell already set.
    if (process.env[key] !== undefined) continue;

    process.env[key] = value;
    envSource.set(key, relPath);
  }
}

const preexisting = process.env.DATABASE_URL !== undefined;
loadEnvFile(".env.local");
loadEnvFile(".env");

const DATABASE_URL_SOURCE = preexisting
  ? "shell environment (not overridden)"
  : (envSource.get("DATABASE_URL") ?? "not found in .env.local or .env");

const token = process.argv[2];

if (!token) {
  console.error(
    "Usage: npx tsx --tsconfig tsconfig.json scripts/diagnose-try-these.ts <try_... | set_...>",
  );
  process.exit(2);
}

function describeError(err: unknown): void {
  const e = err as { name?: string; code?: string; message?: string; stack?: string; meta?: unknown };
  console.log(`    name    : ${e?.name ?? "(none)"}`);
  console.log(`    code    : ${e?.code ?? "(none)"}`);
  console.log(`    message : ${e?.message ?? String(err)}`);
  if (e?.meta) console.log(`    meta    : ${JSON.stringify(e.meta)}`);
  if (e?.stack) {
    console.log("    stack   :");
    for (const line of String(e.stack).split("\n").slice(0, 12)) console.log(`      ${line}`);
  }
}

/** Host only — never print the password. */
function safeTarget(url: string | undefined): string {
  if (!url) return "(DATABASE_URL is UNSET)";
  try {
    const u = new URL(url);
    return `${u.hostname}${u.pathname} (user=${u.username || "?"}, sslmode=${u.searchParams.get("sslmode") ?? "unset"}, pooled=${u.hostname.includes("-pooler") ? "YES" : "no"})`;
  } catch {
    return "(DATABASE_URL is set but is not a parseable URL)";
  }
}

async function main() {
  console.log("\n── Environment ───────────────────────────────────────────");
  console.log(`  DATABASE_URL  : ${safeTarget(process.env.DATABASE_URL)}`);
  console.log(`  loaded from   : ${DATABASE_URL_SOURCE}`);
  console.log(`  NODE_ENV      : ${process.env.NODE_ENV ?? "(unset)"}`);

  if (!process.env.DATABASE_URL) {
    console.log(
      "\n  ✗ DATABASE_URL could not be found in the shell, .env.local or .env.\n" +
        "    Check that .env.local exists at the repo root and contains a\n" +
        "    DATABASE_URL= line. This is a local tooling problem, not the\n" +
        "    production fault being investigated.\n",
    );
    process.exitCode = 1;
    return;
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });

  // ── Step 1: can we connect and query at all? ────────────────────────────
  console.log("\n── Step 1: connectivity ──────────────────────────────────");
  try {
    await prisma.$queryRaw`SELECT 1`;
    console.log("  ✓ connected, SELECT 1 succeeded");
  } catch (err) {
    console.log("  ✗ CONNECTION FAILED — this alone explains the 500:");
    describeError(err);
    await prisma.$disconnect();
    process.exitCode = 1;
    return;
  }

  // ── Step 2: does the ValidationFeedback table have the expected columns? ─
  console.log("\n── Step 2: schema shape ──────────────────────────────────");
  try {
    const cols = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'ValidationFeedback'
      ORDER BY column_name
    `;
    const names = cols.map((c) => c.column_name);
    console.log(`  columns: ${names.join(", ") || "(table not found)"}`);
    for (const required of ["token", "bundleToken", "status", "expiresAt", "items"]) {
      console.log(`  ${names.includes(required) ? "✓" : "✗"} ${required}`);
    }
    if (!names.includes("bundleToken")) {
      console.log(
        "\n  ✗ bundleToken is MISSING from this database. Any query that selects or\n" +
          "    filters it throws — which is every /try-these page. The migration\n" +
          "    prisma/migrations/20260801120000_validation_feedback_bundle has not\n" +
          "    been applied HERE. (`npx prisma migrate deploy` applies it.)",
      );
    }
  } catch (err) {
    console.log("  ✗ could not read schema:");
    describeError(err);
  }

  // ── Step 3: the exact query the page runs ───────────────────────────────
  const isBundle = token.startsWith("set_");
  console.log(`\n── Step 3: page query (${isBundle ? "/try-these/set/[bundleToken]" : "/try-these/[token]"}) ──`);

  let rows: any[] = [];
  try {
    if (isBundle) {
      rows = await prisma.validationFeedback.findMany({
        where: { bundleToken: token },
        include: {
          client: { select: { name: true } },
          lockedPrediction: {
            select: {
              shape: true,
              results: true,
              resultLinks: { where: { revokedAt: null }, select: { token: true } },
            },
          },
        },
      });
    } else {
      const one = await prisma.validationFeedback.findUnique({
        where: { token },
        include: {
          client: true,
          lockedPrediction: { include: { resultLinks: { where: { revokedAt: null } } } },
        },
      });
      rows = one ? [one] : [];
    }
    console.log(`  ✓ query succeeded — ${rows.length} row(s)`);
    if (rows.length === 0) {
      console.log("    (0 rows means the page would call notFound() → a clean 404, not a 500)");
    }
  } catch (err) {
    console.log("  ✗ QUERY FAILED — this is the root cause:");
    describeError(err);
    await prisma.$disconnect();
    process.exitCode = 1;
    return;
  }

  // ── Step 4: the transform the page applies to the results JSON ──────────
  console.log("\n── Step 4: buildTryTheseSheet on the locked results ──────");
  for (const row of rows) {
    const shape = row.lockedPrediction?.shape;
    const label = shape === "ALMOND" ? "Almond" : shape === "COFFIN" ? "Coffin" : "Stiletto";
    try {
      const sheet = buildTryTheseSheet(
        row.client?.name ?? "(no client name)",
        label as "Almond" | "Coffin" | "Stiletto",
        row.lockedPrediction?.results as never,
      );
      const options = [...sheet.left, ...sheet.right].filter((f) => f.status.kind === "options");
      console.log(
        `  ✓ ${String(shape).padEnd(9)} ${options.length} finger(s) with options, ` +
          `${sheet.hasNeedsReview ? "some need review, " : ""}${sheet.hasExcluded ? "some excluded" : "none excluded"}`,
      );
    } catch (err) {
      console.log(`  ✗ TRANSFORM FAILED for ${shape} — this is the root cause:`);
      describeError(err);
      console.log(
        `    results JSON keys: ${Object.keys((row.lockedPrediction?.results as object) ?? {}).join(", ")}`,
      );
      process.exitCode = 1;
    }
  }

  // ── Step 5: fields the page dereferences without a guard ────────────────
  console.log("\n── Step 5: non-null assumptions the page makes ───────────");
  for (const row of rows) {
    const checks: [string, boolean][] = [
      ["client", Boolean(row.client)],
      ["client.name", typeof row.client?.name === "string"],
      ["lockedPrediction", Boolean(row.lockedPrediction)],
      ["lockedPrediction.results", row.lockedPrediction?.results != null],
      ["lockedPrediction.resultLinks", Array.isArray(row.lockedPrediction?.resultLinks)],
      ["expiresAt", row.expiresAt instanceof Date],
    ];
    const bad = checks.filter(([, okFlag]) => !okFlag).map(([n]) => n);
    console.log(
      `  ${bad.length === 0 ? "✓" : "✗"} ${String(row.lockedPrediction?.shape ?? "?").padEnd(9)}` +
        (bad.length ? `  NULL/missing: ${bad.join(", ")}` : "  all present"),
    );
  }

  console.log("\nIf every step above passed, the DB and data are fine and the fault is");
  console.log("in rendering — run `npm run dev` and open the URL for the component stack.\n");

  await prisma.$disconnect();
}

main().catch((err) => {
  console.log("\n✗ UNCAUGHT:");
  describeError(err);
  process.exitCode = 1;
});
