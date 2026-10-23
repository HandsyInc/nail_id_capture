/*
 * Option 2 sizes for Cohort 1 — reads the database READ-ONLY, runs the frozen
 * engine locally (unmodified, via engine-runner/run_engine.py), and writes ONE
 * file: lib/data/close-call-alternates.json (shipped with the next deploy).
 *
 * Option 1 is always the locked size. Option 2 depends on the person:
 *
 *   SCULPTED_TEST (Sezen): Option 2 = the engine's own best Sculpted size for
 *     that finger (same filter the engine uses for ties: viable -> CLEAR if any
 *     -> closest curvature via the engine's curv_key). Tests her report that she
 *     must wear Sculpted. If the lock is already Sculpted, falls back to the
 *     normal close-call rule.
 *
 *   CLOSE_SHOOTERS (phone held ~14-17 cm, like April): Option 2 = engine re-run
 *     with every Wmax_mm x NARROW_FACTOR (default 0.95), when that changes the
 *     size. Tests whether close-up photos inflate width. If it doesn't change
 *     the size, falls back to the normal close-call rule.
 *
 *   Everyone else (normal close-call rule): engine re-run with Wmax_mm +/- DELTA;
 *     if either changes the size, that size is Option 2 (minus preferred).
 *
 * Ties, needs-review and excluded fingers are left alone.
 * Usage:  node validation/close-call-alternates.js
 *         node validation/close-call-alternates.js 2026-10-21T20:00:00-04:00 0.15 0.95
 */
