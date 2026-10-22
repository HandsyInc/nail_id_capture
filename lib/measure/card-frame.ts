import {
  CARD_HEIGHT_MM,
  CARD_WIDTH_MM,
  type Matrix3x3,
} from '@/lib/capture-v2/card-homography';

/**
 * Card-frame orientation calibration (read-time).
 *
 * The problem this exists for
 * ---------------------------
 * `orderCorners` labels a detected quad's corners by their position in the
 * image (TL/TR/BR/BL), which says nothing about which physical card edge is
 * which. Captures taken before the orientation fix in
 * `computeCardHomography` assigned CARD_WIDTH_MM (85.6) to the TL→TR edge
 * unconditionally. When the participant laid the card portrait — its 53.98 mm
 * edge running left-to-right — that assignment is inverted, and the resulting
 * imageToCard is anisotropic: one axis scaled by the card aspect ratio
 * r = 85.6/53.98 ≈ 1.586, the other by 1/r.
 *
 * Why nothing caught it
 * ---------------------
 * det(diag(r, 1/r)) = 1 exactly. The map is area-preserving, so every
 * area-based sanity check passes unchanged: the Jacobian scale
 * (√|det J|) reads correct, and the 4-point solve is still exact so
 * residualPx sits at machine epsilon. Only a per-axis comparison sees it.
 *
 * What this module does
 * ---------------------
 * Detects the inversion from the stored matrix alone and returns a corrected
 * copy for downstream measurement. It never writes: the stored `h_matrix`,
 * the R2 originals, and the capture records are all left exactly as captured.
 * The correction is applied at read time, per request.
 *
 * Derivation of the correction (exact, not a fudge)
 * ------------------------------------------------
 * The inverted frame solved against canonical corners
 *   C_wrong = [(0,0), (85.6,0), (85.6,53.98), (0,53.98)]
 * when it should have used
 *   C_right = [(0,0), (53.98,0), (53.98,85.6), (0,85.6)] = A · C_wrong,
 *   A = diag(53.98/85.6, 85.6/53.98) = diag(1/r, r).
 *
 * Both frames map their canonical corners to the same image corners I:
 *   cardToImage_right · C_right = I = cardToImage_wrong · C_wrong
 *   cardToImage_right · A · C_wrong = cardToImage_wrong · C_wrong
 *   ⟹ cardToImage_right = cardToImage_wrong · A⁻¹
 *   ⟹ imageToCard_right = A · imageToCard_wrong
 *
 * So the correction is: scale row 0 by 1/r, scale row 1 by r, leave row 2.
 *
 * Note on frame convention: the corrected frame has +x along the card's
 * physical SHORT edge (extent 53.98) and +y along the LONG edge (85.6) —
 * a 90° rotation of the convention `computeCardHomography` now produces for
 * new captures. That difference is irrelevant to every consumer here:
 * the minimum rotated rectangle, all Euclidean distances, and the Jacobian
 * scale are rotation-invariant. Only axis-labelled diagnostics (the mm
 * bounding box) come out transposed, which is why they are reported as
 * card-axis extents rather than image width/height.
 */

/** 85.6 / 53.98 ≈ 1.58577 */
export const CARD_ASPECT_RATIO = CARD_WIDTH_MM / CARD_HEIGHT_MM;

export type CardFrameOrientation = 'landscape' | 'portrait_inverted';

export type CardFrameDiagnosis = {
  orientation: CardFrameOrientation;
  /** True when the H handed to the measurement service was rescaled. */
  correctionApplied: boolean;
  /** Pixel length of the edge the STORED frame calls CARD_WIDTH_MM (85.6). */
  storedLongEdgePx: number;
  /** Pixel length of the edge the STORED frame calls CARD_HEIGHT_MM (53.98). */
  storedShortEdgePx: number;
  /**
   * storedLongEdgePx / storedShortEdgePx.
   * ≈ 1.586 when the assignment is right; ≈ 0.631 when it is inverted.
   * These two hypotheses sit a factor of 2.5 apart, so no realistic amount
   * of perspective foreshortening moves one into the other's territory.
   */
  observedEdgeRatio: number;
  expectedEdgeRatio: number;
  /**
   * Local mm/px anisotropy (σ₁/σ₂ of the Jacobian) of the stored H at the
   * card centre. ≈ 1.0 for a healthy frame, ≈ r² ≈ 2.51 when inverted.
   * Corroborating evidence only — the edge-ratio test is the decision.
   */
  storedAnisotropy: number;
  /** Same measure on the H actually sent to the service. */
  correctedAnisotropy: number;
  note: string;
};

// ---------------------------------------------------------------------------
// Small local matrix helpers — kept here so this module has no dependency on
// anything in the capture bundle beyond the two card constants and the type.
// ---------------------------------------------------------------------------

function invert3x3(m: Matrix3x3): Matrix3x3 | null {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;

  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;

  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-15) return null;

  const invDet = 1 / det;
  return [
    [A * invDet, -(b * i - c * h) * invDet, (b * f - c * e) * invDet],
    [B * invDet, (a * i - c * g) * invDet, -(a * f - c * d) * invDet],
    [C * invDet, -(a * h - b * g) * invDet, (a * e - b * d) * invDet],
  ];
}

function apply(m: Matrix3x3, x: number, y: number): { x: number; y: number } {
  const w = m[2][0] * x + m[2][1] * y + m[2][2];
  return {
    x: (m[0][0] * x + m[0][1] * y + m[0][2]) / w,
    y: (m[1][0] * x + m[1][1] * y + m[1][2]) / w,
  };
}

function distance(
  p: { x: number; y: number },
  q: { x: number; y: number }
): number {
  return Math.hypot(q.x - p.x, q.y - p.y);
}

