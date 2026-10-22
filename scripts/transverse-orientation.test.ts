/**
 * Transverse display-orientation verification.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/transverse-orientation.test.ts
 *
 * Two things are checked, because the bug had two halves:
 *
 *   A. The coordinate conversion. A 180° display rotation must not move any
 *      stored measurement coordinate. If toImagePoint were wrong, clicks
 *      would land in mirrored positions and every chord/apex would be saved
 *      against the wrong pixels — a silent, plausible-looking corruption.
 *
 *   B. The EXIF assumption. The whole display-rotation approach depends on
 *      stored captures carrying NO EXIF orientation flag: a browser applies
 *      EXIF to an <img> before any CSS transform, so a capture that still
 *      had Orientation=3 would be rotated twice and come out upside down
 *      again. This builds a real EXIF-rotated JPEG with sharp and confirms
 *      that baking-then-stripping (what normalizeImageForUpload does at
 *      capture time) leaves no flag behind and produces the same pixels as
 *      an explicit 180° rotation.
 *
 * No database, no R2, no network.
 */

import sharp from 'sharp';

import {
  displayRotationFor,
  displayTransformFor,
  labelAnchor,
  toDisplayPoint,
  toImagePoint,
} from '@/lib/measure/image-orientation';

let failures = 0;
let checks = 0;

function ok(label: string, condition: boolean, detail = ''): void {
  checks++;
  if (condition) console.log(`  [PASS] ${label}${detail ? `  ${detail}` : ''}`);
  else {
    failures++;
    console.error(`  [FAIL] ${label}${detail ? `  ${detail}` : ''}`);
  }
}

// ---------------------------------------------------------------------------
console.log('\nA. Display rotation policy');
// ---------------------------------------------------------------------------

ok('TRANSVERSE is uprighted 180°', displayRotationFor('TRANSVERSE') === 180);
ok('LONGITUDINAL is uprighted 180°', displayRotationFor('LONGITUDINAL') === 180);
ok('TOP_DOWN is left alone', displayRotationFor('TOP_DOWN') === 0);
ok('unknown/null types are left alone', displayRotationFor(null) === 0);
ok(
  'TOP_DOWN emits no CSS transform',
  displayTransformFor('TOP_DOWN') === undefined,
);
ok(
  'TRANSVERSE emits rotate(180deg)',
  displayTransformFor('TRANSVERSE') === 'rotate(180deg)',
);

// ---------------------------------------------------------------------------
console.log('\nB. Click coordinates stay in original image space');
// ---------------------------------------------------------------------------

{
  const W = 3024;
  const H = 4032;

  // Clicking the visual top-left of an uprighted image must resolve to the
  // bottom-right of the stored bytes, because the bytes are upside down.
  const topLeftClick = toImagePoint({ x: 0, y: 0 }, W, H, 180);
  ok(
    'display top-left → original bottom-right',
    topLeftClick.x === W && topLeftClick.y === H,
    `got=(${topLeftClick.x}, ${topLeftClick.y})`,
  );

  const centreClick = toImagePoint({ x: W / 2, y: H / 2 }, W, H, 180);
  ok(
    'centre is a fixed point',
    centreClick.x === W / 2 && centreClick.y === H / 2,
  );

  // Round-trip: the conversion must be an exact involution, or repeated
  // redraws would drift the overlay away from the pixels it marks.
  const samples = [
    { x: 0, y: 0 },
    { x: 1, y: 1 },
    { x: 811, y: 2456 },
    { x: W, y: H },
    { x: W / 3, y: (H * 2) / 7 },
  ];
  const roundTripExact = samples.every((p) => {
    const back = toDisplayPoint(toImagePoint(p, W, H, 180), W, H, 180);
    return back.x === p.x && back.y === p.y;
  });
  ok('display → original → display is exact for all samples', roundTripExact);

  // A 0° image must pass through untouched — top-down measurement is
  // unaffected by any of this.
  const untouched = samples.every((p) => {
    const q = toImagePoint(p, W, H, 0);
    return q.x === p.x && q.y === p.y;
  });
  ok('rotation 0 is the identity', untouched);

  // Chord length is rotation-invariant: the distance between two clicked
  // points must be identical whichever space it is measured in, or the
  // stored chordLengthPx would change meaning.
  const a = { x: 900, y: 1500 };
  const b = { x: 1400, y: 1900 };
  const dDisplay = Math.hypot(b.x - a.x, b.y - a.y);
  const ia = toImagePoint(a, W, H, 180);
  const ib = toImagePoint(b, W, H, 180);
  const dImage = Math.hypot(ib.x - ia.x, ib.y - ia.y);
  ok(
    'chord length is preserved through the conversion',
    Math.abs(dDisplay - dImage) < 1e-9,
    `display=${dDisplay.toFixed(6)} image=${dImage.toFixed(6)}`,
  );
}

