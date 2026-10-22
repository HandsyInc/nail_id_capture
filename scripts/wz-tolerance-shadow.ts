/**
 * S5 — W(z) coverage-tolerance SHADOW simulation.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/wz-tolerance-shadow.ts
 *   WZ_COVERAGE_TOLERANCE_MM=0.5 npx tsx --tsconfig tsconfig.json scripts/wz-tolerance-shadow.ts
 *   npx tsx --tsconfig tsconfig.json scripts/wz-tolerance-shadow.ts Kiva Lily Samantha
 *
 * ── What this does, and deliberately does not do ─────────────────────────
 *
 * The frozen engine is NEVER loaded, imported, executed or touched. This
 * reads the pathway arrays the engine ALREADY emitted and stored verbatim on
 * each LockedPrediction, and re-classifies them under the provisional rule.
 * There is therefore no possibility of altering a prediction, and no need
 * for the engine file or the product cards to be present.
 *
 * Strictly read-only: findMany only. Writes nothing, ever.
 *
 * ── The provisional rule ─────────────────────────────────────────────────
 *
 *   Wmax logic                      unchanged, no tolerance (untouched here)
 *   taper stations W25..W100:
 *     margin >= 0                   PASS
 *     -TOL <= margin < 0            PASS_WITH_WZ_TOLERANCE
 *     margin < -TOL                 FAIL
 *
 * TOL = WZ_COVERAGE_TOLERANCE_MM, default 1.0 mm.
 *
 * ── The assumption this rests on, which it CHECKS rather than assumes ────
 *
 * Applying the rule to `min_margin` is only valid if `viable` is in fact
 * governed by `min_margin >= 0`. If viability also encodes a non-coverage
 * rule (a curvature or surplus gate), re-classifying on margin alone would
 * silently produce a wrong simulation — the worst possible outcome for a
 * study meant to inform a product decision.
 *
 * So STEP 1 derives the relationship empirically from every stored candidate
 * and reports the agreement rate. If it does not hold, the script says so
 * and refuses to present the shadow results as meaningful.
 *
 * ── What it will NOT claim ───────────────────────────────────────────────
 *
 * Final winner selection uses the frozen engine's own `curv_key` ordering,
 * which is not reproducible from stored data. This reports which candidates
 * CHANGE VIABILITY and whether a smaller tip becomes available — it does not
 * fabricate a new recommendation. Where the outcome depends on curv_key, it
 * says so explicitly.
 */

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { existsSync, readFileSync } from 'fs';
import path from 'path';

