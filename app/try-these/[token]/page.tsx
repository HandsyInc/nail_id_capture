import { notFound } from "next/navigation";

import { prisma } from "@/lib/prisma";
import { buildTryTheseSheet, FIT_RESULTS } from "@/lib/try-these";
import { submitValidationFeedback } from "./actions";

// PUBLIC (token-gated; not under /dashboard or /measure). Neutral language
// only — no engine reasons, scores, or "HANDSY chose this" ever appears here.
export default async function TryTheseFeedbackPage({
  params,
}: {
  params: { token: string };
}) {
  const feedback = await prisma.validationFeedback.findUnique({
    where: { token: params.token },
    include: {
      client: true,
      lockedPrediction: { include: { resultLinks: { where: { revokedAt: null } } } },
    },
  });
  if (!feedback) notFound();

  if (feedback.status === "SUBMITTED") {
    // Hand the artist back their durable result link rather than dead-ending —
    // submitting feedback must not cost them access to their own sizes.
    const resultLink = feedback.lockedPrediction.resultLinks[0];
    return (
      <main style={{ padding: "1.5rem", maxWidth: 480, margin: "0 auto" }}>
        <h1>Thank you</h1>
        <p>Your feedback has been recorded.</p>
        {resultLink && (
          <p>
            Your fitting list is still available any time at{" "}
            <a href={`/r/${resultLink.token}`}>this link</a>.
          </p>
        )}
      </main>
    );
  }

  const sheet = buildTryTheseSheet(
    feedback.client.name,
    feedback.lockedPrediction.shape === "ALMOND"
      ? "Almond"
      : feedback.lockedPrediction.shape === "COFFIN"
        ? "Coffin"
        : "Stiletto",
    feedback.lockedPrediction.results as any
  );

  const fingers = [...sheet.left, ...sheet.right];

  return (
    <main style={{ padding: "1.25rem", maxWidth: 480, margin: "0 auto", fontSize: "1rem" }}>
      <h1 style={{ fontSize: "1.3rem" }}>
        {sheet.participantLabel} — {sheet.shape}
      </h1>
      <p style={{ color: "#6b7280", fontSize: "0.9rem" }}>
        Quick check-in while your nails are bare. For each finger you tried, pick which
        option you wore and how it fit. Takes about a minute.
      </p>

      <form action={submitValidationFeedback.bind(null, params.token)}>
        {fingers.map((f) => {
          if (f.status.kind !== "options") return null; // nothing to ask about
          return (
            <section
              key={f.handFinger}
              style={{
                border: "1px solid #e5e7eb",
                borderRadius: 8,
                padding: "1rem",
                marginTop: "1rem",
              }}
            >
              <h2 style={{ fontSize: "1.05rem", marginBottom: "0.5rem" }}>{f.label}</h2>

              <p style={{ fontWeight: 600, fontSize: "0.9rem", marginBottom: "0.25rem" }}>
                Which option fit best?
              </p>
              {f.status.options.map((opt) => (
                <label key={opt} style={{ display: "block", padding: "0.4rem 0", fontSize: "0.95rem" }}>
                  <input type="radio" name={`${f.handFinger}.selectedOption`} value={opt} required /> {opt}
                </label>
              ))}

              <p style={{ fontWeight: 600, fontSize: "0.9rem", marginTop: "0.75rem", marginBottom: "0.25rem" }}>
                Fit result
              </p>
              {FIT_RESULTS.map((r) => (
                <label key={r.value} style={{ display: "block", padding: "0.3rem 0", fontSize: "0.95rem" }}>
                  <input type="radio" name={`${f.handFinger}.fitResult`} value={r.value} required /> {r.label}
                </label>
              ))}

              <p style={{ fontWeight: 600, fontSize: "0.9rem", marginTop: "0.75rem", marginBottom: "0.25rem" }}>
                Notes (optional)
              </p>
              <textarea
                name={`${f.handFinger}.notes`}
                rows={2}
                className="handsy-field"
                placeholder="Anything you noticed — fit, comfort, shape…"
                style={{ width: "100%" }}
              />

              <p style={{ fontWeight: 600, fontSize: "0.9rem", marginTop: "0.75rem", marginBottom: "0.25rem" }}>
                Photo (optional)
              </p>
              <input
                type="file"
                name={`${f.handFinger}.photo`}
                accept="image/*"
                capture="environment"
                className="handsy-field"
                style={{ width: "100%" }}
              />
            </section>
          );
        })}

        <button
          type="submit"
          style={{
            marginTop: "1.5rem",
            width: "100%",
            padding: "0.9rem",
            background: "#111827",
            color: "white",
            border: "none",
            borderRadius: 8,
            fontWeight: 600,
            fontSize: "1rem",
          }}
        >
          Submit
        </button>
      </form>
    </main>
  );
}
