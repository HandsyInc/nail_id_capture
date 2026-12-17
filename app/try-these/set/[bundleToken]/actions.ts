"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/prisma";
import { uploadToR2 } from "@/lib/r2";
import { HAND_FINGERS } from "@/lib/canonical-geometry";
import { buildTryTheseFinger } from "@/lib/try-these";
import { cohort3TipSet } from "@/lib/cohort3-tip-sets";
import {
  CANDIDATE_REFS,
  DIFFERENCE_WHERE,
  FIT_FAILURE_REASONS,
  ISSUE_WHERE,
  REASONS_WITH_WHERE,
  WEAR_AS_IS,
  APPLICATION_METHODS,
  SIZING_HABITS,
  STYLE_META_KEY,
  USUAL_SIZE_CHOICES,
  type CandidateEvaluation,
  type FitLevel,
  type FingerFeedback,
  type StyleMeta,
  type WearAsIs,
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

const VALID_WHERE = new Set(DIFFERENCE_WHERE.map((w) => w.value));
const VALID_REASONS = new Set<string>(FIT_FAILURE_REASONS.map((r) => r.value));
const VALID_ISSUE_WHERE = new Set<string>(ISSUE_WHERE.map((w) => w.value));
const VALID_WEAR = new Set<string>(WEAR_AS_IS.map((w) => w.value));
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
      include: {
        lockedPrediction: { include: { snapshot: { select: { captureSessionId: true } } } },
      },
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
    const handRaw = str(formData, "__wearer.writingHand");
    const writingHand = ["right", "left", "both"].includes(handRaw) ? handRaw : null;
    const sidesRaw = str(formData, "__wearer.deepSides");
    const deepSides = ["yes", "a_little", "no", "not_sure"].includes(sidesRaw) ? sidesRaw : null;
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
          writingHand,
          deepSides,
        },
      };

      if (!styleNotTried) {
        const results = row.lockedPrediction.results as Record<string, unknown>;
        const tipSets = cohort3TipSet(
          row.lockedPrediction.snapshot?.captureSessionId,
          row.lockedPrediction.shape,
        );

        for (const hf of HAND_FINGERS) {
          const finger = buildTryTheseFinger(hf, results[hf] as never, undefined, tipSets[hf]);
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

            // One tick list per tip. For "did not fit" and "close" the ticks
            // are failure reasons; for "fits" they are optional observations,
            // stored apart so failureReasons stays empty for a tip that fitted.
            const ticked = formData
              .getAll(`${prefix}.${candidate}.reasons`)
              .map((v) => String(v))
              .filter((v) => VALID_REASONS.has(v));
            const failureReasons = fitLevel !== "fits" ? ticked : [];
            const observations = fitLevel === "fits" ? ticked : [];

            // Where along the nail each ticked reason was noticed (Dec 16 2026).
            const reasonWhere: Record<string, string[]> = {};
            for (const reason of ticked) {
              if (!REASONS_WITH_WHERE.includes(reason)) continue;
              const places = formData
                .getAll(`${prefix}.${candidate}.where.${reason}`)
                .map((v) => String(v))
                .filter((v) => VALID_ISSUE_WHERE.has(v));
              if (places.length > 0) reasonWhere[reason] = places;
            }

            // "Would you wear it exactly as it is?" Asked only for a tip the
            // wearer would wear at all ("fits" or "close").
            const wearRaw = str(formData, `${prefix}.${candidate}.wearAsIs`);
            const wearAsIs =
              fitLevel !== "no_fit" && VALID_WEAR.has(wearRaw) ? (wearRaw as WearAsIs) : null;

            evaluations.push({
              candidate,
              label,
              fits: fitLevel !== "no_fit",
              fitLevel,
              failureReasons,
              ...(wearAsIs ? { wearAsIs } : {}),
              ...(observations.length > 0 ? { observations } : {}),
              ...(Object.keys(reasonWhere).length > 0 ? { reasonWhere } : {}),
            });
          }

          // Cohort 3+: tips the wearer doesn't own, which tip fits better, and where.
          const notOwned = CANDIDATE_REFS.filter(
            (c) => str(formData, `${prefix}.${c}.notOwned`) === "on",
          );
          const prefRaw = str(formData, `${prefix}.preference`);
          const preference =
            prefRaw === "same" || prefRaw === "neither" || CANDIDATE_REFS.includes(prefRaw as never)
              ? prefRaw
              : null;
          const differenceWhere = formData
            .getAll(`${prefix}.differenceWhere`)
            .map((v) => String(v))
            .filter((v) => VALID_WHERE.has(v));
          const diffRaw = str(formData, `${prefix}.differenceNote`).trim();
          const differenceNote = diffRaw ? diffRaw.slice(0, 1000) : null;

          const noUsualSize = str(formData, `${prefix}.noUsualSize`) === "on";
          const usualOnly = sizePair(formData, `${prefix}.usualSize`);
          if (evaluations.length === 0 && notOwned.length === 0 && !preference && usualOnly.length === 0 && !noUsualSize)
            continue; // finger untouched — not recorded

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

          items[hf] = {
            evaluations,
            knownGoodSize,
            usualSizes,
            notes,
            photoKey,
            notOwned,
            preference,
            differenceWhere,
            differenceNote,
            noUsualSize,
          };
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