// ---------------------------------------------------------------------------
console.log('\nB2. Longitudinal shares the identical treatment');
// ---------------------------------------------------------------------------

{
  const W = 3024;
  const H = 4032;

  // Transverse and longitudinal are both shot with the phone rotated 180°,
  // so both workspaces must resolve a click the same way. If these two ever
  // diverge, one of the surfaces has been given its own private rule again —
  // which is exactly the regression this module exists to prevent.
  const rotT = displayRotationFor('TRANSVERSE');
  const rotL = displayRotationFor('LONGITUDINAL');
  ok('transverse and longitudinal agree on rotation', rotT === rotL);

  const click = { x: 742, y: 3311 };
  const asTransverse = toImagePoint(click, W, H, rotT);
  const asLongitudinal = toImagePoint(click, W, H, rotL);
  ok(
    'the same click resolves to the same original pixel on both surfaces',
    asTransverse.x === asLongitudinal.x && asTransverse.y === asLongitudinal.y,
    `(${asLongitudinal.x}, ${asLongitudinal.y})`,
  );

  // Longitudinal drags through mouse-move; every intermediate position uses
  // the same conversion, so a drag path must stay monotonic — a sign error
  // would mirror the drag and send landmarks the wrong way.
  const dragPath = [100, 200, 300, 400].map((x) =>
    toImagePoint({ x, y: 500 }, W, H, rotL),
  );
  const monotonic = dragPath.every(
    (p, i) => i === 0 || p.x < dragPath[i - 1].x,
  );
  ok('a left-to-right drag maps to a consistent direction', monotonic);

  // Sagitta height is a perpendicular distance; like chord length it must be
  // invariant, or the stored heightPx would change meaning.
  const apex = { x: 1500, y: 2000 };
  const foot = { x: 1500, y: 2260 };
  const hDisplay = Math.hypot(apex.x - foot.x, apex.y - foot.y);
  const ia = toImagePoint(apex, W, H, rotL);
  const ifoot = toImagePoint(foot, W, H, rotL);
  const hImage = Math.hypot(ia.x - ifoot.x, ia.y - ifoot.y);
  ok(
    'sagitta height is preserved through the conversion',
    Math.abs(hDisplay - hImage) < 1e-9,
    `display=${hDisplay} image=${hImage}`,
  );
}

// ---------------------------------------------------------------------------
console.log('\nB3. Label placement');
// ---------------------------------------------------------------------------

{
  // On an unrotated surface a label sits at a plain positive offset.
  const plain = labelAnchor(100, 200, 8, -8, 0);
  ok(
    'rotation 0 places labels at a plain +offset',
    plain.x === 108 && plain.y === 192,
    `got=(${plain.x}, ${plain.y})`,
  );

  // On a rotated surface the offset must be negated in canvas space, so that
  // after the element's 180° transform the label still appears to the
  // founder at the SAME screen-space offset from its landmark.
  const rotated = labelAnchor(100, 200, 8, -8, 180);
  ok(
    'rotation 180 negates the offset in canvas space',
    rotated.x === 92 && rotated.y === 208,
    `got=(${rotated.x}, ${rotated.y})`,
  );

  // The screen-space check: rotating both the landmark and its label anchor
  // through the display transform must reproduce the original offset.
  const W = 1000;
  const H = 800;
  const landmark = { x: 300, y: 420 };
  const dx = 14;
  const dy = 5;
  const anchor = labelAnchor(landmark.x, landmark.y, dx, dy, 180);
  const landmarkOnScreen = toDisplayPoint(landmark, W, H, 180);
  const anchorOnScreen = toDisplayPoint(anchor, W, H, 180);
  ok(
    'label keeps its on-screen offset from the landmark',
    anchorOnScreen.x - landmarkOnScreen.x === dx &&
      anchorOnScreen.y - landmarkOnScreen.y === dy,
    `offset=(${anchorOnScreen.x - landmarkOnScreen.x}, ${anchorOnScreen.y - landmarkOnScreen.y})`,
  );
}

