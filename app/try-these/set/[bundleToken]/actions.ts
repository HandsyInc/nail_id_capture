"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/prisma";
import { uploadToR2 } from "@/lib/r2";
import { HAND_FINGERS } from "@/lib/canonical-geometry";
import { buildTryTheseFinger } from "@/lib/try-these";
import {
  CANDIDATE_REFS,
  FIT_FAILURE_REASONS,
  STYLE_META_KEY,
  type CandidateEvaluation,
  type FingerFeedback,
  type StyleMeta,
} from "@/lib/try-these-feedback";

/**
 * Public, token-gated submission for a CONSOLIDATED Try These link.
 *
 * ── Why this returns state instead of throwing ───────────────────────────
 *
 * The first version threw on failure and called no revalidatePath on
 * success, so both looked identical to the artist: a button stuck on
 * "Sending…". This never throws for an expected condition — it returns a
 * result the form renders, and every unexpected failure is caught, given a
 * reference code, and logged with that same code.
 *
 * ── What gets recorded ───────────────────────────────────────────────────
 *
 * Per finger: one evaluation per OFFERED option, each with its own verdict
 * and its own failure reasons, plus — only when both offered options
 * failed — the known-good size the artist actually wears. That size is
 * corrective ground truth, so it is stored without a verdict or reasons and
 * is refused unless both options were genuinely marked as not fitting.
 *
 * Per style: "did not try this style" is a style-level fact, stored once
 * under STYLE_META_KEY rather than smeared across ten fingers.
 *
 * Rows already SUBMITTED are skipped, never overwritten. Never touches a
 * LockedPrediction. Never reruns the engine.
 */

export type BundleSubmitState =
  | { status: "idle" }
  | { status: "success"; savedShapes: string[]; skippedShapes: string[] }
  | { status: "error"; message: string };

const VALID_REASONS = new Set<string>(FIT_FAILURE_REASONS.map((r) => r.value));

function str(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v.trim() : "";
}

export async function submitBundledValidationFeedback(
  bundleToken: string,
  _prev: BundleSubmitState,
  formData: FormData,
): Promise<BundleSubmitState> {
  try {
    const rows = await prisma.validationFeedback.findMany({
      where: { bundleToken },
      include: { lockedPrediction: true },
    });

    if (rows.length === 0) {
      return {
        status: "error",
        message: "This link is no longer valid. Ask your nail artist to resend it.",
      };
    }
    if (rows[0].expiresAt.getTime() <= Date.now()) {
      return {
        status: "error",
        message: "This link has expired. Ask your nail artist for a new one.",
      };
    }
    if (rows.every((r) => r.status === "SUBMITTED")) {
      return {
        status: "error",
        message: "This feedback has already been sent — nothing was changed.",
      };
    }

    const savedShapes: string[] = [];
    const skippedShapes: string[] = [];

    for (const row of rows) {
      if (row.status === "SUBMITTED") {
        skippedShapes.push(row.lockedPrediction.shape);
        continue;
      }

      const styleNotTried = str(formData, `${row.token}.styleNotTried`) === "on";
      const items: Record<string, FingerFeedback | StyleMeta> = {
        [STYLE_META_KEY]: { notTried: styleNotTried },
      };

      if (!styleNotTried) {
        const results = row.lockedPrediction.results as Record<string, unknown>;

        for (const hf of HAND_FINGERS) {
          const finger = buildTryTheseFinger(hf, results[hf] as never);
          if (finger.status.kind !== "options") continue;

          const prefix = `${row.token}.${hf}`;

          // One evaluation per OFFERED option. The candidate comes from the
          // field name, never from a headline answer, so "neither fit" still
          // says which failed and how.
          const evaluations: CandidateEvaluation[] = [];
          for (const candidate of CANDIDATE_REFS) {
            const verdict = str(formData, `${prefix}.${candidate}.verdict`);
            if (verdict !== "fits" && verdict !== "no_fit") continue;

            const label = str(formData, `${prefix}.${candidate}.label`) || candidate;

            const failureReasons =
              verdict === "no_fit"
                ? formData
                    .getAll(`${prefix}.${candidate}.reasons`)
                    .map((v) => String(v))
                    .filter((v) => VALID_REASONS.has(v))
                : [];

            evaluations.push({
              candidate,
              label,
              fits: verdict === "fits",
              failureReasons,
            });
          }

          if (evaluations.length === 0) continue; // finger untouched — not recorded

          // The known-good size is only meaningful as a correction to a
          // total miss. Refusing it otherwise keeps a stray value from a
          // hidden-then-revealed field out of the data.
          const bothFailed = evaluations.length > 0 && evaluations.every((e) => !e.fits);
          const knownGoodSize = bothFailed
            ? str(formData, `${prefix}.knownGoodSize`) || null
            : null;

          const notesRaw = formData.get(`${prefix}.notes`);
          const notes =
            typeof notesRaw === "string" && notesRaw.trim() !== "" ? notesRaw.trim() : null;

          let photoKey: string | null = null;
          const photo = formData.get(`${prefix}.photo`);
          if (photo instanceof File && photo.size > 0) {
            const bytes = Buffer.from(await photo.arrayBuffer());
            // Same key format as the single-style path, so the founder photo
            // route serves both without change.
            const key = `try-these-feedback/${row.token}/${hf}.jpg`;
            await uploadToR2({ key, body: bytes, contentType: photo.type || "image/jpeg" });
            photoKey = key;
          }

          items[hf] = { evaluations, knownGoodSize, notes, photoKey };
        }
      }

      await prisma.validationFeedback.update({
        where: { id: row.id },
        data: {
          items: items as unknown as object,
          status: "SUBMITTED",
          submittedAt: new Date(),
        },
      });

      savedShapes.push(row.lockedPrediction.shape);
    }

    // Without this the page keeps rendering its pre-submit branch and the
    // artist never sees confirmation — half of the original stuck-button bug.
    revalidatePath(`/try-these/set/${bundleToken}`);

    return { status: "success", savedShapes, skippedShapes };
  } catch (error) {
    // Every failure returns, carries a short reference, and logs that same
    // reference server-side so a Vercel log search can find the exact stack
    // for a reported failure.
    const ref = Math.random().toString(36).slice(2, 8).toUpperCase();
    console.error(`[try-these/set] submit failed ref=${ref} bundle=${bundleToken}`, error);
    return {
      status: "error",
      message:
        `Something went wrong sending your feedback (reference ${ref}). Your answers are still on this page — ` +
        "please try again, and send your nail artist that reference if it keeps happening.",
    };
  }
}
