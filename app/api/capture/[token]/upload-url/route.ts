import { NextResponse } from "next/server";

import { rejectionStatus, validateCaptureToken } from "@/lib/capture-token";
import { captureObjectKey, presignR2Put } from "@/lib/r2-presign";
import { TOTAL_SHOTS } from "@/lib/capture-v2/shot-spec";

/**
 * POST /api/capture/[token]/upload-url
 *
 * Mints a short-lived presigned PUT URL so the browser can send one
 * capture's bytes straight to R2, bypassing Vercel's 4.5 MB request body
 * limit entirely. Nothing about the image itself passes through here —
 * only the index it belongs to.
 *
 * Body: { index: number }
 * Returns: { url, key, expiresInSeconds }
 *
 * This is a write-granting endpoint, so the token is fully validated
 * first (exists, not expired, not already submitted) and the object key
 * is derived server-side from (token, index). A caller cannot name its
 * own key, cannot write outside its own session's prefix, and cannot
 * write to a session whose capture window has closed.
 */
export async function POST(
  req: Request,
  { params }: { params: { token: string } }
) {
  const validation = await validateCaptureToken(params.token);
  if (!validation.ok) {
    return NextResponse.json(
      { error: validation.message, code: validation.code },
      { status: rejectionStatus(validation.code) }
    );
  }

  let index: unknown;
  try {
    ({ index } = (await req.json()) as { index?: unknown });
  } catch {
    return NextResponse.json({ error: "Malformed request body" }, { status: 400 });
  }

  if (
    typeof index !== "number" ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= TOTAL_SHOTS
  ) {
    return NextResponse.json(
      { error: `index must be an integer between 0 and ${TOTAL_SHOTS - 1}` },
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

  try {
    const key = captureObjectKey(validation.token, index);
    const presigned = presignR2Put({ key, expiresInSeconds: 900 });

    console.log("[capture/upload-url] minted", {
      token: validation.token,
      index,
      key,
    });

    return NextResponse.json(presigned);
  } catch (error) {
    console.error("[capture/upload-url] error", error);
    return NextResponse.json(
      { error: "Could not prepare the upload. Please try that shot again." },
      { status: 500 }
    );
  }
}