const path = require('path'), fs = require('fs'), { spawnSync } = require('child_process');
const R = path.resolve(__dirname, '..');
for (const f of ['.env', '.env.local']) { const p = path.join(R, f); if (!fs.existsSync(p)) continue;
  for (const l of fs.readFileSync(p, 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } }
const { Client } = require(path.join(R, 'node_modules/pg'));
const SINCE = process.argv[2] || '2026-10-21T20:00:00-04:00';
const DELTA = Number(process.argv[3] || 0.15);
const NARROW_FACTOR = Number(process.argv[4] || 0.95);
const CLOSE_SHOOTERS = ['maya desilva', 'jami tough', 'michelle holt', 'maisy ortega', 'rachael carr'];
const SCULPTED_TEST = ['sezen alpsoy'];   // Sezen also shot close; her Sculpted test takes priority
const ENGINE = process.env.ENGINE_SCRIPT_PATH || '/Users/staceywelton/Desktop/Engine Beta v1.0 - Frozen Prospective Pipeline/engine_beta_v1_decision_spec.py';
const HF = ['LEFT_THUMB','LEFT_INDEX','LEFT_MIDDLE','LEFT_RING','LEFT_PINKY','RIGHT_THUMB','RIGHT_INDEX','RIGHT_MIDDLE','RIGHT_RING','RIGHT_PINKY'];
const SHAPE = { ALMOND: 'Almond', COFFIN: 'Coffin', STILETTO: 'Stiletto' };
const val = x => (x && typeof x === 'object' && 'value' in x) ? x.value : x;
const single = r => (r && !r.excluded && r.reason_code !== 'MEASUREMENT_TIE' && r.recommendation !== 'ARTIST_CONFIRM' && r.recommended_size) ? `${r.recommendation} ${r.recommended_size}` : null;
const norm = s => s.trim().toLowerCase().replace(/\s+/g, ' ');

function runEngine(shape, fv, excluded) {
  const p = spawnSync('python3', [path.join(R, 'engine-runner/run_engine.py')], { input: JSON.stringify({ participantKey: 'HANDSY_CLOSECALL', enginePath: ENGINE, shape, fingerValues: fv, excludedFingers: excluded }), encoding: 'utf8', maxBuffer: 1 << 26 });
  if (p.status !== 0) throw new Error('engine failed: ' + (p.stderr || '').slice(-600));
  return JSON.parse(p.stdout).results;
}

// Best Sculpted pathway per finger, ranked by the frozen engine's own curv_key
// (loaded read-only from the frozen file; nothing is edited or re-implemented).
const PY_BEST_SCULPTED = `
import sys, json, importlib.util
spec = importlib.util.spec_from_file_location("frozen_engine_beta_v1", sys.argv[1])
eng = importlib.util.module_from_spec(spec); spec.loader.exec_module(eng)
out = {}
for hf, paths in json.load(sys.stdin).items():
    viable = [p for p in paths if p.get("viable")]
    if not viable: continue
    clear = [p for p in viable if p.get("band") == "CLEAR"]
    best = min(clear or viable, key=eng.curv_key)
    out[hf] = "Sculpted " + str(best["size"])
print(json.dumps(out))
`;
function bestSculpted(results) {
  const input = {}; for (const hf of HF) { const r = results[hf]; if (r && !r.excluded && r.sculpted_pathways) input[hf] = r.sculpted_pathways; }
  const p = spawnSync('python3', ['-c', PY_BEST_SCULPTED, ENGINE], { input: JSON.stringify(input), encoding: 'utf8', maxBuffer: 1 << 24 });
  if (p.status !== 0) throw new Error('best-Sculpted lookup failed: ' + (p.stderr || '').slice(-600));
  return JSON.parse(p.stdout);
}

(async () => {
  if (!fs.existsSync(ENGINE)) throw new Error('engine file not found at ' + ENGINE);
  const db = new Client({ connectionString: process.env.DATABASE_URL }); await db.connect(); await db.query('BEGIN READ ONLY');
  const { rows: clients } = await db.query(`select distinct c.id, c.name from "Client" c join "CaptureSession" s on s."clientId" = c.id where s."submittedAt" >= $1 order by c.name`, [SINCE]);
  const out = { generatedAt: new Date().toISOString(), deltaMm: DELTA, narrowFactor: NARROW_FACTOR, since: SINCE,
    rule: 'Option 1 is always the locked size. Option 2: Sculpted test (best Sculpted size) for SCULPTED_TEST; Wmax x narrowFactor for CLOSE_SHOOTERS; otherwise Wmax +/- deltaMm close call.', byLockedPrediction: {} };
  const summary = []; const seen = new Set();
  for (const c of clients) {
    const who = norm(c.name); seen.add(who);
    const mode = SCULPTED_TEST.includes(who) ? 'sculpted' : CLOSE_SHOOTERS.includes(who) ? 'narrow' : 'close';
    const { rows: snaps } = await db.query(`select id, version, "fingerValues" from "CanonicalGeometrySnapshot" where "clientId" = $1 and status = 'APPROVED' order by version desc limit 1`, [c.id]);
    if (!snaps.length) { summary.push(`${c.name.padEnd(20)} no approved measurements yet — skipped`); continue; }
    const snap = snaps[0];
    const { rows: lps } = await db.query(`select id, shape, results from "LockedPrediction" where "snapshotId" = $1 order by "runAt" desc`, [snap.id]);
    if (!lps.length) { summary.push(`${c.name.padEnd(20)} no locked sizes yet — skipped`); continue; }
    const newest = {}; for (const lp of lps) if (!newest[lp.shape]) newest[lp.shape] = lp;
    const fv = {}, excluded = [];
    for (const hf of HF) { const v = snap.fingerValues[hf];
      if (!v || v.excluded || val(v.Wmax_mm) == null || val(v.L_mm) == null) { excluded.push(hf); continue; }
      fv[hf] = { L_mm: +val(v.L_mm), Wmax_mm: +val(v.Wmax_mm), W25: +val(v.W25), W50: +val(v.W50), W75: +val(v.W75), W100: +val(v.W100), h_c: val(v.h_c) == null ? null : +val(v.h_c) }; }
    const nudge = d => Object.fromEntries(Object.entries(fv).map(([k, e]) => [k, { ...e, Wmax_mm: +(e.Wmax_mm + d).toFixed(3) }]));
    const scale = f => Object.fromEntries(Object.entries(fv).map(([k, e]) => [k, { ...e, Wmax_mm: +(e.Wmax_mm * f).toFixed(3) }]));
    const n = { sculpted: 0, narrow: 0, close: 0, sure: 0, mismatch: 0 };
    for (const lp of Object.values(newest)) {
      const shape = SHAPE[lp.shape];
      const base = runEngine(shape, fv, excluded), minus = runEngine(shape, nudge(-DELTA), excluded), plus = runEngine(shape, nudge(+DELTA), excluded);
      const narrow = mode === 'narrow' ? runEngine(shape, scale(NARROW_FACTOR), excluded) : null;
      const sculpt = mode === 'sculpted' ? bestSculpted(lp.results) : null;
      const alts = {};
      for (const hf of HF) {
        const locked = single(lp.results[hf]); if (!locked) continue;
        if (single(base[hf]) !== locked) { n.mismatch++; continue; }   // safety: only act where the rerun reproduces the lock
        let alt = null, kind = null;
        if (sculpt && sculpt[hf] && sculpt[hf] !== locked && !locked.startsWith('Sculpted')) { alt = sculpt[hf]; kind = 'sculpted'; }
        if (!alt && narrow) { const w = single(narrow[hf]); if (w && w !== locked) { alt = w; kind = 'narrow'; } }
        if (!alt) { const m = single(minus[hf]), p = single(plus[hf]); alt = (m && m !== locked) ? m : (p && p !== locked) ? p : null; if (alt) kind = 'close'; }
        if (alt) { alts[hf] = alt; n[kind]++; } else n.sure++;
      }
      if (Object.keys(alts).length) out.byLockedPrediction[lp.id] = alts;
    }
    const label = { sculpted: 'SCULPTED TEST', narrow: 'CLOSE SHOOTER', close: '' }[mode];
    summary.push(`${c.name.padEnd(20)} ${label.padEnd(14)} ${String(n.sure).padStart(3)} one size  ` +
      [n.sculpted && `${n.sculpted} Sculpted option`, n.narrow && `${n.narrow} narrower option`, n.close && `${n.close} close call`].filter(Boolean).join(', ') +
      (n.mismatch ? `   (${n.mismatch} skipped: rerun didn't match lock)` : ''));
  }
  await db.query('ROLLBACK'); await db.end();
  const missing = [...SCULPTED_TEST, ...CLOSE_SHOOTERS].filter(x => !seen.has(x));
  fs.writeFileSync(path.join(R, 'lib/data/close-call-alternates.json'), JSON.stringify(out, null, 2) + '\n');
  console.log(`\nOption 2 check (close call ±${DELTA} mm; close shooters x${NARROW_FACTOR}; counts are fingers across all styles)\n`);
  console.log(summary.join('\n'));
  if (missing.length) console.log(`\nNOTE: not found in this window, check spelling: ${missing.join(', ')}`);
  console.log(`\nWrote lib/data/close-call-alternates.json — nothing in the database was changed.`);
  console.log('These second sizes go live with the next deploy (npx vercel --prod).\n');
})().catch(e => { console.error('Stopped:', String(e.message).replace(/postgres(ql)?:\/\/\S+/g, '[url]')); process.exit(1); });
