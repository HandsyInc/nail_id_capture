"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/prisma";
import { uploadToR2 } from "@/lib/r2";
import { HAND_FINGERS } from "@/lib/canonical-geometry";
import { buildTryTheseFinger } from "@/lib/try-these";
import {
  CANDIDATE_REFS,
  FIT_FAILURE_REASONS,
  APPLICATION_METHODS,
  SIZING_HABITS,
  STYLE_META_KEY,
  USUAL_SIZE_CHOICES,
  type CandidateEvaluation,
  type FitLevel,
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
  | { status: "success"; savedShapes: string[]; skippedShapes: string[]; openShapes: string[] }
  | { status: "error"; message: string };

const VALID_REASONS = new Set<string>(FIT_FAILURE_REASONS.map((r) => r.value));
const VALID_SIZES = new Set<string>(USUAL_SIZE_CHOICES);
const VALID_HABITS = new Set<string>(SIZING_HABITS.map((h) => h.value));
const VALID_METHODS = new Set<string>(APPLICATION_METHODS.map((m) => m.value));

/** Up to two sizes from `<base>1` / `<base>2`, validated, de-duplicated. */
function sizePair(formData: FormData, base: string): string[] {
  const out: string[] = [];
  for (const k of [`${base}1`, `${base}2`]) {
    const v = str(formData, k);
    if (v && VALID_SIZES.has(v) && !out.includes(v)) out.push(v);
  }
  return out;
}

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

    // Asked once per wearer, stored on every style row of this bundle.
    const habitRaw = str(formData, "__wearer.sizingHabit");
    const sizingHabit = VALID_HABITS.has(habitRaw) ? (habitRaw as StyleMeta["sizingHabit"]) : null;
    const sizingHabitOther =
      sizingHabit === "other" ? str(formData, "__wearer.sizingHabitOther").slice(0, 500) || null : null;
    const customizesCuticle = str(formData, "__wearer.customizesCuticle") === "on";
    const methodRaw = str(formData, "__wearer.applicationMethod");
    const applicationMethod = VALID_METHODS.has(methodRaw)
      ? (methodRaw as StyleMeta["applicationMethod"])
      : null;
    const applicationMethodOther =
      applicationMethod === "other"
        ? str(formData, "__wearer.applicationMethodOther").slice(0, 500) || null
        : null;

    const savedShapes: string[] = [];
    const skippedShapes: string[] = [];
    // Styles with no answers at all (and not marked "didn't try") stay open,
    // so the wearer can come back to the same link and fill them in later.
    // Previously a blank style was marked SUBMITTED and closed for good.
    const openShapes: string[] = [];

    for (const row of rows) {
      if (row.status === "SUBMITTED") {
        skippedShapes.push(row.lockedPrediction.shape);
        continue;
      }

      const styleNotTried = str(formData, `${row.token}.styleNotTried`) === "on";
      const items: Record<string, FingerFeedback | StyleMeta> = {
        [STYLE_META_KEY]: {
          notTried: styleNotTried,
          sizingHabit,
          sizingHabitOther,
          customizesCuticle,
          applicationMethod,
          applicationMethodOther,
        },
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
            if (verdict !== "fits" && verdict !== "close" && verdict !== "no_fit") continue;
            const fitLevel = verdict as FitLevel;

            const label = str(formData, `${prefix}.${candidate}.label`) || candidate;

            // Reasons are asked for "did not fit" and, optionally, "close".
            const failureReasons =
              fitLevel !== "fits"
                ? formData
                    .getAll(`${prefix}.${candidate}.reasons`)
                    .map((v) => String(v))
                    .filter((v) => VALID_REASONS.has(v))
                : [];

            evaluations.push({
              candidate,
              label,
              fits: fitLevel !== "no_fit",
              fitLevel,
              failureReasons,
            });
          }

          if (evaluations.length === 0) continue; // finger untouched — not recorded

          // The known-good size is only meaningful as a correction to a
          // total miss. Refusing it otherwise keeps a stray value from a
          // hidden-then-revealed field out of the data.
          const bothFailed = evaluations.length > 0 && evaluations.every((e) => !e.fits);
          const knownGoodSizes = bothFailed ? sizePair(formData, `${prefix}.knownGoodSize`) : [];
          const knownGoodSize = knownGoodSizes.length > 0 ? knownGoodSizes.join(" or ") : null;
          // Usual size: asked whenever a finger was rated. When both options
          // failed, the known-good size IS their usual size, so reuse it.
          const usualSizes = bothFailed ? knownGoodSizes : sizePair(formData, `${prefix}.usualSize`);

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

          items[hf] = { evaluations, knownGoodSize, usualSizes, notes, photoKey };
        }
      }

      const answered = Object.keys(items).some((k) => k !== STYLE_META_KEY);
      if (!styleNotTried && !answered) {
        openShapes.push(row.lockedPrediction.shape);
        continue;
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

    if (savedShapes.length === 0) {
      return {
        status: "error",
        message:
          "Nothing to send yet: rate at least one finger, or tick \"I didn't try this style\" for a style you won't be trying.",
      };
    }

    return { status: "success", savedShapes, skippedShapes, openShapes };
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
