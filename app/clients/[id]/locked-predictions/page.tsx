import Link from "next/link";
import { notFound } from "next/navigation";

import { getOrCreateArtist } from "@/lib/artist";
import { prisma } from "@/lib/prisma";
import { HAND_FINGERS } from "@/lib/canonical-geometry";
import { isEngineRunAvailable, type EngineFingerResult } from "@/lib/engine-runner";
import { PublicLinkBlock } from "@/components/PublicLinkBlock";
import {
  getCurrentSnapshot,
  listLockedPredictions,
  runEngineForCurrentSnapshot,
  runAllThreeShapes,
} from "../geometry/actions";
import {
  generateValidationFeedbackLink,
  generateCombinedFeedbackLink,
} from "./feedback-actions";

const SHAPE_LABELS: Record<string, string> = {
  ALMOND: "Almond",
  COFFIN: "Coffin",
  STILETTO: "Stiletto",
};
import { generateResultLink } from "./result-actions";

export default async function LockedPredictionsPage({
  params,
}: {
  params: { id: string };
}) {
  const artist = await getOrCreateArtist();

  const client = await prisma.client.findFirst({
    where: { id: params.id, artistId: artist.id },
  });
  if (!client) notFound();

  const [snapshot, predictions] = await Promise.all([
    getCurrentSnapshot(client.id),
    listLockedPredictions(client.id),
  ]);

  // Two independent gates. Approval is the architectural rule (never run the
  // engine from unapproved geometry); availability is an environment fact
  // (the frozen engine is local-only for beta and absent on Vercel).
  const isApproved = snapshot?.status === "APPROVED";
  const engineAvailable = isEngineRunAvailable();
  const canRun = isApproved && engineAvailable;

  // A live combined link for the current snapshot, if one has been minted.
  // Read-only: rendering this never creates or extends a link.
  const bundleRows = snapshot
    ? predictions
        .filter((p) => p.snapshotId === snapshot.id)
        .flatMap((p) =>
          p.validationFeedback
            .filter(
              (vf) =>
                vf.bundleToken !== null &&
                vf.status === "PENDING" &&
                vf.expiresAt.getTime() > Date.now(),
            )
            .map((vf) => ({ vf, shape: p.shape })),
        )
    : [];

  const liveBundle = bundleRows[0]?.vf ?? null;
  const bundleShapes = liveBundle
    ? [
        ...new Set(
          bundleRows
            .filter((r) => r.vf.bundleToken === liveBundle.bundleToken)
            .map((r) => SHAPE_LABELS[r.shape] ?? r.shape),
        ),
      ]
    : [];

  return (
    <main style={{ padding: "2rem", maxWidth: 1100 }}>
      <p>
        <Link href={`/clients/${client.id}`}>← Back to Client</Link>
        {" · "}
        <Link href={`/clients/${client.id}/geometry`}>Geometry Snapshot</Link>
      </p>

      <h1
        style={{
          display: "inline-block",
          padding: "0.3rem 0.75rem",
          background: "#111827",
          color: "white",
          borderRadius: 6,
        }}
      >
        🔒 Locked HANDSY Prediction
      </h1>
      <p style={{ color: "#6b7280", fontSize: "0.9rem", maxWidth: 700 }}>
        This is separate from the manual Recommendation feature on the client page.
        Every row below is an immutable output of the frozen engine, run against a
        specific approved geometry snapshot. Nothing here is ever edited after it is
        written.
      </p>

      {!isApproved && (
        <p style={{ color: "#b45309" }}>
          No approved geometry snapshot yet — approve one on the{" "}
          <Link href={`/clients/${client.id}/geometry`}>Geometry Snapshot</Link> screen
          before running the engine.
        </p>
      )}

      {isApproved && !engineAvailable && (
        <p style={{ color: "#b45309" }}>
          The frozen engine isn&apos;t available in this environment. Engine runs are
          local-only for beta — run them from a founder machine that has the frozen
          engine file. Locked predictions already created are shown below and remain
          fully readable and shareable from here.
        </p>
      )}

      {canRun && (
        <form
          action={async (formData: FormData) => {
            "use server";
            const shape = String(formData.get("shape")) as "ALMOND" | "COFFIN" | "STILETTO";
            await runEngineForCurrentSnapshot(client.id, shape);
          }}
          style={{ marginBottom: "1.5rem" }}
        >
          <p style={{ fontSize: "0.85rem" }}>
            Running against snapshot version {snapshot!.version} (approved{" "}
            {snapshot!.approvedAt?.toLocaleString()})
          </p>
          <select name="shape" defaultValue="COFFIN" style={{ marginRight: "0.5rem" }}>
            <option value="ALMOND">Almond</option>
            <option value="COFFIN">Coffin</option>
            <option value="STILETTO">Stiletto</option>
          </select>
          <button
            type="submit"
            style={{
              padding: "0.5rem 1rem",
              background: "#111827",
              color: "white",
              borderRadius: 6,
              border: "none",
              fontWeight: 600,
            }}
          >
            Run Frozen Engine
          </button>
        </form>
      )}

      {canRun && (
        <form
          action={async () => {
            "use server";
            await runAllThreeShapes(client.id);
          }}
          style={{ marginBottom: "1.5rem" }}
        >
          <button
            type="submit"
            style={{
              padding: "0.5rem 1rem",
              background: "#4c1d95",
              color: "white",
              borderRadius: 6,
              border: "none",
              fontWeight: 600,
            }}
          >
            Run All Three Shapes (Almond + Coffin + Stiletto)
          </button>
        </form>
      )}

      {/*
        The normal way to send an artist their fitting work: ONE link
        covering every shape locked against the approved snapshot, with a
        single Submit at the end. The per-prediction links further down are
        kept for the single-style case and for anything already sent.
      */}
      {isApproved && snapshot && predictions.some((p) => p.snapshotId === snapshot.id) && (
        <section
          style={{
            border: "1px solid #0f766e",
            background: "#042f2e",
            borderRadius: 10,
            padding: "1rem 1.25rem",
            marginBottom: "1.5rem",
          }}
        >
          <h2 style={{ fontSize: "1rem", margin: 0, marginBottom: "0.35rem" }}>
            Combined Try These + Feedback link
          </h2>
          <p style={{ fontSize: "0.85rem", color: "#99f6e4", marginTop: 0 }}>
            One link showing every shape locked against snapshot v{snapshot.version}, with a
            single Submit. Each style&apos;s answers are still recorded against its own locked
            prediction.
          </p>

          {liveBundle ? (
            <>
              <div style={{ margin: "0.75rem 0" }}>
                {/* Display only — this bundle token already exists and is unchanged. */}
                <PublicLinkBlock
                  path={`/try-these/set/${liveBundle.bundleToken}`}
                  label="🔗 Send this to the artist"
                  tone="dark"
                />
              </div>
              <p style={{ fontSize: "0.78rem", color: "#5eead4", margin: 0 }}>
                Covers {bundleShapes.join(", ")} · expires{" "}
                {liveBundle.expiresAt.toLocaleDateString()}
              </p>
            </>
          ) : (
            <form action={generateCombinedFeedbackLink.bind(null, client.id, snapshot.id)}>
              <button
                type="submit"
                style={{
                  padding: "0.5rem 1rem",
                  background: "#0f766e",
                  color: "white",
                  borderRadius: 6,
                  border: "none",
                  fontWeight: 600,
                  fontSize: "0.875rem",
                }}
              >
                Generate Combined Try These Link
              </button>
            </form>
          )}
        </section>
      )}

      {predictions.length === 0 && <p>No locked predictions yet.</p>}

      {predictions.map((pred) => {
        const results = pred.results as unknown as Record<string, EngineFingerResult>;
        return (
          <section
            key={pred.id}
            style={{
              border: "1px solid #e5e7eb",
              borderRadius: 8,
              padding: "1rem",
              marginBottom: "1.5rem",
            }}
          >
            <h2 style={{ fontSize: "1.1rem" }}>
              {pred.shape} — run {pred.runAt.toLocaleString()}
            </h2>
            <p style={{ fontSize: "0.8rem", color: "#6b7280", fontFamily: "monospace" }}>
              {pred.engineIdentifier}
              <br />
              SHA-256: {pred.engineFileSha256}
              <br />
              snapshot version: {pred.snapshot.version} (approved{" "}
              {pred.snapshot.approvedAt?.toLocaleString()})
            </p>

            <table style={{ borderCollapse: "collapse", width: "100%", fontSize: "0.85rem" }}>
              <thead>
                <tr>
                  <th style={cellStyle}>Finger</th>
                  <th style={cellStyle}>Recommendation</th>
                  <th style={cellStyle}>Size</th>
                  <th style={cellStyle}>Reason</th>
                  <th style={cellStyle}>Detail</th>
                </tr>
              </thead>
              <tbody>
                {HAND_FINGERS.map((hf) => {
                  const r = results[hf];
                  if (r?.excluded) {
                    return (
                      <tr key={hf} style={{ background: "#fef2f2" }}>
                        <td style={{ ...cellStyle, fontWeight: 600 }}>{hf.replace("_", " ")}</td>
                        <td colSpan={4} style={{ ...cellStyle, color: "#991b1b", fontStyle: "italic" }}>
                          Excluded — finger unavailable (engine not run for this finger)
                        </td>
                      </tr>
                    );
                  }
                  return (
                    <tr key={hf}>
                      <td style={{ ...cellStyle, fontWeight: 600 }}>{hf.replace("_", " ")}</td>
                      <td style={cellStyle}>{r?.recommendation ?? "—"}</td>
                      <td style={cellStyle}>{r?.recommended_size ?? "—"}</td>
                      <td style={cellStyle}>{r?.reason_code ?? "—"}</td>
                      <td style={cellStyle}>{detailText(r)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <div style={{ marginTop: "0.75rem", paddingTop: "0.75rem", borderTop: "1px solid #f1f5f9" }}>
              {(() => {
                const live = pred.resultLinks.find((l) => !l.revokedAt);
                if (!live) {
                  return (
                    <form action={generateResultLink.bind(null, client.id, pred.id)}>
                      <button
                        type="submit"
                        style={{
                          padding: "0.4rem 0.8rem",
                          background: "#1d4ed8",
                          color: "white",
                          borderRadius: 6,
                          border: "none",
                          fontWeight: 600,
                          fontSize: "0.8rem",
                        }}
                      >
                        Generate Artist Result Link
                      </button>
                    </form>
                  );
                }
                return (
                  <div style={{ margin: "0 0 0.5rem" }}>
                    {/* Display only — this result token already exists and is unchanged. */}
                    <PublicLinkBlock
                      path={`/r/${live.token}`}
                      label="🔗 Artist result link"
                      tone="dark"
                    />
                  </div>
                );
              })()}
            </div>

            {/*
              Single-style links are kept working but tucked away: the
              combined link at the top of the page is the normal action now,
              and two competing "generate a link" buttons on one screen is
              how a founder sends the wrong one.
            */}
            <details style={{ marginTop: "0.5rem" }}>
              <summary style={{ cursor: "pointer", fontSize: "0.8rem", color: "#6b7280" }}>
                Single-style feedback (optional)
              </summary>
              <div style={{ marginTop: "0.5rem" }}>
                {pred.validationFeedback.filter((vf) => vf.bundleToken === null).length === 0 ? (
                  <form action={generateValidationFeedbackLink.bind(null, client.id, pred.id)}>
                    <button
                      type="submit"
                      style={{
                        padding: "0.4rem 0.8rem",
                        background: "#334155",
                        color: "white",
                        borderRadius: 6,
                        border: "none",
                        fontWeight: 600,
                        fontSize: "0.8rem",
                      }}
                    >
                      Generate single-style link for this shape
                    </button>
                  </form>
                ) : (
                  pred.validationFeedback
                    .filter((vf) => vf.bundleToken === null)
                    .map((vf) => (
                      <div key={vf.id} style={{ marginBottom: "0.85rem" }}>
                        <p style={{ fontSize: "0.8rem", margin: "0 0 0.35rem" }}>
                          {vf.status === "SUBMITTED" ? "\u2705 submitted" : "\u23f3 pending"}
                          {vf.status === "SUBMITTED" && (
                            <>
                              {"  "}
                              <Link href={`/clients/${client.id}/feedback`}>
                                view responses →
                              </Link>
                            </>
                          )}
                        </p>
                        {/* Display only — this feedback token already exists and is unchanged. */}
                        <PublicLinkBlock path={`/try-these/${vf.token}`} tone="dark" />
                      </div>
                    ))
                )}

                {pred.validationFeedback.some((vf) => vf.bundleToken !== null) && (
                  <p style={{ fontSize: "0.75rem", color: "#6b7280", marginBottom: 0 }}>
                    This shape is also covered by the combined link above.
                  </p>
                )}
              </div>
            </details>
          </section>
        );
      })}
    </main>
  );
}

const cellStyle: React.CSSProperties = {
  border: "1px solid #e5e7eb",
  padding: "0.35rem 0.5rem",
  textAlign: "left",
};

/**
 * MEASUREMENT_TIE detail text, spelled out with the two actual tied
 * candidates when available (tied_candidates is only present on results
 * produced by the updated engine-runner). Older locked predictions fall
 * back to the engine's original sentence, since they're immutable and were
 * saved before this field existed.
 */
function detailText(r: EngineFingerResult | undefined): string {
  if (!r) return "";
  if (r.reason_code === "MEASUREMENT_TIE" && r.tied_candidates) {
    const { Natural, Sculpted } = r.tied_candidates;
    return `Tied: Natural size ${Natural.size} vs Sculpted size ${Sculpted.size} — difference is within measurement repeatability.`;
  }
  return r.detail ?? "";
}