// ── env loading (same approach as scripts/diagnose-try-these.ts) ────────────
const REPO_ROOT = path.resolve(__dirname, '..');
function loadEnvFile(rel: string): void {
  const full = path.join(REPO_ROOT, rel);
  if (!existsSync(full)) return;
  for (const raw of readFileSync(full, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const w = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eq = w.indexOf('=');
    if (eq <= 0) continue;
    const k = w.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    let v = w.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (process.env[k] === undefined) process.env[k] = v;
  }
}
loadEnvFile('.env.local');
loadEnvFile('.env');

const TOL = Number(process.env.WZ_COVERAGE_TOLERANCE_MM ?? '1.0');
const NAMES = process.argv.slice(2).length ? process.argv.slice(2) : ['Kiva', 'Lily', 'Samantha'];

type Pathway = {
  construction: 'Natural' | 'Sculpted';
  size: string;
  neighbourhood: string;
  band: string;
  min_margin: number;
  W100_margin: number;
  z_star: number;
  hcT: number;
  surplus: number | null;
  viable: boolean;
};

type FingerResult = {
  excluded?: boolean;
  recommendation?: string;
  recommended_size?: string | null;
  reason_code?: string;
  natural_pathways?: Pathway[];
  sculpted_pathways?: Pathway[];
};

type Verdict = 'PASS' | 'PASS_WITH_WZ_TOLERANCE' | 'FAIL';

/** The provisional rule. Wmax is not involved — this is taper coverage only. */
function classify(minMargin: number, tol: number): Verdict {
  if (minMargin >= 0) return 'PASS';
  if (minMargin >= -tol) return 'PASS_WITH_WZ_TOLERANCE';
  return 'FAIL';
}

/**
 * Size ordering. In this ladder a HIGHER number is a NARROWER tip
 * (e.g. Almond N7 Wmax 7.97 mm vs N8 7.15 mm), so "next smaller physical
 * tip" means the next size number UP. Derived from the string rather than
 * assumed globally; anything unparseable is reported rather than guessed.
 */
function sizeRank(size: string): number | null {
  const m = size.match(/(\d+)/);
  return m ? Number(m[1]) : null;
}
function isSmallerTip(candidate: string, current: string): boolean | null {
  const a = sizeRank(candidate);
  const b = sizeRank(current);
  if (a === null || b === null) return null;
  return a > b;
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

async function main() {
  console.log(`\nW(z) coverage-tolerance shadow — TOL = ${TOL.toFixed(2)} mm`);
  console.log(`Participants: ${NAMES.join(', ')}`);
  console.log('Frozen engine NOT loaded. Reading stored pathways only.\n');

  const clients = await prisma.client.findMany({
    where: { OR: NAMES.map((n) => ({ name: { contains: n, mode: 'insensitive' as const } })) },
    select: { id: true, name: true },
  });

  if (clients.length === 0) {
    console.log('No matching clients.');
    return;
  }

  const preds = await prisma.lockedPrediction.findMany({
    where: { clientId: { in: clients.map((c) => c.id) } },
    orderBy: { runAt: 'desc' },
    select: { id: true, clientId: true, shape: true, runAt: true, results: true, snapshotId: true },
  });

  const nameById = new Map(clients.map((c) => [c.id, c.name]));

  // ── STEP 1: is `viable` actually governed by min_margin >= 0? ─────────────
  console.log('─'.repeat(78));
  console.log('STEP 1 — Does `viable` == (min_margin >= 0)?  (validating the premise)');
  console.log('─'.repeat(78));

  let agree = 0;
  let total = 0;
  const counterexamples: string[] = [];
  let w100Binding = 0;
  let marginSane = 0;

  for (const p of preds) {
    const results = (p.results ?? {}) as Record<string, FingerResult>;
    for (const [hf, r] of Object.entries(results)) {
      for (const path of [...(r.natural_pathways ?? []), ...(r.sculpted_pathways ?? [])]) {
        total++;
        const predicted = path.min_margin >= 0;
        if (predicted === path.viable) agree++;
        else if (counterexamples.length < 8) {
          counterexamples.push(
            `${nameById.get(p.clientId)} ${p.shape} ${hf} ${path.construction} ${path.size}: ` +
              `min_margin=${path.min_margin.toFixed(3)} viable=${path.viable}`,
          );
        }
        // min over stations must be <= the W100 station's own margin
        if (path.min_margin <= path.W100_margin + 1e-9) marginSane++;
        if (Math.abs(path.min_margin - path.W100_margin) < 1e-9) w100Binding++;
      }
    }
  }

  if (total === 0) {
    console.log('  No stored pathways found for these clients — nothing to simulate.');
    console.log('  (Locked predictions may predate pathway capture, or none exist yet.)\n');
    return;
  }

  const pct = (n: number) => `${((n / total) * 100).toFixed(1)}%`;
  console.log(`  candidates examined ................ ${total}`);
  console.log(`  viable == (min_margin >= 0) ........ ${agree} (${pct(agree)})`);
  console.log(`  min_margin <= W100_margin .......... ${marginSane} (${pct(marginSane)})`);
  console.log(`  W100 IS the binding station ........ ${w100Binding} (${pct(w100Binding)})`);

  const premiseHolds = agree === total;
  if (!premiseHolds) {
    console.log('\n  ⚠ PREMISE DOES NOT HOLD. `viable` is not governed by min_margin alone,');
    console.log('    so re-classifying on margin would misrepresent the engine. Counterexamples:');
    for (const c of counterexamples) console.log(`      ${c}`);
    console.log('\n  Shadow results below are printed for inspection but must NOT be');
    console.log('  treated as a faithful simulation until this is explained.\n');
  } else {
    console.log('\n  ✓ Premise holds on every stored candidate — margin-based re-classification');
    console.log('    reproduces the engine\'s own viability decision exactly.\n');
  }

  // ── STEP 2: apply the shadow rule ────────────────────────────────────────
  console.log('─'.repeat(78));
  console.log(`STEP 2 — Shadow re-classification at TOL = ${TOL.toFixed(2)} mm`);
  console.log('─'.repeat(78));

  type Change = {
    client: string;
    shape: string;
    hf: string;
    current: string | null;
    construction: string;
    size: string;
    minMargin: number;
    w100Margin: number;
    bindingIsW100: boolean;
    smallerTip: boolean | null;
    band: string;
  };

  const newlyViable: Change[] = [];
  let alreadyViable = 0;
  let stillFail = 0;

  for (const p of preds) {
    const results = (p.results ?? {}) as Record<string, FingerResult>;
    for (const [hf, r] of Object.entries(results)) {
      if (r.excluded) continue;
      const current = r.recommended_size ?? null;
      for (const path of [...(r.natural_pathways ?? []), ...(r.sculpted_pathways ?? [])]) {
        const verdict = classify(path.min_margin, TOL);
        if (verdict === 'PASS') {
          alreadyViable++;
          continue;
        }
        if (verdict === 'FAIL') {
          stillFail++;
          continue;
        }
        newlyViable.push({
          client: nameById.get(p.clientId) ?? '?',
          shape: p.shape,
          hf,
          current,
          construction: path.construction,
          size: path.size,
          minMargin: path.min_margin,
          w100Margin: path.W100_margin,
          bindingIsW100: Math.abs(path.min_margin - path.W100_margin) < 1e-9,
          smallerTip: current ? isSmallerTip(path.size, current) : null,
          band: path.band,
        });
      }
    }
  }

  console.log(`  already PASS (untouched by the rule) ... ${alreadyViable}`);
  console.log(`  newly PASS_WITH_WZ_TOLERANCE .......... ${newlyViable.length}`);
  console.log(`  still FAIL (margin < -${TOL.toFixed(2)}) ............ ${stillFail}\n`);

  if (newlyViable.length > 0) {
    console.log('  Candidates admitted by the tolerance:');
    console.log(
      '    client    shape     finger        constr    size   min_margin  W100  binding  smaller-tip?',
    );
    for (const c of newlyViable.sort((a, b) => a.minMargin - b.minMargin)) {
      console.log(
        `    ${c.client.padEnd(9)} ${c.shape.padEnd(9)} ${c.hf.padEnd(13)} ` +
          `${c.construction.padEnd(9)} ${c.size.padEnd(6)} ` +
          `${c.minMargin.toFixed(3).padStart(9)} ${c.w100Margin.toFixed(3).padStart(7)} ` +
          `${(c.bindingIsW100 ? 'W100' : 'other').padEnd(8)} ` +
          `${c.smallerTip === null ? '?' : c.smallerTip ? `YES (vs ${c.current})` : 'no'}`,
      );
    }
  }

  // ── STEP 3: what this can and cannot conclude ────────────────────────────
  console.log(`\n${'─'.repeat(78)}`);
  console.log('STEP 3 — What changes, and what needs the engine to decide');
  console.log('─'.repeat(78));

  const smallerAvailable = newlyViable.filter((c) => c.smallerTip === true);
  const byFinger = new Map<string, Change[]>();
  for (const c of smallerAvailable) {
    const k = `${c.client} · ${c.hf}`;
    byFinger.set(k, [...(byFinger.get(k) ?? []), c]);
  }

  console.log(`\n  Fingers where a SMALLER tip becomes admissible: ${byFinger.size}`);
  for (const [k, list] of [...byFinger.entries()].sort()) {
    const shapes = [...new Set(list.map((c) => c.shape))].join(', ');
    const sizes = [...new Set(list.map((c) => `${c.size}(${c.minMargin.toFixed(2)})`))].join(', ');
    console.log(`    ${k.padEnd(28)} ${shapes.padEnd(26)} -> ${sizes}`);
  }

  console.log('\n  NOT CONCLUDED HERE:');
  console.log('    Whether a newly-admissible size actually WINS depends on the frozen');
  console.log("    engine's own curv_key ordering over the viable pool, which is not");
  console.log('    reproducible from stored data. The rows above are candidates that');
  console.log('    become eligible — not predictions.');
  console.log('\n  REGRESSION RISK:');
  console.log('    No candidate that already passed is affected: the rule only ADMITS');
  console.log('    candidates, never removes them. A currently-good fit can therefore');
  console.log('    only change if a newly-admitted SMALLER size outranks it — every');
  console.log('    such finger is listed above and is exactly where to look for a');
  console.log('    regression.\n');

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('ERROR:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