// ---------------------------------------------------------------------------
console.log('\nC. EXIF-rotated image — no double rotation');
// ---------------------------------------------------------------------------

async function exifChecks(): Promise<void> {
  const W = 40;
  const H = 24;

  // A distinctive asymmetric image: one bright square in the top-left
  // quadrant, so a 180° rotation is unambiguously detectable in pixels.
  const base = await sharp({
    create: { width: W, height: H, channels: 3, background: { r: 20, g: 20, b: 20 } },
  })
    .composite([
      {
        input: await sharp({
          create: { width: 8, height: 6, channels: 3, background: { r: 250, g: 250, b: 250 } },
        })
          .png()
          .toBuffer(),
        top: 2,
        left: 3,
      },
    ])
    .jpeg({ quality: 100 })
    .toBuffer();

  // Tag it Orientation = 3 (180°), exactly what a phone held upside down
  // would write if the pipeline did not strip metadata.
  const withExif = await sharp(base)
    .withMetadata({ orientation: 3 })
    .jpeg({ quality: 100 })
    .toBuffer();

  const exifMeta = await sharp(withExif).metadata();
  ok(
    'fixture really carries EXIF Orientation=3',
    exifMeta.orientation === 3,
    `orientation=${exifMeta.orientation}`,
  );

  // What normalizeImageForUpload does at capture time: apply the flag to the
  // pixels, then emit without metadata.
  const baked = await sharp(withExif).rotate().jpeg({ quality: 100 }).toBuffer();
  const bakedMeta = await sharp(baked).metadata();

  ok(
    'baked image carries no orientation flag',
    bakedMeta.orientation === undefined || bakedMeta.orientation === 1,
    `orientation=${String(bakedMeta.orientation)}`,
  );
  ok(
    'baked image keeps its dimensions (180° is not a transpose)',
    bakedMeta.width === W && bakedMeta.height === H,
    `${bakedMeta.width}×${bakedMeta.height}`,
  );

  // The baked pixels must equal an explicit 180° rotation of the original.
  const explicit = await sharp(base).rotate(180).raw().toBuffer();
  const bakedRaw = await sharp(baked).raw().toBuffer();

  let maxDelta = 0;
  for (let i = 0; i < explicit.length; i++) {
    const d = Math.abs(explicit[i] - bakedRaw[i]);
    if (d > maxDelta) maxDelta = d;
  }
  ok(
    'baking EXIF 180° == explicit 180° rotation',
    maxDelta <= 8,
    `maxChannelDelta=${maxDelta} (JPEG round-trip tolerance)`,
  );

  // The guard that matters: a capture reaching the workspace must have no
  // orientation flag, because the browser would apply it BEFORE our CSS
  // rotation and the two would compound back to upside down.
  ok(
    'a stripped capture cannot double-rotate under CSS',
    (bakedMeta.orientation ?? 1) === 1,
    'browser applies no EXIF rotation; CSS 180° is the only rotation',
  );

  console.log(
    '\n  To confirm on a real stored capture, download one and run:\n' +
      "    npx sharp-cli metadata <file.jpg>   (or: exiftool -Orientation <file.jpg>)\n" +
      '  Expected: no Orientation tag, or Orientation = 1.',
  );
}

exifChecks()
  .then(() => {
    console.log(
      `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
    );
    process.exit(failures === 0 ? 0 : 1);
  })
  .catch((err) => {
    console.error('verification errored:', err);
    process.exit(1);
  });
