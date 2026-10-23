/*
 * Compare locked sizes vs distance-corrected sizes for ONE participant. READ-ONLY.
 * Reads the latest snapshot + locked predictions, runs the frozen engine locally
 * (via engine-runner/run_engine.py, unmodified) on (a) the snapshot as approved and
 * (b) Wmax_mm and L_mm divided by validation/Cohort1_width_corrections.csv.
 * Writes NOTHING to the database. Usage: node validation/compare-corrected.js "Jami Tough"
 */
const path = require('path'), fs = require('fs'), { spawnSync } = require('child_process');
const R = path.resolve(__dirname, '..');
for (const f of ['.env', '.env.local']) { const p = path.join(R, f); if (!fs.existsSync(p)) continue;
  for (const l of fs.readFileSync(p, 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } }
const { Client } = require(path.join(R, 'node_modules/pg'));
const NAME = process.argv[2] || 'Jami Tough';
const ENGINE = process.env.ENGINE_SCRIPT_PATH || '/Users/staceywelton/Desktop/Engine Beta v1.0 - Frozen Prospective Pipeline/engine_beta_v1_decision_spec.py';
const HF = ['LEFT_THUMB','LEFT_INDEX','LEFT_MIDDLE','LEFT_RING','LEFT_PINKY','RIGHT_THUMB','RIGHT_INDEX','RIGHT_MIDDLE','RIGHT_RING','RIGHT_PINKY'];
const val = x => (x && typeof x === 'object' && 'value' in x) ? x.value : x;

function label(r) { // same rules as lib/try-these.ts buildTryTheseFinger
  if (!r || r.excluded) return 'excluded';
  if (r.reason_code === 'MEASUREMENT_TIE' && r.tied_candidates) return `${r.tied_candidates.Natural.construction} ${r.tied_candidates.Natural.size} / ${r.tied_candidates.Sculpted.construction} ${r.tied_candidates.Sculpted.size}`;
  if (r.recommendation === 'ARTIST_CONFIRM' || !r.recommended_size) return 'needs review';
  return `${r.recommendation} ${r.recommended_size}`;
}
function runEngine(shape, fv, excluded) {
  const p = spawnSync('python3', [path.join(R, 'engine-runner/run_engine.py')], { input: JSON.stringify({ participantKey: 'HANDSY_COMPARE', enginePath: ENGINE, shape, fingerValues: fv, excludedFingers: excluded }), encoding: 'utf8', maxBuffer: 1 << 26 });
  if (p.status !== 0) throw new Error('engine failed: ' + (p.stderr || '').slice(-600));
  return JSON.parse(p.stdout).results;
}

(async () => {
  if (!fs.existsSync(ENGINE)) throw new Error('engine file not found at ' + ENGINE);
  const corr = {}; for (const l of fs.readFileSync(path.join(__dirname, 'Cohort1_width_corrections.csv'), 'utf8').split('\n').slice(1)) {
    const c = l.split(','); if (c[0] === NAME && !isNaN(parseFloat(c[4]))) corr[`${c[1].toUpperCase()}_${c[2].toUpperCase()}`] = parseFloat(c[4]); }
  const db = new Client({ connectionString: process.env.DATABASE_URL }); await db.connect(); await db.query('BEGIN READ ONLY');
  const { rows: cl } = await db.query(`select id, name from "Client" where name ilike $1`, [NAME]);
  if (!cl.length) throw new Error('no client named ' + NAME);
  const ids = cl.map(c => c.id);
  const { rows: snaps } = await db.query(`select id, "clientId", version, status, "fingerValues" from "CanonicalGeometrySnapshot" where "clientId" = any($1) order by version desc`, [ids]);
  const { rows: lps } = await db.query(`select id, "snapshotId", shape, results, "runAt" from "LockedPrediction" where "clientId" = any($1) order by "runAt" desc`, [ids]);
  await db.query('ROLLBACK'); await db.end();
  if (!snaps.length) throw new Error('no measurement snapshot yet for ' + NAME);
  const snap = snaps.find(s => s.status === 'APPROVED') || snaps[0];
  console.log(`\n${NAME}: snapshot v${snap.version} (${snap.status}), ${lps.length} locked prediction(s)\n`);

  const fv = {}, fvC = {}, excluded = [];
  for (const hf of HF) { const v = snap.fingerValues[hf];
    if (!v || v.excluded || val(v.Wmax_mm) == null || val(v.L_mm) == null) { excluded.push(hf); continue; }
    const e = { L_mm: +val(v.L_mm), Wmax_mm: +val(v.Wmax_mm), W25: +val(v.W25), W50: +val(v.W50), W75: +val(v.W75), W100: +val(v.W100), h_c: val(v.h_c) == null ? null : +val(v.h_c) };
    fv[hf] = e; const d = corr[hf] || 1; fvC[hf] = { ...e, Wmax_mm: +(e.Wmax_mm / d).toFixed(2), L_mm: +(e.L_mm / d).toFixed(2) }; }

  for (const shape of ['Almond', 'Coffin', 'Stiletto']) {
    const locked = lps.find(l => l.snapshotId === snap.id && l.shape === shape.toUpperCase()) || lps.find(l => l.shape === shape.toUpperCase());
    const a = runEngine(shape, fv, excluded), b = runEngine(shape, fvC, excluded);
    console.log(`── ${shape} ──`);
    console.log('finger         Wmax now→corrected   locked (sent)           rerun as-is             corrected');
    for (const hf of HF) {
      const L = locked ? label(locked.results[hf]) : '(none)', A = label(a[hf]), B = label(b[hf]);
      const w = fv[hf] ? `${fv[hf].Wmax_mm.toFixed(2)}→${fvC[hf].Wmax_mm.toFixed(2)}` : '—';
      console.log(`${hf.padEnd(14)} ${w.padEnd(20)} ${L.padEnd(23)} ${A.padEnd(23)} ${B}${A !== B ? '   ◀ changes' : ''}`);
    }
    console.log('');
  }
  console.log('Nothing was written to the database. "rerun as-is" should match "locked" — if not, tell Claude.\n');
})().catch(e => { console.error('Stopped:', String(e.message).replace(/postgres(ql)?:\/\/\S+/g, '[url]')); process.exit(1); });
