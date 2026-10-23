/*
 * Cohort 1 combined Try These links — READ-ONLY. Lists, per participant, the live
 * combined link for their CURRENT approved measurements (the one the Locked
 * Predictions page shows), and flags anyone who still needs one generated.
 * Writes validation/cohort1_links.csv.   Usage: node validation/cohort1-links.js
 */
const path = require('path'), fs = require('fs');
const R = path.resolve(__dirname, '..');
for (const f of ['.env', '.env.local']) { const p = path.join(R, f); if (!fs.existsSync(p)) continue;
  for (const l of fs.readFileSync(p, 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } }
const { Client } = require(path.join(R, 'node_modules/pg'));
const SINCE = '2026-10-21T20:00:00-04:00';
const BASE = 'https://capture.gethandsy.com/try-these/set/';
const q = s => `"${String(s ?? '').replace(/"/g, '""')}"`;
(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL }); await db.connect(); await db.query('BEGIN READ ONLY');
  const { rows: clients } = await db.query(`select distinct c.id, c.name, c.email from "Client" c join "CaptureSession" s on s."clientId" = c.id where s."submittedAt" >= $1 order by c.name`, [SINCE]);
  const out = [['name', 'email', 'status', 'combined_link']];
  for (const c of clients) {
    const { rows: snaps } = await db.query(`select id from "CanonicalGeometrySnapshot" where "clientId" = $1 and status = 'APPROVED' order by version desc limit 1`, [c.id]);
    if (!snaps.length) { out.push([c.name, c.email, 'no approved measurements', '']); continue; }
    const { rows: lp } = await db.query(`select count(*)::int n from "LockedPrediction" where "snapshotId" = $1`, [snaps[0].id]);
    if (!lp[0].n) { out.push([c.name, c.email, 'no locked sizes', '']); continue; }
    const { rows: link } = await db.query(`
      select v."bundleToken" from "ValidationFeedback" v join "LockedPrediction" l on l.id = v."lockedPredictionId"
      where v."clientId" = $1 and v."bundleToken" is not null and v.status = 'PENDING' and v."expiresAt" > now() and l."snapshotId" = $2
      order by v."createdAt" desc limit 1`, [c.id, snaps[0].id]);
    out.push(link.length ? [c.name, c.email, 'ready', BASE + link[0].bundleToken] : [c.name, c.email, 'NEEDS LINK — click Generate on Locked Predictions', '']);
  }
  await db.query('ROLLBACK'); await db.end();
  fs.writeFileSync(path.join(__dirname, 'cohort1_links.csv'), out.map(r => r.map(q).join(',')).join('\n') + '\n');
  for (const r of out.slice(1)) console.log(`${String(r[0]).padEnd(24)} ${r[2]}`);
  console.log('\nWrote validation/cohort1_links.csv — nothing in the database was changed.');
})().catch(e => { console.error('Stopped:', String(e.message).replace(/postgres(ql)?:\/\/\S+/g, '[url]')); process.exit(1); });
