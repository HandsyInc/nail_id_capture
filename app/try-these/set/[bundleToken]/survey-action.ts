"use server";

import { prisma } from "@/lib/prisma";
import { captureSessionForBundle } from "@/lib/try-these-survey";

/**
 * End-of-fit-feedback questions (agreed Dec 10, 2026), saved with the
 * tester's capture session as `participantAnswers.afterFeedback`, next to
 * the start- and end-of-capture answers, so one person's before and after
 * sit together. Never touches feedback rows, predictions or the engine.
 */

const CONFIDENCE = new Set(["all_ten", "second_size", "my_brands", "clients_alone", "fast_turnaround", "proven_results", "other"]);
const PRO_INTEREST = new Set(["increased", "not_changed", "decreased"]);
const SHARE = new Set(["yes_name", "yes_anonymous", "no"]);

export type SurveyState = { status: "idle" } | { status: "saved" } | { status: "error"; message: string };

export async function submitFeedbackSurvey(
  bundleToken: string,
  answers: {
    confidence: string[];
    confidenceOther: string;
    proInterest: string | null;
    likelyAfter: number | null;
    share: string | null;
  },
): Promise<SurveyState> {
  try {
    const likely = answers.likelyAfter;
    if (typeof likely !== "number" || !Number.isInteger(likely) || likely < 1 || likely > 10) {
      return { status: "error", message: "Please choose a number from 1 to 10 for the \"how likely\" question." };
    }
    const session = await captureSessionForBundle(bundleToken);
    if (!session) return { status: "error", message: "We couldn't find your capture to save this with. Please try again later." };

    const confidence = Array.from(new Set((answers.confidence ?? []).filter((c) => CONFIDENCE.has(c)))).slice(0, 2);
    const prev = session.participantAnswers && typeof session.participantAnswers === "object" && !Array.isArray(session.participantAnswers)
      ? (session.participantAnswers as Record<string, unknown>)
      : {};
    await prisma.captureSession.update({
      where: { id: session.id },
      data: {
        participantAnswers: {
          ...prev,
          afterFeedback: {
            confidence,
            confidenceOther: confidence.includes("other") && answers.confidenceOther?.trim() ? answers.confidenceOther.trim().slice(0, 300) : null,
            proInterest: answers.proInterest && PRO_INTEREST.has(answers.proInterest) ? answers.proInterest : null,
            likelyAfter: likely,
            share: answers.share && SHARE.has(answers.share) ? answers.share : null,
            bundleToken,
            answeredAt: new Date().toISOString(),
          },
        } as never,
      },
      select: { id: true },
    });
    return { status: "saved" };
  } catch (err) {
    console.error("[try-these/survey] could not save", err);
    return { status: "error", message: "Something went wrong saving your answers. Please try again." };
  }
}
