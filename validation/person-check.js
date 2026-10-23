/*
 * One-person capture check — READ-ONLY (database + storage are only read).
 * Usage:  node validation/person-check.js "April Kim"
 * Writes validation/person_check/<Name>/:
 *   1_top-down.jpg  top-down photos with the DETECTED card outline drawn in green
 *   2_curve.jpg     curve photos
 *   report.txt      sessions, the measurements the engine used, card scale +
 *                   estimated phone distance per photo, and the engine's
 *                   per-size margins for every shape that was run.
 */
const path = require('path'), fs = require('fs');
const R = path.resolve(__dirname, '..');
for (const f of ['.env', '.env.local']) { const p = path.join(R, f); if (!fs.existsSync(p)) continue;
  for (const l of fs.readFileSync(p, 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } }
const { Client } = require(path.join(R, 'node_modules/pg'));
const { S3Client, GetObjectCommand } = require(path.join(R, 'node_modules/@aws-sdk/client-s3'));
const sharp = require(path.join(R, 'node_modules/sharp'));
const NAME = process.argv[2]; if (!NAME) { console.log('Usage: node validation/person-check.js "First Last"'); process.exit(1); }
const ORDER = ['LEFT_THUMB','LEFT_INDEX','LEFT_MIDDLE','LEFT_RING','LEFT_PINKY','RIGHT_THUMB','RIGHT_INDEX','RIGHT_MIDDLE','RIGHT_RING','RIGHT_PINKY'];
const TILE = 900, LENS = 26 / 24, CARD = [[0,0],[85.6,0],[85.6,53.98],[0,53.98]];
function proj(H,x,y){const w=H[2][0]*x+H[2][1]*y+H[2][2];return[(H[0][0]*x+H[0][1]*y+H[0][2])/w,(H[1][0]*x+H[1][1]*y+H[1][2])/w];}
function inv3(m){const[a,b,c]=m[0],[d,e,f]=m[1],[g,h,i]=m[2];const A=e*i-f*h,B=-(d*i-f*g),C=d*h-e*g;const det=a*A+b*B+c*C;
  return[[A/det,-(b*i-c*h)/det,(b*f-c*e)/det],[B/det,(a*i-c*g)/det,-(a*f-c*d)/det],[C/det,-(a*h-b*g)/det,(a*e-b*d)/det]];}
function asM(h){if(Array.isArray(h)&&h.length===9)return[h.slice(0,3),h.slice(3,6),h.slice(6,9)];if(Array.isArray(h)&&h.length===3)return h;if(h&&h.imageToCard)return asM(h.imageToCard);if(h&&h.matrix)return asM(h.matrix);return null;}
function area(P){let a=0;for(let i=0;i<4;i++){const[x1,y1]=P[i],[x2,y2]=P[(i+1)%4];a+=x1*y2-x2*y1;}return Math.abs(a)/2;}
const d = (a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const f2 = v => { if (v && typeof v==='object' && 'value' in v) v = v.value; return v==null ? '—' : (typeof v==='number' ? v.toFixed(2) : String(v)); };

(async () => {
  const OUT = path.join(__dirname, 'person_check', NAME.replace(/[^A-Za-z0-9]+/g,'_')); fs.mkdirSync(OUT, { recursive: true });
  const db = new Client({ connectionString: process.env.DATABASE_URL }); await db.connect(); await db.query('BEGIN READ ONLY');
  const s3 = new S3Client({ region:'auto', endpoint:`https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, credentials:{ accessKeyId:process.env.R2_ACCESS_KEY_ID, secretAccessKey:process.env.R2_SECRET_ACCESS_KEY } });
  const L = []; const say = s => { L.push(s); };
  const { rows: clients } = await db.query(`select id, name from "Client" where name ilike $1`, [`%${NAME}%`]);
  if (!clients.length) throw new Error('No client matching ' + NAME);
  for (const c of clients) {
    say(`=== ${c.name} (${c.id})`);
    const { rows: sess } = await db.query(`select id, "submittedAt", "createdAt", status from "CaptureSession" where "clientId"=$1 order by "createdAt"`, [c.id]);
    sess.forEach(s => say(`session ${s.id}  created ${s.createdAt.toISOString()}  submitted ${s.submittedAt ? s.submittedAt.toISOString() : '—'}  ${s.status}`));
    const { rows: snaps } = await db.query(`select id, version, "isCurrent", status, "captureSessionId", "fingerValues", "createdAt" from "CanonicalGeometrySnapshot" where "clientId"=$1 order by version`, [c.id]);
    snaps.forEach(s => say(`snapshot v${s.version} ${s.status}${s.isCurrent?' CURRENT':''} from session ${s.captureSessionId || '—'}`));
    const snap = snaps.find(s => s.isCurrent) || snaps[snaps.length-1];
    const sessionId = (snap && snap.captureSessionId) || (sess.filter(s=>s.submittedAt).slice(-1)[0]||{}).id;
    say(`\nUsing session ${sessionId}\n\nMEASUREMENTS THE ENGINE USED (snapshot v${snap ? snap.version : '?'})`);
    say('finger         L_mm  Wmax   W25   W50   W75  W100   h_c');
    for (const hf of ORDER) { const v = (snap && snap.fingerValues || {})[hf] || {};
      say(`${hf.padEnd(13)} ${[v.L_mm,v.Wmax_mm,v.W25,v.W50,v.W75,v.W100,v.h_c].map(x=>f2(x).padStart(5)).join(' ')}`); }
    const { rows: imgs } = await db.query(`select hand, finger, "imageType", "storageKey", h_matrix, "chordMeasurement" from "CaptureImage" where "sessionId"=$1 and "imageType" in ('TOP_DOWN','TRANSVERSE')`, [sessionId]);
    say('\nCARD SCALE PER TOP-DOWN PHOTO (card long side vs short side in pixels; ID-1 card = 1.586)');
    say('finger         px/mm  long/short  est_distance_mm');
    for (const [type, suffix] of [['TOP_DOWN','1_top-down'],['TRANSVERSE','2_curve']]) {
      const list = imgs.filter(i=>i.imageType===type).sort((a,b)=>ORDER.indexOf(`${a.hand}_${a.finger}`)-ORDER.indexOf(`${b.hand}_${b.finger}`));
      const tiles = [];
      for (const i of list) {
        try {
          const o = await s3.send(new GetObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: i.storageKey }));
          let buf = Buffer.from(await o.Body.transformToByteArray());
          let img = sharp(buf); const meta = await img.metadata();
          let overlay = [];
          if (type === 'TOP_DOWN') {
            const H = asM(i.h_matrix);
            if (H) {
              const P = CARD.map(([x,y]) => proj(inv3(H), x, y));
              const ppm = Math.sqrt(area(P) / (85.6*53.98));
              const s1 = (d(P[0],P[1])+d(P[2],P[3]))/2, s2 = (d(P[1],P[2])+d(P[3],P[0]))/2;
              const fPx = LENS * Math.min(meta.width, meta.height);
              say(`${(i.hand+'_'+i.finger).padEnd(13)} ${ppm.toFixed(2).padStart(6)}  ${(Math.max(s1,s2)/Math.min(s1,s2)).toFixed(3).padStart(10)}  ${(fPx/ppm).toFixed(0).padStart(8)}`);
              const pts = P.map(p=>p.join(',')).join(' ');
              overlay.push({ input: Buffer.from(`<svg width="${meta.width}" height="${meta.height}"><polygon points="${pts}" fill="none" stroke="#00ff00" stroke-width="${Math.max(4, meta.width/200)}"/></svg>`), top:0, left:0 });
            } else say(`${(i.hand+'_'+i.finger).padEnd(13)} no card detected`);
          }
          const drawn = overlay.length ? await sharp(buf).composite(overlay).jpeg().toBuffer() : buf;
          tiles.push(await sharp(drawn).rotate(type==='TRANSVERSE'?180:0).resize(TILE, TILE, { fit:'contain', background:'#111' }).jpeg({ quality: 82 }).toBuffer());
        } catch (e) { say(`  could not load ${i.hand} ${i.finger} ${type}: ${e.message}`); }
      }
      if (tiles.length) await sharp({ create:{ width:5*TILE, height:Math.ceil(tiles.length/5)*TILE, channels:3, background:'#222' } })
        .composite(tiles.map((t,k)=>({ input:t, left:(k%5)*TILE, top:Math.floor(k/5)*TILE }))).jpeg({ quality:80 }).toFile(path.join(OUT, `${suffix}.jpg`));
    }
    const { rows: preds } = await db.query(`select shape, results, "runAt" from "LockedPrediction" where "clientId"=$1 order by "runAt"`, [c.id]);
    say('\nENGINE PATHWAYS (every size the engine scored; margin = product minus nail, mm)');
    for (const p of preds) {
      say(`\n--- ${p.shape}  run ${p.runAt.toISOString()}`);
      for (const hf of ORDER) { const r = p.results[hf] || {};
        if (r.excluded) { say(`${hf}: excluded`); continue; }
        say(`${hf}: ${r.recommendation} ${r.recommended_size} (${r.reason_code})`);
        for (const q of [...(r.natural_pathways||[]), ...(r.sculpted_pathways||[])])
          say(`    ${q.construction.padEnd(8)} ${String(q.size).padEnd(4)} ${String(q.band).padEnd(10)} viable=${q.viable?'Y':'n'}  min_margin=${f2(q.min_margin)}  W100_margin=${f2(q.W100_margin)}  hcT=${f2(q.hcT)}`);
      }
    }
  }
  await db.query('ROLLBACK'); await db.end();
  fs.writeFileSync(path.join(OUT, 'report.txt'), L.join('\n'));
  console.log(`Done. Look in validation/person_check/ — nothing in the database or storage was changed.`);
})().catch(e => { console.error('Stopped:', String(e.message).replace(/postgres(ql)?:\/\/\S+/g,'[url]')); process.exit(1); });
