import Link from "next/link";
import { COHORTS, CURRENT_COHORT } from "@/lib/cohort";
import { notFound } from "next/navigation";

import { getOrCreateArtist } from "@/lib/artist";
import { prisma } from "@/lib/prisma";
import { publicUrl } from "@/lib/public-url";
import { UNUSABLE_REASON_LABELS } from "@/lib/measure/unusable";
import { readRecaptureTargetsFromUnusable } from "@/lib/measure/unusable-server";
import { PublicLinkBlock } from "@/components/PublicLinkBlock";

import { RecommendationForm } from "./RecommendationForm";
import {
  renameClient,
  createRecommendation,
  startCaptureSession,
  startRecaptureSession,
  deleteUnusedCaptureLink,
  deleteEmptyClient,
} from "./actions";

/**
 * Absolute capture URL when a public origin is configured, otherwise the
 * relative path.
 *
 * The fallback is deliberately the old behaviour rather than an error: a
 * missing NEXT_PUBLIC_APP_URL must not stop a founder opening the capture
 * flow on their own machine. The copyable link above the button states the
 * misconfiguration plainly, so the full URL is never silently wrong.
 */
function captureHref(token: string): string {
  const link = publicUrl(`/capture-v2?token=${token}`);
  return link.ok ? link.url : `/capture-v2?token=${token}`;
}

