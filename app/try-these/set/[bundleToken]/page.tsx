import { notFound } from "next/navigation";

import { prisma } from "@/lib/prisma";
import { buildTryTheseSheet, FIT_INSTRUCTIONS } from "@/lib/try-these";
import { closeCallAlternates } from "@/lib/close-call-alternates";
import {
  BundleFeedbackForm,
  FittingList,
  type BundleShape,
} from "@/components/try-these/BundleFeedbackForm";
import { FeedbackSurvey } from "@/components/try-these/FeedbackSurvey";
import { captureSessionForBundle } from "@/lib/try-these-survey";

/**
 * PUBLIC, token-gated — the consolidated Try These + Feedback page.
 *
 * A thin server shell: it resolves the bundle, shapes the data, and hands
 * off to a client component that owns all form state. Success, failure and
 * the pending state are decided client-side from what the server action
 * returns, which is what stops the submit button hanging on "Sending…".
 *
 * Deliberately narrow in what it reads: each shape's `results` JSON and the
 * client's display name. It never queries CaptureImage, GeometryPackage or
 * CanonicalGeometrySnapshot, so measurement images and geometry values are
 * never fetched. The engine is never invoked — these predictions were
 * locked earlier and are read verbatim.
 */

export const dynamic = "force-dynamic";

/**
 * A three-shape submit can upload several photos to R2 in one request.
 * The platform default (10s) is tight for that on a phone connection, and
 * a timeout would look to the artist exactly like the silent failure we
 * just fixed. 60s is the ceiling on the current plan.
 */
export const maxDuration = 60;

const SHAPE_LABEL = {
  ALMOND: "Almond",
  COFFIN: "Coffin",
  STILETTO: "Stiletto",
} as const;

const SHAPE_ORDER: (keyof typeof SHAPE_LABEL)[] = ["ALMOND", "COFFIN", "STILETTO"];

export default async function TryTheseBundlePage({
  params,
}: {
  params: { bundleToken: string };
}) {
  const rows = await prisma.validationFeedback.findMany({
    where: { bundleToken: params.bundleToken },
    include: {
      client: { select: { name: true } },
      lockedPrediction: {
        select: {
          id: true,
          shape: true,
          results: true,
          resultLinks: { where: { revokedAt: null }, select: { token: true } },
        },
      },
    },
  });

  if (rows.length === 0) notFound();

  const clientName = rows[0].client.name;
  const resultLinkToken =
    rows.flatMap((r) => r.lockedPrediction.resultLinks).find((l) => l?.token)?.token ?? null;

  if (rows[0].expiresAt.getTime() <= Date.now()) {
    return (
      <main style={{ padding: "1.5rem", maxWidth: 480, margin: "0 auto" }}>
        <h1>This link has expired</h1>
        <p>Ask your nail artist to send a new one — it only takes them a moment.</p>
      </main>
    );
  }

  const shapes: BundleShape[] = [...rows]
    .sort(
      (a, b) =>
        SHAPE_ORDER.indexOf(a.lockedPrediction.shape as keyof typeof SHAPE_LABEL) -
        SHAPE_ORDER.indexOf(b.lockedPrediction.shape as keyof typeof SHAPE_LABEL),
    )
    .map((row) => {
      const shapeLabel = SHAPE_LABEL[row.lockedPrediction.shape as keyof typeof SHAPE_LABEL];
      const sheet = buildTryTheseSheet(
        clientName,
        shapeLabel,
        row.lockedPrediction.results as never,
        closeCallAlternates(row.lockedPrediction.id),
      );
      return {
        rowToken: row.token,
        shape: shapeLabel,
        submitted: row.status === "SUBMITTED",
        fingers: [...sheet.left, ...sheet.right]
          .filter((f) => f.status.kind === "options")
          .map((f) => ({
            handFinger: f.handFinger,
            label: f.label,
            options: f.status.kind === "options" ? [...f.status.options] : [],
          })),
      };
    });

  // End-of-feedback questions: already answered for this link?
  const session = await captureSessionForBundle(params.bundleToken);
  const answers = session?.participantAnswers as Record<string, unknown> | null | undefined;
  const surveyDone = !!answers && typeof answers === "object" && !!answers.afterFeedback;

  if (rows.every((r) => r.status === "SUBMITTED")) {
    return (
      <main style={{ padding: "1.5rem", maxWidth: 480, margin: "0 auto" }}>
        <h1>Thank you</h1>
        <p>Your feedback has been recorded for all styles.</p>
        <FeedbackSurvey bundleToken={params.bundleToken} alreadyAnswered={surveyDone} />
        <FittingList shapes={shapes} resultLinkToken={resultLinkToken} />
      </main>
    );
  }

  return (
    <main style={{ padding: "1.25rem", maxWidth: 560, margin: "0 auto", fontSize: "1rem" }}>
      <h1 style={{ fontSize: "1.3rem" }}>Try These — {clientName}</h1>
      <p style={{ color: "#9ca3af", fontSize: "0.9rem" }}>
        {shapes.length} style{shapes.length === 1 ? "" : "s"} to try. Work through them in any
        order, then send everything at once. For each finger, tell us which option you tried and
        how it went — if you tried both, you can rate both.
      </p>

      <section
        style={{
          border: "1px solid #374151",
          borderRadius: 8,
          padding: "0.9rem 1rem",
          margin: "1rem 0",
        }}
      >
        {FIT_INSTRUCTIONS.map((ins) => (
          <div key={ins.heading} style={{ marginBottom: "0.6rem" }}>
            <p style={{ fontWeight: 600, fontSize: "0.9rem", margin: 0 }}>{ins.heading}</p>
            <p style={{ fontSize: "0.85rem", color: "#9ca3af", margin: 0 }}>{ins.body}</p>
          </div>
        ))}
      </section>

      <BundleFeedbackForm
        bundleToken={params.bundleToken}
        shapes={shapes}
        resultLinkToken={resultLinkToken}
        surveyDone={surveyDone}
      />
    </main>
  );
}
