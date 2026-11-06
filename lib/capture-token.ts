import { prisma } from "@/lib/prisma";
import { shotIndexesForTargets } from "@/lib/capture-v2/recapture-plan";

/**
 * Single source of truth for "may this token capture right now?".
 *
 * Every participant-facing capture surface — the page, the signed-URL
 * minter, the metadata commit, and the finalizer — routes through this so
 * the rules cannot drift apart. Previously the page performed no check at
 * all and the API routes checked existence only, which meant a participant
 * could shoot all 30 photos against a mistyped or long-expired link and
 * only discover it at the very end.
 *
 * captureLinkExpiresAt was written and displayed but never enforced
 * anywhere in the codebase. It is enforced here.
 *
 * Messages are participant-facing: no token values, no session ids, no
 * database vocabulary. The founder is the one who can fix any of these,
 * so every message points back to the artist rather than offering the
 * participant a retry that cannot work.
 */

export type CaptureTokenRejection = {
  ok: false;
  code: "MISSING" | "NOT_FOUND" | "EXPIRED" | "ALREADY_SUBMITTED" | "LOOKUP_FAILED";
  title: string;
  message: string;
};

export type CaptureTokenAcceptance = {
  ok: true;
  token: string;
  sessionId: string;
  expiresAt: Date;
  /**
   * Recapture links only: the CAPTURE_SEQUENCE positions the founder ticked.
   * null = a normal capture of all shots.
   */
  shotIndexes: number[] | null;
};

export type CaptureTokenResult = CaptureTokenAcceptance | CaptureTokenRejection;

/**
 * Statuses that mean this session's capture window is over. A session that
 * has already been submitted must not accept a second set of images —
 * silently overwriting a completed capture would destroy measurement data
 * the founder may already have worked from.
 */
const CLOSED_STATUSES = new Set(["SUBMITTED", "PROCESSING", "COMPLETE"]);

export async function validateCaptureToken(
  token: string | null | undefined
): Promise<CaptureTokenResult> {
  const trimmed = typeof token === "string" ? token.trim() : "";

  if (!trimmed) {
    return {
      ok: false,
      code: "MISSING",
      title: "This link is incomplete",
      message:
        "The capture link you opened is missing its personal code. This usually happens when a link gets cut in half by a messaging app. Ask your nail artist to resend it, and open it directly rather than copying part of it.",
    };
  }

  let session;
  try {
    session = await prisma.captureSession.findUnique({
      where: { captureLinkToken: trimmed },
      select: { id: true, status: true, captureLinkExpiresAt: true, type: true, recaptureTargets: true },
    });
  } catch (error) {
    // A database outage must not look like a bad link — the participant
    // would give up on a link that is actually fine.
    console.error("[capture-token] lookup failed", error);
    return {
      ok: false,
      code: "LOOKUP_FAILED",
      title: "We couldn't open your capture session",
      message:
        "Something went wrong on our side, not with your link. Please wait a moment and open the link again. If it keeps happening, let your nail artist know.",
    };
  }

  if (!session) {
    return {
      ok: false,
      code: "NOT_FOUND",
      title: "This link isn't valid",
      message:
        "We couldn't find a capture session for this link. It may have been typed slightly wrong, or replaced with a newer one. Ask your nail artist for a fresh link.",
    };
  }

  if (CLOSED_STATUSES.has(session.status)) {
    return {
      ok: false,
      code: "ALREADY_SUBMITTED",
      title: "This capture is already complete",
      message:
        "These photos have already been received — there's nothing more for you to do. If you need to redo any shots, your nail artist can send you a new link.",
    };
  }

  if (session.captureLinkExpiresAt.getTime() <= Date.now()) {
    return {
      ok: false,
      code: "EXPIRED",
      title: "This link has expired",
      message:
        "Capture links stay active for a limited time and this one has passed its window. Ask your nail artist to send a new one — it only takes them a moment.",
    };
  }

  return {
    ok: true,
    token: trimmed,
    sessionId: session.id,
    expiresAt: session.captureLinkExpiresAt,
    shotIndexes:
      session.type === "RECAPTURE" ? shotIndexesForTargets(session.recaptureTargets) : null,
  };
}

/** HTTP status that best represents each rejection, for the API routes. */
export function rejectionStatus(code: CaptureTokenRejection["code"]): number {
  switch (code) {
    case "MISSING":
      return 400;
    case "NOT_FOUND":
      return 404;
    case "EXPIRED":
      return 410;
    case "ALREADY_SUBMITTED":
      return 409;
    case "LOOKUP_FAILED":
      return 503;
  }
}
