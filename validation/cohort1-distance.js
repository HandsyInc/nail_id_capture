/*
 * Cohort 1 phone-distance check — READ-ONLY.
 * Reads card homographies (h_matrix, stored as imageToCard) for top-down photos, reads each photo's
 * pixel size from storage, estimates phone-to-card distance, and reports how
 * much the fixed 269 mm assumption likely over/under-states nail width.
 * Writes nothing to the database or storage. Output: validation/cohort1_distance_check.csv
 * Run from the app folder:  node validation/cohort1-distance.js
 */
const path = require('path'), fs = require('fs');
const R = path.resolve(__dirname, '..');
for (const f of ['.env', '.env.local']) { const p = path.join(R, f); if (!fs.existsSync(p)) continue;
  for (const l of fs.readFileSync(p, 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } }
const { Client } = require(path.join(R, 'node_modules/pg'));
const { S3Client, GetObjectCommand } = require(path.join(R, 'node_modules/@aws-sdk/client-s3'));

const SINCE = process.argv[2] || '2026-10-21T20:00:00-04:00';   // Cohort 1 session start window
const D_ASSUMED = 269, H_MM = 25;                                  // app's fixed depth-correction constants
const LENS = 26 / 24;  // typical phone main camera: 26 mm-equiv focal over 24 mm-equiv short side (APPROXIMATION)
const CARD_AREA = 85.6 * 53.98;

function proj(H, x, y) { const w = H[2][0]*x + H[2][1]*y + H[2][2]; return [(H[0][0]*x + H[0][1]*y + H[0][2]) / w, (H[1][0]*x + H[1][1]*y + H[1][2]) / w]; }
function inv3(m) { const [a,b,c]=m[0],[d,e,f]=m[1],[g,h,i]=m[2]; const A=e*i-f*h,B=-(d*i-f*g),C=d*h-e*g; const det=a*A+b*B+c*C;
  return [[A/det,-(b*i-c*h)/det,(b*f-c*e)/det],[B/det,(a*i-c*g)/det,-(a*f-c*d)/det],[C/det,-(a*h-b*g)/det,(a*e-b*d)/det]]; }
function quadArea(P) { let a = 0; for (let i = 0; i < 4; i++) { const [x1, y1] = P[i], [x2, y2] = P[(i + 1) % 4]; a += x1*y2 - x2*y1; } return Math.abs(a) / 2; }
function asMatrix(h) { if (Array.isArray(h) && h.length === 9) return [h.slice(0,3), h.slice(3,6), h.slice(6,9)]; if (Array.isArray(h) && h.length === 3) return h; if (h && h.cardToImage) return asMatrix(h.cardToImage); return null; }
function dims(buf) { // JPEG SOF or PNG IHDR
  if (buf[0] === 0x89 && buf[1] === 0x50) return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  let i = 2; while (i < buf.length - 9) { if (buf[i] !== 0xFF) { i++; continue; } const m = buf[i+1];
    if ([0xC0,0xC1,0xC2,0xC3,0xC5,0xC6,0xC7,0xC9,0xCA,0xCB,0xCD,0xCE,0xCF].includes(m)) return [buf.readUInt16BE(i+7), buf.readUInt16BE(i+5)];
    i += 2 + buf.readUInt16BE(i+2); } return null; }

(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
  await db.query('BEGIN READ ONLY');
  const s3 = new S3Client({ region: 'auto', endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY } });

  const { rows: imgs } = await db.query(`
    select c.name, c.id as client_id, s.id as session_id, s."submittedAt", i.hand, i.finger, i."storageKey", i.h_matrix
    from "CaptureImage" i join "CaptureSession" s on s.id = i."sessionId" join "Client" c on c.id = s."clientId"
    where i."imageType" = 'TOP_DOWN' and s."submittedAt" >= $1 order by c.name, i.hand, i.finger`, [SINCE]);
  const { rows: snaps } = await db.query(`
    select distinct on ("clientId") "clientId", "fingerValues" from "CanonicalGeometrySnapshot"
    where "clientId" = any($1) order by "clientId", version desc`, [[...new Set(imgs.map(r => r.client_id))]]);
  await db.query('ROLLBACK'); await db.end();
  const wmax = Object.fromEntries(snaps.map(s => [s.clientId, s.fingerValues || {}]));

  const out = [['participant','hand','finger','image_px','card_share_of_width_%','est_distance_mm','width_overstated_%','Wmax_recorded_mm','Wmax_adjusted_mm','shift_mm']];
  const factorA = (D_ASSUMED - H_MM) / D_ASSUMED;
  for (const r of imgs) {
    const H = asMatrix(r.h_matrix); if (!H) { out.push([r.name, r.hand, r.finger, '', '', 'no card detected', '', '', '', '']); continue; }
    let wh = null;
    try { const o = await s3.send(new GetObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: r.storageKey, Range: 'bytes=0-262143' }));
          wh = dims(Buffer.from(await o.Body.transformToByteArray())); } catch (e) { wh = null; }
    if (!wh) { out.push([r.name, r.hand, r.finger, 'unreadable', '', '', '', '', '', '']); continue; }
    // Stored h_matrix is imageToCard (photo px -> card mm); invert to project card corners into the photo.
    // Area is unaffected by the known card-orientation swap (that map is area-preserving).
    const Hc = inv3(H);
    const P = [[0,0],[85.6,0],[85.6,53.98],[0,53.98]].map(([x,y]) => proj(Hc, x, y));
    const pxPerMm = Math.sqrt(quadArea(P) / CARD_AREA);
    const fPx = LENS * Math.min(wh[0], wh[1]);
    const D = fPx / pxPerMm;
    const factorD = (D - H_MM) / D;
    const over = factorA / factorD - 1;
    const hf = `${r.hand}_${r.finger}`; const fv = (wmax[r.client_id] || {})[hf] || {};
    const W = typeof fv.Wmax_mm === 'number' ? fv.Wmax_mm : null;
    const Wadj = W != null ? W / (1 + over) : null;
    out.push([r.name, r.hand, r.finger, `${wh[0]}x${wh[1]}`, (100 * 53.98 * pxPerMm / Math.min(wh[0], wh[1])).toFixed(0), D.toFixed(0), (100 * over).toFixed(1),
      W != null ? W.toFixed(2) : '', Wadj != null ? Wadj.toFixed(2) : '', W != null ? (W - Wadj).toFixed(2) : '']);
  }
  const csv = out.map(r => r.map(v => /[,"]/.test(String(v)) ? `"${String(v).replace(/"/g,'""')}"` : v).join(',')).join('\n');
  fs.writeFileSync(path.join(__dirname, 'cohort1_distance_check.csv'), csv);

  // Summary per person
  const by = {}; for (const r of out.slice(1)) { const d = Number(r[5]); if (!isFinite(d)) continue; (by[r[0]] ||= []).push([d, Number(r[6]), Number(r[9])]); }
  console.log(`\nTop-down photos submitted since ${SINCE}: ${imgs.length} from ${Object.keys(by).length} people\n`);
  console.log('participant            photos  median distance  width overstated  typical shift');
  for (const [n, v] of Object.entries(by)) { const med = a => { const s = [...a].sort((x,y)=>x-y); return s[Math.floor(s.length/2)]; };
    const sh = v.map(x => x[2]).filter(isFinite);
    console.log(`${n.padEnd(22)} ${String(v.length).padStart(6)}  ${String(med(v.map(x=>x[0]))+' mm').padStart(15)}  ${(med(v.map(x=>x[1])).toFixed(1)+'%').padStart(16)}  ${sh.length ? (med(sh).toFixed(2)+' mm').padStart(13) : '            —'}`); }
  console.log('\nAssumes a typical phone main lens (≈26 mm equivalent). Positive = nail measured wider than it is.');
  console.log('Full detail: validation/cohort1_distance_check.csv  (nothing in the database or storage was changed)\n');
})().catch(e => { console.error('Stopped:', e.code || '', String(e.message).replace(/postgres(ql)?:\/\/\S+/g, '[url]')); process.exit(1); });
