import { notFound } from "next/navigation";

import { prisma } from "@/lib/prisma";
import { buildTryTheseSheet, FIT_INSTRUCTIONS, type TryTheseFinger } from "@/lib/try-these";
import { closeCallAlternates } from "@/lib/close-call-alternates";

/**
 * PUBLIC, token-gated, READ-ONLY — the artist's durable result link.
 *
 * Deliberately narrow in what it can reach: it loads exactly one
 * LockedPrediction's `results` JSON and the client's display name. It never
 * queries CaptureImage, GeometryPackage, or CanonicalGeometrySnapshot, so
 * founder measurement images and geometry values are not merely hidden from
 * the markup — they are never fetched. No engine reason codes, scores,
 * margins, hashes, or snapshot versions appear here either.
 *
 * Unlike /try-these/[token] this page has no form and does not close after
 * use, so the artist keeps their sizes indefinitely.
 */
export default async function ResultPage({ params }: { params: { token: string } }) {
  const link = await prisma.resultLink.findUnique({
    where: { token: params.token },
    select: {
      revokedAt: true,
      client: { select: { name: true } },
      lockedPrediction: {
        select: {
          id: true,
          shape: true,
          results: true,
          validationFeedback: { select: { token: true, status: true } },
        },
      },
    },
  });

  if (!link || link.revokedAt) notFound();

  const shape =
    link.lockedPrediction.shape === "ALMOND"
      ? "Almond"
      : link.lockedPrediction.shape === "COFFIN"
        ? "Coffin"
        : "Stiletto";

  const sheet = buildTryTheseSheet(
    link.client.name,
    shape,
    link.lockedPrediction.results as any,
    closeCallAlternates(link.lockedPrediction.id)
  );

  // Offer the feedback form only while one is outstanding.
  const pendingFeedback = link.lockedPrediction.validationFeedback.find(
    (f) => f.status === "PENDING"
  );

  return (
    <main style={{ padding: "1.25rem", maxWidth: 560, margin: "0 auto", lineHeight: 1.5 }}>
      <h1 style={{ fontSize: "1.4rem", marginBottom: "0.25rem" }}>
        {sheet.participantLabel} — {sheet.shape}
      </h1>
      <p style={{ color: "#6b7280", fontSize: "0.9rem", marginTop: 0 }}>
        Your fitting list. This page stays available — you can come back to it any time.
      </p>

      <Hand title="Left Hand" fingers={sheet.left} />
      <Hand title="Right Hand" fingers={sheet.right} />

      {(sheet.hasExcluded || sheet.hasNeedsReview) && (
        <p style={{ fontSize: "0.85rem", color: "#6b7280" }}>
          {sheet.hasExcluded && <>Some fingers were set aside this round. </>}
          {sheet.hasNeedsReview && <>Some fingers don&apos;t have an option yet — check with your fitter.</>}
        </p>
      )}

      <section style={{ marginTop: "2rem" }}>
        <h2 style={{ fontSize: "1.15rem" }}>How to use this list</h2>
        {FIT_INSTRUCTIONS.map((step) => (
          <div key={step.heading} style={{ marginBottom: "1rem" }}>
            <p style={{ fontWeight: 600, margin: "0 0 0.15rem" }}>{step.heading}</p>
            <p style={{ margin: 0, fontSize: "0.95rem", color: "#374151" }}>{step.body}</p>
          </div>
        ))}
      </section>

      {pendingFeedback && (
        <section
          style={{
            marginTop: "2rem",
            padding: "1rem",
            border: "1px solid #99f6e4",
            background: "#f0fdfa",
            borderRadius: 8,
          }}
        >
          <p style={{ fontWeight: 600, margin: "0 0 0.35rem" }}>Once you&apos;ve tried these</p>
          <p style={{ margin: "0 0 0.75rem", fontSize: "0.95rem" }}>
            Let us know how each one fit. It takes about a minute.
          </p>
          <a
            href={`/try-these/${pendingFeedback.token}`}
            style={{
              display: "inline-block",
              padding: "0.6rem 1rem",
              background: "#0f766e",
              color: "white",
              borderRadius: 6,
              textDecoration: "none",
              fontWeight: 600,
            }}
          >
            Give feedback →
          </a>
        </section>
      )}
    </main>
  );
}

function Hand({ title, fingers }: { title: string; fingers: TryTheseFinger[] }) {
  return (
    <section style={{ marginTop: "1.5rem" }}>
      <h2 style={{ fontSize: "1.15rem", marginBottom: "0.5rem" }}>{title}</h2>
      <table style={{ borderCollapse: "collapse", width: "100%", fontSize: "0.95rem" }}>
        <tbody>
          {fingers.map((f) => (
            <tr key={f.handFinger} style={{ borderBottom: "1px solid #e5e7eb" }}>
              <td style={{ padding: "0.55rem 0.5rem 0.55rem 0", fontWeight: 600, width: "40%" }}>
                {f.label.split(" ")[1]}
              </td>
              <td style={{ padding: "0.55rem 0" }}>{tryText(f)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function tryText(f: TryTheseFinger) {
  switch (f.status.kind) {
    case "excluded":
      return <em style={{ color: "#6b7280" }}>Not included this round</em>;
    case "needs_review":
      return <em style={{ color: "#6b7280" }}>Check with your fitter</em>;
    case "options":
      return f.status.options.join(" or ");
  }
}
