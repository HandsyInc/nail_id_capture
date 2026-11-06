import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { uploadToR2 } from "@/lib/r2";
import { captureObjectKey } from "@/lib/r2-presign";
import { rejectionStatus, validateCaptureToken } from "@/lib/capture-token";
import type { ImageType, Hand, Finger } from "@prisma/client";

/**
 * POST /api/capture/[token]/image
 *
 * Records one capture image against the session. Two shapes are accepted:
 *
 * 1. COMMIT (current path) — the browser has already PUT the bytes to R2
 *    through a presigned URL, so this call carries metadata only:
 *      { index, storageKey, fileSizeBytes, mimeType, hMatrix, spec }
 *    The request body is a few hundred bytes regardless of photo size.
 *
 * 2. INLINE (legacy path) — the browser sends a base64 data URL and this
 *    route uploads to R2 itself:
 *      { index, preview, hMatrix, spec }
 *    Retained so nothing that already calls this route breaks, but it is
 *    subject to Vercel's 4.5 MB request body limit and a full-resolution
 *    phone capture will exceed it once base64 inflates it ~37%. New
 *    callers should use the presigned path.
 *
 * Either way the stored bytes are exactly what the capture pipeline
 * produced — this route never decodes, resizes, or re-encodes an image.
 */

function toImageType(shotType: string): ImageType {
  switch (shotType) {
    case 'transverse':   return 'TRANSVERSE';
    case 'longitudinal': return 'LONGITUDINAL';
    default:             return 'TOP_DOWN';
  }
}

function toHand(h: string): Hand {
  return h.toUpperCase() as Hand;
}

function toFinger(f: string): Finger {
  return f.toUpperCase() as Finger;
}

export async function POST(
  req: Request,
  { params }: { params: { token: string } }
) {
  try {
    // Expiry and already-submitted are enforced here as well as at the page
    // and the URL minter. A session must not accept new images after its
    // window closes, no matter which surface asks.
    const validation = await validateCaptureToken(params.token);
    if (!validation.ok) {
      return NextResponse.json(
        { error: validation.message, code: validation.code },
        { status: rejectionStatus(validation.code) }
      );
    }

    const body = await req.json();
    const { index, preview, storageKey, fileSizeBytes, mimeType, hMatrix, spec } = body as {
      index: number;
      /** Legacy inline path only. */
      preview?: string;
      /** Commit path: the key the browser already PUT to. */
      storageKey?: string;
      fileSizeBytes?: number;
      mimeType?: string;
      /** 3×3 imageToCard homography from CardHomography; null when no card detected. */
      hMatrix: [[number,number,number],[number,number,number],[number,number,number]] | null;
      spec: { shotType: string; hand: string; finger: string };
    };

    // Log metadata only — never log the base64 body.
    console.log('[capture/image] record', {
      token: params.token,
      index,
      mode: storageKey ? 'commit' : 'inline',
      shotType: spec?.shotType,
      hand: spec?.hand,
      finger: spec?.finger,
    });

    if (typeof index !== 'number' || !spec?.shotType) {
      return NextResponse.json(
        { error: 'Missing required fields: index, spec' },
        { status: 400 }
      );
    }

    // A recapture link only accepts the photos the founder asked for.
    if (validation.shotIndexes && !validation.shotIndexes.includes(index)) {
      return NextResponse.json(
        { error: "This photo isn't part of this retake link." },
        { status: 400 }
      );
    }

    // The key is always recomputed from (token, index). A client-supplied
    // storageKey is treated as an assertion to verify, never as a value to
    // store, so a row can only ever point inside its own session's prefix.
    const key = captureObjectKey(validation.token, index);

    let sizeBytes: number | undefined;

    if (storageKey) {
      if (storageKey !== key) {
        return NextResponse.json(
          { error: 'storageKey does not match this session and index' },
          { status: 400 }
        );
      }
      sizeBytes = typeof fileSizeBytes === 'number' ? fileSizeBytes : undefined;
    } else {
      if (!preview) {
        return NextResponse.json(
          { error: 'Missing required fields: storageKey or preview' },
          { status: 400 }
        );
      }
      const base64 = preview.replace(/^data:image\/\w+;base64,/, '');
      const buffer = Buffer.from(base64, 'base64');
      await uploadToR2({ key, body: buffer, contentType: 'image/jpeg' });
      sizeBytes = buffer.length;
    }

    // Upsert: if this (sessionId, sequenceNumber) already exists (e.g. a retry),
    // overwrite the metadata instead of creating a duplicate row.
    await prisma.captureImage.upsert({
      where: {
        sessionId_sequenceNumber: {
          sessionId:      validation.sessionId,
          sequenceNumber: index,
        },
      },
      create: {
        sessionId:      validation.sessionId,
        sequenceNumber: index,
        storageKey:     key,
        mimeType:       mimeType ?? 'image/jpeg',
        fileSizeBytes:  sizeBytes,
        imageType:      toImageType(spec.shotType),
        hand:           toHand(spec.hand),
        finger:         toFinger(spec.finger),
        capturedAt:     new Date(),
        h_matrix:       hMatrix ?? undefined,
      },
      update: {
        storageKey:    key,
        mimeType:      mimeType ?? 'image/jpeg',
        fileSizeBytes: sizeBytes,
        imageType:     toImageType(spec.shotType),
        hand:          toHand(spec.hand),
        finger:        toFinger(spec.finger),
        capturedAt:    new Date(),
        // hMatrix ?? undefined: a null from a retry without card detection does
        // not overwrite a valid H stored from the first successful upload.
        h_matrix:      hMatrix ?? undefined,
      },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[capture/image] error', error);
    return NextResponse.json(
      { error: 'Failed to record image' },
      { status: 500 }
    );
  }
}