export default async function ClientPage({
  params,
}: {
  params: { id: string };
}) {
  const artist = await getOrCreateArtist();

  const client = await prisma.client.findFirst({
    where: {
      id: params.id,
      artistId: artist.id,
    },
    include: {
  captureSessions: {
  orderBy: {
    createdAt: "desc",
  },
  include: {
    images: true,
  },
},

  recommendations: {
    include: {
      product: true,
    },
    orderBy: {
      createdAt: "desc",
    },
  },
},
  });

  if (!client) {
    notFound();
  }

  // Unusable marks made during measurement, collapsed into recapture targets.
  // Scoped to the submitted INITIAL session — the one the measurements ran
  // against. Empty for every client with none, so this stays invisible
  // unless something was actually marked.
  const measuredSession = client.captureSessions.find(
    (s: any) => s.type === "INITIAL" && s.status === "SUBMITTED",
  );
  const unusableTargets = measuredSession
    ? await readRecaptureTargetsFromUnusable(measuredSession.id)
    : [];
const products = await prisma.product.findMany({
  where: {
    isActive: true,
  },
  orderBy: [
    { brand: "asc" },
    { productLine: "asc" },
    { shape: "asc" },
  ],
});
  return (
    <main style={{ padding: "2rem" }}>
      <p>
        <Link href="/dashboard">← Back to Dashboard</Link>
      </p>

      <h1>{client.name}</h1>

      <form action={renameClient.bind(null, client.id)} style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", margin: "0.5rem 0 1rem" }}>
        <input name="name" defaultValue={client.name} aria-label="Client name" placeholder="Name" className="handsy-field" style={{ padding: "0.35rem 0.6rem", borderRadius: 6, minWidth: 200 }} />
        <input name="email" type="email" defaultValue={client.email ?? ""} aria-label="Client email" placeholder="Email" className="handsy-field" style={{ padding: "0.35rem 0.6rem", borderRadius: 6, minWidth: 240 }} />
        <button type="submit" style={{ padding: "0.35rem 0.9rem", borderRadius: 6, background: "#8b5cf6", color: "white" }}>Save</button>
      </form>

      <p>Email: {client.email}</p>
      {client.captureSessions.length === 0 && (
        <form action={deleteEmptyClient.bind(null, client.id)} style={{ margin: "0.5rem 0" }}>
          <button type="submit" style={{ fontSize: 13, color: "#fca5a5" }}>Delete this client (no captures or links)</button>
        </form>
      )}
      <p>Status: {client.status}</p>

      <div
        style={{
          margin: "1rem 0",
          padding: "0.75rem 1rem",
          border: "1px solid #e5e7eb",
          borderRadius: 8,
          background: "#f9fafb",
          color: "#111827",
        }}
      >
        <strong>Founder bridge (Roadmap Step 1):</strong>{" "}
        <Link href={`/clients/${client.id}/geometry`}>Geometry Snapshot</Link>
        {" · "}
        <Link href={`/clients/${client.id}/locked-predictions`}>
          🔒 Locked HANDSY Predictions
        </Link>
        {" · "}
        <Link href={`/clients/${client.id}/feedback`}>Try These — Feedback</Link>
      </div>

      <form action={startCaptureSession.bind(null, client.id)}>
        <label>
          Round:{" "}
          <select name="cohort" defaultValue={CURRENT_COHORT} style={{ color: "#111827", marginRight: 8 }}>
            {COHORTS.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>
        <button type="submit">Start Capture Session</button>
      </form>

      <section style={{ marginTop: "2rem" }}>
  <h2>Capture Sessions</h2>

  {client.captureSessions.length === 0 ? (
    <p>No capture sessions yet.</p>
  ) : (
    <ul>
      {client.captureSessions.map((session: any) => (
  <li key={session.id} style={{ marginBottom: "1rem" }}>
    <p>
      <strong>{session.cohort || "No round"}</strong> · {session.status} — {session.createdAt.toLocaleDateString()}
    </p>
    {session.status === "PENDING" && session.images.length === 0 && (
      <form action={deleteUnusedCaptureLink.bind(null, client.id, session.id)}>
        <button type="submit" style={{ fontSize: 13 }}>Remove this unused link</button>
      </form>
    )}

    {session.captureLinkToken ? (
      <div>
        {/*
          The participant-facing capture link, as a complete public URL.

          It used to be rendered only as the relative href below, which the
          browser resolves against whatever origin the DASHBOARD is open on.
          The founder dashboard runs locally (engine runs are local-only), so
          that produced http://localhost:3000/capture-v2?token=… — a link no
          participant can open, requiring the host to be swapped by hand every
          time. The origin now comes from NEXT_PUBLIC_APP_URL instead of from
          the current page. Display only: the token is untouched.
        */}
        <div style={{ marginTop: "0.5rem", marginBottom: "0.75rem" }}>
          <PublicLinkBlock
            path={`/capture-v2?token=${session.captureLinkToken}`}
            label="📱 Capture link — send this to the participant"
            tone="dark"
          />
        </div>

        <a
  // Same absolute URL as above when configured, so this button and the
  // copyable link can never point at different hosts. Falls back to the
  // relative path only when no public origin is set.
  href={captureHref(session.captureLinkToken)}
  target="_blank"
  rel="noreferrer"
  style={{
    display: "inline-block",
    marginTop: "0.5rem",
    padding: "6px 10px",
    background: "#0f172a",
    color: "white",
    borderRadius: "6px",
    textDecoration: "none",
  }}
>
  Open Capture Link
</a>

<Link
  href={`/dashboard/captures/${session.id}`}
  style={{
    display: "inline-block",
    marginTop: "0.5rem",
    marginLeft: "0.5rem",
    padding: "6px 10px",
    background: "#334155",
    color: "white",
    borderRadius: "6px",
    textDecoration: "none",
  }}
>
  View Submitted Capture
</Link>

<p style={{ marginTop: "0.5rem" }}>
  Expires: ...
</p>

        <p style={{ marginTop: "0.5rem" }}>
          Expires:{" "}
          {session.captureLinkExpiresAt
            ? session.captureLinkExpiresAt.toLocaleDateString()
            : "No expiration"}
        </p>
      </div>
    ) : (
      <p style={{ color: "#999" }}>
        No capture link generated.
      </p>
    )}
  </li>
))}
    </ul>
  )}
  <section style={{ marginTop: "2rem" }}>
  <h2>Request Recapture</h2>

  {/*
    Fingers marked unusable during measurement, with the exact replacement
    views their stages need. Read-only: this lists what to ask for, it does
    not request anything — the founder still fills in the form below.

    Deliberately not auto-submitted. Requesting a recapture creates a real
    session and a link a participant will act on; that stays a deliberate
    press, not a side effect of a measurement-time click.
  */}
  {unusableTargets.length > 0 && (
    <div
      style={{
        margin: "0.75rem 0 1rem",
        padding: "0.75rem 1rem",
        border: "1px solid #b45309",
        background: "#2b1a02",
        borderRadius: 8,
      }}
    >
      <div style={{ color: "#fbbf24", fontWeight: 600, fontSize: "0.9rem" }}>
        {unusableTargets.length} finger{unusableTargets.length === 1 ? "" : "s"} marked unusable
        during measurement
      </div>
      <ul style={{ margin: "0.5rem 0 0", paddingLeft: "1.1rem", fontSize: "0.85rem" }}>
        {unusableTargets.map((t) => (
          <li key={`${t.hand}_${t.finger}`} style={{ marginBottom: "0.25rem" }}>
            <strong>
              {t.hand} {t.finger}
            </strong>{" "}
            — needs {t.views.join(", ")}
            <span style={{ color: "#9ca3af" }}>
              {" "}
              ({t.reasons
                .map(
                  (r) =>
                    `${r.stage}: ${UNUSABLE_REASON_LABELS[r.reason]}${r.note ? ` — ${r.note}` : ""}`,
                )
                .join("; ")}
              )
            </span>
          </li>
        ))}
      </ul>
      <div style={{ marginTop: "0.5rem", color: "#9ca3af", fontSize: "0.78rem" }}>
        No measurements were recorded for these. Use the form below to request replacements —
        tick each one below; the retake link asks only for the photos you tick.
      </div>
    </div>
  )}

  {client.captureSessions.filter(
  (session: any) => session.type === "INITIAL" && session.status === "SUBMITTED"
).length === 0 ? (
    <p>No parent capture session available yet.</p>
  ) : (
    <form
      action={async (formData) => {
        "use server";

        const parentCaptureSessionId = String(formData.get("parentCaptureSessionId"));
        const recaptureReason = String(formData.get("recaptureReason")) as
          | "PHOTO_ISSUE"
          | "MEASUREMENT_CONFIRMATION"
          | "OTHER";
        const recaptureNote = String(formData.get("recaptureNote") || "");

        // One target per ticked finger, each with the ticked photo types.
        const views = (["TOP", "FRONT", "SIDE"] as const).filter(
          (v) => formData.get(`view_${v}`) === "on",
        );
        const recaptureTargets = (["LEFT", "RIGHT"] as const).flatMap((h) =>
          (["THUMB", "INDEX", "MIDDLE", "RING", "PINKY"] as const)
            .filter((f) => formData.get(`finger_${h}_${f}`) === "on")
            .map((f) => ({ hand: h, finger: f, views: [...views] })),
        );
        if (recaptureTargets.length === 0 || views.length === 0) {
          throw new Error("Tick at least one finger and one photo type for the retake.");
        }

        await startRecaptureSession({
          clientId: client.id,
          parentCaptureSessionId,
          recaptureReason,
          recaptureNote,
          recaptureTargets,
        });
      }}
    >
      <input
        type="hidden"
        name="parentCaptureSessionId"
        value={client.captureSessions.find((session: any) => session.type === "INITIAL" && session.status === "SUBMITTED")?.id}
      />

      <p style={{ marginBottom: "0.25rem" }}>Fingers to retake (tick all that apply):</p>
      <table style={{ borderCollapse: "collapse", marginBottom: "0.75rem" }}>
        <thead>
          <tr>
            <th></th>
            {["Thumb", "Index", "Middle", "Ring", "Pinky"].map((f) => (
              <th key={f} style={{ padding: "2px 8px", fontWeight: 500 }}>{f}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(["LEFT", "RIGHT"] as const).map((h) => (
            <tr key={h}>
              <td style={{ paddingRight: "8px" }}>{h === "LEFT" ? "Left hand" : "Right hand"}</td>
              {(["THUMB", "INDEX", "MIDDLE", "RING", "PINKY"] as const).map((f) => (
                <td key={f} style={{ textAlign: "center" }}>
                  <input
                    type="checkbox"
                    name={`finger_${h}_${f}`}
                    aria-label={`${h} ${f}`}
                    defaultChecked={unusableTargets.some(
                      (t: any) => String(t.hand).toUpperCase() === h && String(t.finger).toUpperCase() === f,
                    )}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <p style={{ marginBottom: "0.25rem" }}>Photos to retake for those fingers:</p>
      <p>
        <label style={{ marginRight: "1rem" }}>
          <input type="checkbox" name="view_TOP" defaultChecked /> Top-down
        </label>
        <label style={{ marginRight: "1rem" }}>
          <input type="checkbox" name="view_FRONT" /> Front (curve)
        </label>
        <label>
          <input type="checkbox" name="view_SIDE" /> Side
        </label>
      </p>
      <p style={{ color: "#9ca3af", fontSize: "0.8rem" }}>
        The link asks only for these photos, then lets the participant submit.
      </p>

      <p>
        <label>
          Reason{" "}
          <select
  name="recaptureReason"
  required
  style={{ color: "black" }}
>
            <option value="PHOTO_ISSUE">Photo Issue</option>
            <option value="MEASUREMENT_CONFIRMATION">
              Measurement Confirmation
            </option>
            <option value="OTHER">Other</option>
          </select>
        </label>
      </p>

      <p>
        <label>
          Note{" "}
          <textarea
  name="recaptureNote"
  placeholder="Optional note"
  rows={3}
  style={{
    display: "block",
    width: "100%",
    maxWidth: "420px",
    color: "black",
  }}
/>
        </label>
      </p>

      <button type="submit">Generate Recapture Link</button>
    </form>
  )}
</section>
</section>

      <section style={{ marginTop: "2rem" }}>
  <h2>Recommendations</h2>

  {client.recommendations.length === 0 ? (
    <p>No recommendations yet.</p>
  ) : (
    <ul>
      {client.recommendations.map((recommendation: any) => (
  <li
    key={recommendation.id}
    style={{
      marginBottom: "1rem",
      padding: "1rem",
      border: "1px solid #ddd",
      borderRadius: "8px",
    }}
  >
    <h3>{recommendation.product.displayName}</h3>

    <p>Status: {recommendation.status}</p>
    <p>Created: {recommendation.createdAt.toLocaleDateString()}</p>

    <h4>Left Hand</h4>
    <p>
      Thumb: {recommendation.sizesLeft?.thumb || "-"} | Index:{" "}
      {recommendation.sizesLeft?.index || "-"} | Middle:{" "}
      {recommendation.sizesLeft?.middle || "-"} | Ring:{" "}
      {recommendation.sizesLeft?.ring || "-"} | Pinky:{" "}
      {recommendation.sizesLeft?.pinky || "-"}
    </p>

    <h4>Right Hand</h4>
    <p>
      Thumb: {recommendation.sizesRight?.thumb || "-"} | Index:{" "}
      {recommendation.sizesRight?.index || "-"} | Middle:{" "}
      {recommendation.sizesRight?.middle || "-"} | Ring:{" "}
      {recommendation.sizesRight?.ring || "-"} | Pinky:{" "}
      {recommendation.sizesRight?.pinky || "-"}
    </p>
  </li>
))}
    </ul>
  )}
</section>

  <section style={{ marginTop: "2rem" }}>
  <h2>Create Recommendation</h2>

  <RecommendationForm
    products={products}
    action={createRecommendation.bind(null, client.id)}
  />
</section>
    </main>
  );
}