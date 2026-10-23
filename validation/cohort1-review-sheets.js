/*
 * Cohort 1 photo review sheets — READ-ONLY (database + storage are only read).
 * For each person who submitted since the Cohort 1 start, takes their newest
 * submitted session and makes two labelled grids in validation/cohort1_review/:
 *   <Name>_1_top-down.jpg   (10 top-down photos)
 *   <Name>_2_curve.jpg      (curve / transverse photos, turned upright)
 * Side (longitudinal) photos are skipped: they don't feed the engine.
 * Usage:  node validation/cohort1-review-sheets.js            (everyone)
 *         node validation/cohort1-review-sheets.js "Nathia Martinez"
 */
const path = require('path'), fs = require('fs');
const R = path.resolve(__dirname, '..');
for (const f of ['.env', '.env.local']) { const p = path.join(R, f); if (!fs.existsSync(p)) continue;
  for (const l of fs.readFileSync(p, 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } }
const { Client } = require(path.join(R, 'node_modules/pg'));
const { S3Client, GetObjectCommand } = require(path.join(R, 'node_modules/@aws-sdk/client-s3'));
const sharp = require(path.join(R, 'node_modules/sharp'));
const SINCE = '2026-10-21T20:00:00-04:00';
const ONLY = process.argv[2] || null;
const OUT = path.join(__dirname, 'cohort1_review');
const ORDER = ['LEFT_THUMB','LEFT_INDEX','LEFT_MIDDLE','LEFT_RING','LEFT_PINKY','RIGHT_THUMB','RIGHT_INDEX','RIGHT_MIDDLE','RIGHT_RING','RIGHT_PINKY'];
const TILE = 720, LABEL = 56;

async function tile(buf, label, rotate) {
  let img = sharp(buf).rotate(rotate ? 180 : 0).resize(TILE, TILE, { fit: 'contain', background: '#111' });
  const svg = Buffer.from(`<svg width="${TILE}" height="${LABEL}"><rect width="100%" height="100%" fill="#000"/><text x="16" y="38" font-size="32" font-family="Arial" font-weight="bold" fill="#fff">${label}</text></svg>`);
  const body = await img.jpeg({ quality: 80 }).toBuffer();
  return sharp({ create: { width: TILE, height: TILE + LABEL, channels: 3, background: '#111' } })
    .composite([{ input: svg, top: 0, left: 0 }, { input: body, top: LABEL, left: 0 }]).jpeg({ quality: 80 }).toBuffer();
}
async function grid(tiles, file) {
  const cols = 5, rows = Math.ceil(tiles.length / cols);
  await sharp({ create: { width: cols * TILE, height: rows * (TILE + LABEL), channels: 3, background: '#222' } })
    .composite(tiles.map((t, i) => ({ input: t, left: (i % cols) * TILE, top: Math.floor(i / cols) * (TILE + LABEL) })))
    .jpeg({ quality: 78 }).toFile(file);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const db = new Client({ connectionString: process.env.DATABASE_URL }); await db.connect(); await db.query('BEGIN READ ONLY');
  const s3 = new S3Client({ region: 'auto', endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY } });
  const { rows: sessions } = await db.query(`
    select distinct on (c.id) c.name, s.id as session_id from "CaptureSession" s join "Client" c on c.id = s."clientId"
    where s."submittedAt" >= $1 ${ONLY ? 'and c.name ilike $2' : ''} order by c.id, s."submittedAt" desc`, ONLY ? [SINCE, ONLY] : [SINCE]);
  for (const s of sessions) {
    const { rows: imgs } = await db.query(`select hand, finger, "imageType", "storageKey" from "CaptureImage" where "sessionId" = $1 and "imageType" in ('TOP_DOWN','TRANSVERSE')`, [s.session_id]);
    for (const [type, suffix, rot] of [['TOP_DOWN', '1_top-down', false], ['TRANSVERSE', '2_curve', true]]) {
      const list = imgs.filter(i => i.imageType === type).sort((a, b) => ORDER.indexOf(`${a.hand}_${a.finger}`) - ORDER.indexOf(`${b.hand}_${b.finger}`));
      if (!list.length) continue;
      const tiles = [];
      for (const i of list) {
        try { const o = await s3.send(new GetObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: i.storageKey }));
              tiles.push(await tile(Buffer.from(await o.Body.transformToByteArray()), `${i.hand} ${i.finger}`.replace('_', ' '), rot)); }
        catch (e) { console.log(`  ${s.name}: could not load ${i.hand} ${i.finger} ${type}`); }
      }
      const file = path.join(OUT, `${s.name.replace(/[^A-Za-z0-9]+/g, '_')}_${suffix}.jpg`);
      await grid(tiles, file);
      console.log(`${s.name.padEnd(20)} ${suffix.padEnd(11)} ${tiles.length} photos`);
    }
  }
  await db.query('ROLLBACK'); await db.end();
  console.log(`\nSheets are in validation/cohort1_review/ — nothing in the database or storage was changed.\n`);
})().catch(e => { console.error('Stopped:', String(e.message).replace(/postgres(ql)?:\/\/\S+/g, '[url]')); process.exit(1); });