/**
 * σ₁/σ₂ of the 2×2 Jacobian of `imageToCard` at the image point that the
 * frame places at the card centre. 1.0 means locally isotropic (a similarity);
 * larger means the map stretches one direction more than the other.
 */
function anisotropyAtCardCentre(imageToCard: Matrix3x3): number {
  const cardToImage = invert3x3(imageToCard);
  if (!cardToImage) return Number.NaN;

  const centre = apply(cardToImage, CARD_WIDTH_MM / 2, CARD_HEIGHT_MM / 2);
  const H = imageToCard;
  const { x, y } = centre;

  const w = H[2][0] * x + H[2][1] * y + H[2][2];
  const Xw = H[0][0] * x + H[0][1] * y + H[0][2];
  const Yw = H[1][0] * x + H[1][1] * y + H[1][2];
  const w2 = w * w;

  const j00 = (H[0][0] * w - Xw * H[2][0]) / w2;
  const j01 = (H[0][1] * w - Xw * H[2][1]) / w2;
  const j10 = (H[1][0] * w - Yw * H[2][0]) / w2;
  const j11 = (H[1][1] * w - Yw * H[2][1]) / w2;

  // Singular values of a 2×2 from its Frobenius norm and determinant.
  const det = Math.abs(j00 * j11 - j01 * j10);
  const frob = j00 * j00 + j01 * j01 + j10 * j10 + j11 * j11;
  const disc = Math.max(0, frob * frob - 4 * det * det);
  const root = Math.sqrt(disc);

  const s1 = Math.sqrt(Math.max(0, (frob + root) / 2));
  const s2 = Math.sqrt(Math.max(0, (frob - root) / 2));

  return s2 > 0 ? s1 / s2 : Number.POSITIVE_INFINITY;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Applies the exact frame correction: row 0 × (1/r), row 1 × r.
 * Pure — returns a new matrix, mutates nothing.
 */
export function correctInvertedCardFrame(imageToCard: Matrix3x3): Matrix3x3 {
  const invR = CARD_HEIGHT_MM / CARD_WIDTH_MM; // 1/r
  const r = CARD_WIDTH_MM / CARD_HEIGHT_MM; // r

  return [
    [imageToCard[0][0] * invR, imageToCard[0][1] * invR, imageToCard[0][2] * invR],
    [imageToCard[1][0] * r, imageToCard[1][1] * r, imageToCard[1][2] * r],
    [imageToCard[2][0], imageToCard[2][1], imageToCard[2][2]],
  ];
}

/**
 * Decides whether a stored imageToCard has its card dimensions inverted, and
 * returns the matrix that should actually be used for measurement.
 *
 * The test: push the frame's own canonical corners back into pixel space and
 * compare the two edge lengths. If the edge the frame calls 85.6 mm is
 * *shorter* in pixels than the edge it calls 53.98 mm, the assignment is
 * inverted — a physically longer edge cannot project to fewer pixels than a
 * shorter one on the same plane.
 *
 * Falls back to "landscape, no correction" whenever the matrix is degenerate,
 * so a bad H can never cause a silent rescale.
 */
export function resolveCardFrame(imageToCard: Matrix3x3): {
  hForMeasurement: Matrix3x3;
  diagnosis: CardFrameDiagnosis;
} {
  const expectedEdgeRatio = CARD_ASPECT_RATIO;
  const cardToImage = invert3x3(imageToCard);

  if (!cardToImage) {
    return {
      hForMeasurement: imageToCard,
      diagnosis: {
        orientation: 'landscape',
        correctionApplied: false,
        storedLongEdgePx: Number.NaN,
        storedShortEdgePx: Number.NaN,
        observedEdgeRatio: Number.NaN,
        expectedEdgeRatio,
        storedAnisotropy: Number.NaN,
        correctedAnisotropy: Number.NaN,
        note: 'H is singular — could not evaluate card frame; used as stored.',
      },
    };
  }

  const origin = apply(cardToImage, 0, 0);
  const alongCardX = apply(cardToImage, CARD_WIDTH_MM, 0);
  const alongCardY = apply(cardToImage, 0, CARD_HEIGHT_MM);

  const storedLongEdgePx = distance(origin, alongCardX);
  const storedShortEdgePx = distance(origin, alongCardY);
  const observedEdgeRatio =
    storedShortEdgePx > 0 ? storedLongEdgePx / storedShortEdgePx : Number.NaN;

  const storedAnisotropy = anisotropyAtCardCentre(imageToCard);

  const inverted = Number.isFinite(observedEdgeRatio) && observedEdgeRatio < 1;

  if (!inverted) {
    return {
      hForMeasurement: imageToCard,
      diagnosis: {
        orientation: 'landscape',
        correctionApplied: false,
        storedLongEdgePx,
        storedShortEdgePx,
        observedEdgeRatio,
        expectedEdgeRatio,
        storedAnisotropy,
        correctedAnisotropy: storedAnisotropy,
        note:
          'Card dimensions assigned correctly (the 85.6 mm edge is the longer one in pixels). H used exactly as stored.',
      },
    };
  }

  const hForMeasurement = correctInvertedCardFrame(imageToCard);

  return {
    hForMeasurement,
    diagnosis: {
      orientation: 'portrait_inverted',
      correctionApplied: true,
      storedLongEdgePx,
      storedShortEdgePx,
      observedEdgeRatio,
      expectedEdgeRatio,
      storedAnisotropy,
      correctedAnisotropy: anisotropyAtCardCentre(hForMeasurement),
      note:
        'Card was captured portrait; the stored H assigned 85.6 mm to the physically short edge. ' +
        'Rescaled at read time (row0 × 53.98/85.6, row1 × 85.6/53.98). Stored h_matrix unchanged.',
    },
  };
}
