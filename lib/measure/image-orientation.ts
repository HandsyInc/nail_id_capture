/**
 * Display orientation for founder-facing capture surfaces.
 *
 * The seam this closes
 * --------------------
 * Transverse and longitudinal shots are taken with the phone deliberately
 * rotated 180° ("Rotate your phone 180° so the camera is level with the
 * table"), using the front camera. The bytes that land in R2 are therefore
 * upside down relative to how a founder wants to look at them.
 *
 * The capture-review grid already compensated for this with a CSS
 * `rotate(180deg)` on the <img>. The measurement workspaces did not — they
 * drew the raw bitmap straight onto a canvas — so the same CaptureImage
 * appeared upright in review and upside down in /measure/transverse.
 *
 * Both surfaces now derive the rotation from this module, so they cannot
 * disagree again.
 *
 * Why this is a DISPLAY concern only
 * ----------------------------------
 * Nothing here rotates pixels. The R2 original is never touched, and the
 * canvas backing store keeps the image in its original, as-captured pixel
 * space. The rotation is applied purely as a CSS transform on the element.
 *
 * That matters because every stored measurement coordinate — chord
 * endpoints, apex, the card homography, chord calibration — lives in
 * original-image pixel space. Rotating the canvas *content* would have
 * silently moved all of them into a display space that no other consumer
 * knows about. Rotating the *element* leaves the backing store, every
 * getImageData() read, and every persisted coordinate exactly as they were;
 * only pointer input needs converting, which is what toImagePoint does.
 *
 * EXIF plays no part in this. `normalizeImageForUpload` bakes any EXIF
 * rotation into the pixel data and strips the metadata at capture time, so
 * stored captures carry no orientation flag for a browser to apply. The 180°
 * here is physical — how the participant held the phone — not metadata. If a
 * capture ever did arrive carrying EXIF, the browser would apply it to the
 * <img> *before* this rotation, and the two would compound; the verification
 * in scripts/transverse-orientation.test.ts guards that assumption.
 */

/** Only 0 and 180 occur: no capture in the sequence is shot at 90°. */
export type DisplayRotation = 0 | 180;

export type OrientedPoint = { x: number; y: number };

/**
 * How far a capture of this type must be rotated for a founder to see it
 * the right way up. Keyed by the Prisma `ImageType` string so both the
 * review page (server component) and the measurement canvases (client) can
 * call it without importing the enum.
 */
export function displayRotationFor(imageType: string | null | undefined): DisplayRotation {
  return imageType === 'TRANSVERSE' || imageType === 'LONGITUDINAL' ? 180 : 0;
}

/** Ready-to-spread CSS. `undefined` rather than 'none' so a 0° image emits no transform at all. */
export function displayTransformFor(imageType: string | null | undefined): string | undefined {
  const deg = displayRotationFor(imageType);
  return deg === 0 ? undefined : `rotate(${deg}deg)`;
}

/**
 * Convert a point in DISPLAY space (what the founder clicked, after the CSS
 * rotation) into ORIGINAL image pixel space (what gets stored and analysed).
 *
 * For 180° this is (x, y) → (w − x, h − y): an involution, so the same
 * function converts back. `toDisplayPoint` is an alias kept for call-site
 * readability rather than a second implementation, so the two directions
 * can never drift apart.
 */
export function toImagePoint(
  p: OrientedPoint,
  width: number,
  height: number,
  rotation: DisplayRotation,
): OrientedPoint {
  if (rotation === 0) return { x: p.x, y: p.y };
  return { x: width - p.x, y: height - p.y };
}

/** Original image pixel space → display space. Same involution as toImagePoint. */
export function toDisplayPoint(
  p: OrientedPoint,
  width: number,
  height: number,
  rotation: DisplayRotation,
): OrientedPoint {
  return toImagePoint(p, width, height, rotation);
}

/**
 * Where to place a text label so it lands at a given ON-SCREEN offset from
 * the feature it annotates.
 *
 * Dots and lines are symmetric under a 180° rotation, but glyphs are not:
 * drawn normally onto a rotated canvas they come out upside down, and their
 * offset points the wrong way (canvas +x maps to screen −x). Callers
 * counter-rotate the text by π and anchor it here, so `dx`/`dy` always mean
 * "offset as the founder sees it" regardless of rotation.
 *
 * At rotation 0 this is a plain (x + dx, y + dy) — unrotated surfaces are
 * completely unaffected.
 */
export function labelAnchor(
  x: number,
  y: number,
  dx: number,
  dy: number,
  rotation: DisplayRotation,
): OrientedPoint {
  return rotation === 0
    ? { x: x + dx, y: y + dy }
    : { x: x - dx, y: y - dy };
}
