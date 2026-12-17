import Link from "next/link";
import { notFound } from "next/navigation";

import { getOrCreateArtist } from "@/lib/artist";
import { prisma } from "@/lib/prisma";
import {
  CANDIDATE_LABEL,
  applicationMethodLabel,
  fitLevelLabel,
  isStyleNotTried,
  issueWhereLabel,
  levelOf,
  normalizeFingerFeedback,
  readSizingHabit,
  sizingHabitLabel,
  reasonLabel,
  summariseFinger,
  wearAsIsLabel,
  type CandidateEvaluation,
  type CandidateRef,
} from "@/lib/try-these-feedback";
import { HAND_FINGERS, engineShapeLabel } from "@/lib/canonical-geometry";
import { PublicLinkBlock } from "@/components/PublicLinkBlock";

/**
 * Founder review of submitted Try These + Feedback responses.
 *
 * Before this page existed, the only trace of a submission anywhere in the
 * founder UI was a single line on /clients/[id]/locked-predictions reading
 * "✅ submitted — /try-these/<token>". The answers, notes, photos and
 * timestamps were written to ValidationFeedback.items and to R2 and then
 * never read by anything.
 *
 * Strictly read-only. It renders existing rows; it never writes, never
 * regenerates a token, and never touches the LockedPrediction the feedback
 * is tied to.
 */



export default async function ClientFeedbackPage({
  params,
}: {
  params: { id: string };
}) {
  const artist = await getOrCreateArtist();

  const client = await prisma.client.findFirst({
    where: { id: params.id, artistId: artist.id },
  });
  if (!client) notFound();

  const feedback = await prisma.validationFeedback.findMany({
    where: { clientId: client.id },
    orderBy: { createdAt: "desc" },
    include: {
      lockedPrediction: {
        select: {
          id: true,
          shape: true,
          runAt: true,
          engineIdentifier: true,
          snapshot: { select: { version: true, status: true } },
        },
      },
    },
  });

  const submitted = feedback.filter((f) => f.status === "SUBMITTED");

  // Group the rows that share a bundleToken. Purely derived from rows that
  // already exist — no query, no write, no token minted.
  const byBundle = new Map<string, typeof feedback>();
  for (const f of feedback) {
    if (!f.bundleToken) continue;
    const rows = byBundle.get(f.bundleToken) ?? [];
    rows.push(f);
    byBundle.set(f.bundleToken, rows);
  }
  const hasBundles = byBundle.size > 0;

  // "Live" matches the same test the Locked Predictions screen uses: still
  // pending and not yet expired. A submitted or expired bundle is history,
  // not something to send.
  const now = Date.now();
  const liveBundles = [...byBundle.entries()]
    .filter(([, rows]) => rows.some((r) => r.status === "PENDING" && r.expiresAt.getTime() > now))
    .map(([bundleToken, rows]) => ({ bundleToken, rows }));

  return (
    <main style={{ padding: "2rem", maxWidth: 1000 }}>
      <p>
        <Link href={`/clients/${client.id}`}>← Back to Client</Link>
        {" · "}
        <Link href={`/clients/${client.id}/locked-predictions`}>Locked Predictions</Link>
      </p>

      <h1>Try These — Feedback · {client.name}</h1>
      <p style={{ color: "#9ca3af", fontSize: "0.9rem" }}>
        {feedback.length === 0
          ? "No feedback links have been generated for this client yet."
          : `${submitted.length} of ${feedback.length} link${feedback.length === 1 ? "" : "s"} submitted.`}
      </p>

      {feedback.length === 0 && (
        <p style={{ fontSize: "0.9rem" }}>
          Generate one from{" "}
          <Link href={`/clients/${client.id}/locked-predictions`}>Locked Predictions</Link> —
          each locked prediction can carry its own feedback link.
        </p>
      )}

      {/*
        The ONE link to send an artist.

        Every row below is listed identically whether it is part of a bundle
        or a standalone single-style link, which makes the combined link
        invisible on a client with several rows — you see four links that
        look alike and no indication which one covers all three styles. This
        panel surfaces it. Read-only: it groups rows that already exist and
        mints nothing.
      */}
      {liveBundles.map(({ bundleToken, rows }) => (
        <section
          key={bundleToken}
          style={{
            marginTop: "1rem",
            border: "1px solid #0f766e",
            background: "#042f2e",
            borderRadius: 10,
            padding: "1rem 1.25rem",
          }}
        >
          <h2 style={{ fontSize: "1rem", margin: 0, marginBottom: "0.35rem" }}>
            ⭐ Combined Try These + Feedback link — send this one
          </h2>
          <p style={{ fontSize: "0.85rem", color: "#99f6e4", marginTop: 0 }}>
            One page covering{" "}
            <strong>
              {[
                ...new Set(
                  rows.map((r) =>
                    engineShapeLabel(
                      r.lockedPrediction.shape as "ALMOND" | "COFFIN" | "STILETTO",
                    ),
                  ),
                ),
              ].join(", ")}
            </strong>
            , with a single Submit at the end. Each style&apos;s answers are still recorded
            against its own locked prediction.
          </p>
          <div style={{ margin: "0.75rem 0 0" }}>
            <PublicLinkBlock path={`/try-these/set/${bundleToken}`} tone="dark" />
          </div>
          <p style={{ fontSize: "0.78rem", color: "#5eead4", margin: "0.5rem 0 0" }}>
            Expires {rows[0].expiresAt.toLocaleDateString()} · the individual links below are
            internal records of the same work.
          </p>
        </section>
      ))}

      {hasBundles && liveBundles.length === 0 && (
        <p style={{ fontSize: "0.85rem", color: "#fbbf24", marginTop: "1rem" }}>
          A combined link was issued for this client but is no longer live (submitted or
          expired). Generate a fresh one from{" "}
          <Link href={`/clients/${client.id}/locked-predictions`}>Locked Predictions</Link>.
        </p>
      )}

      {!hasBundles && feedback.length > 0 && (
        <p style={{ fontSize: "0.85rem", color: "#fbbf24", marginTop: "1rem" }}>
          These are all single-style links. To send one link covering every locked style, use
          <strong> Generate Combined Try These Link</strong> on{" "}
          <Link href={`/clients/${client.id}/locked-predictions`}>Locked Predictions</Link>.
        </p>
      )}

      {feedback.map((f) => {
        // Legacy records (single option + single fitResult) and current
        // records (per-candidate evaluations) both come through
        // normalizeFingerFeedback, so nothing already submitted is lost or
        // rewritten to be displayed.
        const raw = (f.items as Record<string, unknown> | null) ?? {};
        const answered = HAND_FINGERS.map((hf) => ({
          handFinger: hf,
          feedback: normalizeFingerFeedback(raw[hf]),
        })).filter((r): r is { handFinger: string; feedback: NonNullable<ReturnType<typeof normalizeFingerFeedback>> } => r.feedback !== null);

        const evaluations = answered.flatMap((r) =>
          r.feedback.evaluations.map((e) => ({ handFinger: r.handFinger, feedback: r.feedback, evaluation: e })),
        );
        const fits = evaluations.filter((e) => levelOf(e.evaluation) === "fits").length;
        const close = evaluations.filter((e) => levelOf(e.evaluation) === "close").length;
        const misses = evaluations.filter((e) => !e.evaluation.fits).length;
        const habit = readSizingHabit(raw);
        const styleNotTried = isStyleNotTried(raw);
        const corrections = answered.filter((r) => r.feedback.knownGoodSize).length;
        const shape = engineShapeLabel(f.lockedPrediction.shape as "ALMOND" | "COFFIN" | "STILETTO");

        return (
          <section
            key={f.id}
            style={{
              marginTop: "1.5rem",
              border: "1px solid #374151",
              borderRadius: 10,
              padding: "1rem 1.25rem",
            }}
          >
            <div style={{ display: "flex", gap: "1rem", alignItems: "baseline", flexWrap: "wrap" }}>
              <h2 style={{ fontSize: "1.05rem", margin: 0 }}>
                {shape}
                <span style={{ color: "#9ca3af", fontWeight: 400 }}>
                  {" "}
                  · snapshot v{f.lockedPrediction.snapshot?.version ?? "?"}
                </span>
              </h2>
              <StatusChip status={f.status} />
              {/* Which kind of link this row is. Without it, a bundle row and
                  a standalone row are indistinguishable on this page. */}
              <span
                style={{
                  fontSize: "0.7rem",
                  textTransform: "uppercase",
                  letterSpacing: "0.04em",
                  padding: "0.15rem 0.5rem",
                  borderRadius: 999,
                  border: "1px solid",
                  borderColor: f.bundleToken ? "#0f766e" : "#4b5563",
                  color: f.bundleToken ? "#5eead4" : "#9ca3af",
                }}
              >
                {f.bundleToken ? "part of combined link" : "single-style link"}
              </span>
            </div>

            <dl style={metaListStyle}>
              <Meta label="Link issued" value={f.createdAt.toLocaleString()} />
              <Meta
                label="Submitted"
                value={f.submittedAt ? f.submittedAt.toLocaleString() : "—"}
              />
              <Meta label="Link expires" value={f.expiresAt.toLocaleString()} />
              <Meta label="Prediction run" value={f.lockedPrediction.runAt.toLocaleString()} />
              <Meta label="Engine" value={f.lockedPrediction.engineIdentifier} mono />
              {habit.habit && (
                <Meta
                  label="Usually sizes by"
                  value={`${sizingHabitLabel(habit.habit)}${habit.other ? ` — ${habit.other}` : ""}${habit.customizesCuticle ? " · also customizes cuticle" : ""}`}
                />
              )}
              {habit.application && (
                <Meta
                  label="Applies with"
                  value={`${applicationMethodLabel(habit.application)}${habit.applicationOther ? ` — ${habit.applicationOther}` : ""}`}
                />
              )}
            </dl>

            {/*
              The issued participant link, shown in full and copyable.
              Display only — this token already exists and is untouched.

              Lifted out of the <dl> because a copy control is not a
              definition-list value, and the full URL needs the room.
            */}
            <div style={{ marginBottom: "1rem" }}>
              <PublicLinkBlock
                path={`/try-these/${f.token}`}
                label={
                  f.bundleToken
                    ? "Individual link (internal record — send the combined link above)"
                    : "Participant link (single style only)"
                }
                tone="dark"
              />
            </div>

            {f.status !== "SUBMITTED" ? (
              <p style={{ fontSize: "0.9rem", color: "#fbbf24", marginBottom: 0 }}>
                ⏳ Not submitted yet — nothing to review. The artist still has this link.
              </p>
            ) : styleNotTried ? (
              <p style={{ fontSize: "0.9rem", color: "#fbbf24", marginBottom: 0 }}>
                🚫 The artist reported they did not try this style at all.
              </p>
            ) : answered.length === 0 ? (
              <p style={{ fontSize: "0.9rem", color: "#fbbf24", marginBottom: 0 }}>
                Submitted, but no per-finger answers were recorded. This happens when every
                finger was excluded or needed review, so the form had nothing to ask about.
              </p>
            ) : (
              <>
                <p style={{ fontSize: "0.9rem", color: "#d1d5db" }}>
                  <strong>{answered.length}</strong> finger{answered.length === 1 ? "" : "s"} answered
                  {" · "}
                  <strong>{evaluations.length}</strong> candidate
                  {evaluations.length === 1 ? "" : "s"} evaluated
                  {" · "}
                  <span style={{ color: "#34d399" }}>{fits} fit well</span>
                  {close > 0 && (
                    <>
                      {" · "}
                      <span style={{ color: "#fbbf24" }}>{close} close</span>
                    </>
                  )}
                  {" · "}
                  <span style={{ color: misses > 0 ? "#f87171" : "#9ca3af" }}>{misses} did not</span>
                  {corrections > 0 && (
                    <span style={{ color: "#fbbf24" }}>
                      {" · "}
                      {corrections} known-good size{corrections === 1 ? "" : "s"} captured
                    </span>
                  )}
                </p>

                <div style={{ overflowX: "auto" }}>
                  <table style={tableStyle}>
                    <thead>
                      <tr>
                        <th style={cellStyle}>Finger</th>
                        <th style={cellStyle}>Candidate</th>
                        <th style={cellStyle}>Size / option worn</th>
                        <th style={cellStyle}>Fit</th>
                        <th style={cellStyle}>Reasons</th>
                        <th style={cellStyle}>Known-good / usual size</th>
                        <th style={cellStyle}>Notes</th>
                        <th style={cellStyle}>Photo</th>
                      </tr>
                    </thead>
                    <tbody>
                      {answered.map((row) =>
                        row.feedback.evaluations.length === 0 ? (
                          <tr key={row.handFinger}>
                            <td style={{ ...cellStyle, fontWeight: 600 }}>
                              {row.handFinger.replace("_", " ")}
                            </td>
                            <td style={cellStyle} colSpan={5}>
                              <span style={{ color: "#9ca3af" }}>
                                {summariseFinger(row.feedback)}
                              </span>
                            </td>
                            <td style={{ ...cellStyle, maxWidth: 280, whiteSpace: "pre-wrap" }}>
                              {row.feedback.notes ?? <span style={{ color: "#6b7280" }}>—</span>}
                            </td>
                            <td style={cellStyle}>
                              <FeedbackPhoto token={f.token} handFinger={row.handFinger} photoKey={row.feedback.photoKey} />
                            </td>
                          </tr>
                        ) : (
                          row.feedback.evaluations.map((ev, i) => (
                            <tr key={`${row.handFinger}-${ev.candidate}`}>
                              {i === 0 && (
                                <td
                                  style={{ ...cellStyle, fontWeight: 600 }}
                                  rowSpan={row.feedback.evaluations.length}
                                >
                                  {row.handFinger.replace("_", " ")}
                                </td>
                              )}
                              <td style={cellStyle}>
                                {CANDIDATE_LABEL[ev.candidate as CandidateRef] ?? ev.candidate}
                              </td>
                              <td style={{ ...cellStyle, fontFamily: "monospace" }}>{ev.label}</td>
                              <td
                                style={{
                                  ...cellStyle,
                                  color:
                                    levelOf(ev) === "fits"
                                      ? "#34d399"
                                      : levelOf(ev) === "close"
                                        ? "#fbbf24"
                                        : "#f87171",
                                  fontWeight: 600,
                                }}
                              >
                                {fitLevelLabel(levelOf(ev))}
                                {/* Dec 16 2026: as it comes, or only after filing? */}
                                {ev.wearAsIs && (
                                  <div style={{ fontWeight: 400, fontSize: "0.72rem", color: "#d1d5db" }}>
                                    Wear as is: {wearAsIsLabel(ev.wearAsIs)}
                                  </div>
                                )}
                              </td>
                              <td style={{ ...cellStyle, maxWidth: 260 }}>
                                {ev.failureReasons.length === 0 && (ev.observations ?? []).length === 0 ? (
                                  <span style={{ color: "#6b7280" }}>—</span>
                                ) : (
                                  <>
                                    {ev.failureReasons.map((r) => (
                                      <span
                                        key={r}
                                        style={{
                                          display: "inline-block",
                                          fontSize: "0.72rem",
                                          padding: "0.1rem 0.4rem",
                                          margin: "0.1rem 0.2rem 0.1rem 0",
                                          borderRadius: 999,
                                          background: "#7f1d1d",
                                          color: "#fecaca",
                                        }}
                                      >
                                        {reasonLabel(r)}
                                        {whereSuffix(ev, r)}
                                      </span>
                                    ))}
                                    {/* Observations on a tip that fitted: noted, not a failure. */}
                                    {(ev.observations ?? []).map((r) => (
                                      <span
                                        key={`noticed-${r}`}
                                        style={{
                                          display: "inline-block",
                                          fontSize: "0.72rem",
                                          padding: "0.1rem 0.4rem",
                                          margin: "0.1rem 0.2rem 0.1rem 0",
                                          borderRadius: 999,
                                          background: "#374151",
                                          color: "#e5e7eb",
                                        }}
                                      >
                                        Noticed: {reasonLabel(r)}
                                        {whereSuffix(ev, r)}
                                      </span>
                                    ))}
                                  </>
                                )}
                              </td>
                              {i === 0 && (
                                <>
                                  <td
                                    style={{
                                      ...cellStyle,
                                      fontFamily: "monospace",
                                      color: row.feedback.knownGoodSize ? "#fbbf24" : undefined,
                                      fontWeight: row.feedback.knownGoodSize ? 700 : 400,
                                    }}
                                    rowSpan={row.feedback.evaluations.length}
                                  >
                                    {row.feedback.knownGoodSize ??
                                      (row.feedback.usualSizes.length > 0 ? (
                                        <span style={{ color: "#d1d5db", fontWeight: 400 }}>
                                          usual: {row.feedback.usualSizes.join(" or ")}
                                        </span>
                                      ) : (
                                        <span style={{ color: "#6b7280" }}>—</span>
                                      ))}
                                  </td>
                                  <td
                                    style={{ ...cellStyle, maxWidth: 280, whiteSpace: "pre-wrap" }}
                                    rowSpan={row.feedback.evaluations.length}
                                  >
                                    {row.feedback.notes ?? <span style={{ color: "#6b7280" }}>—</span>}
                                  </td>
                                  <td style={cellStyle} rowSpan={row.feedback.evaluations.length}>
                                    <FeedbackPhoto token={f.token} handFinger={row.handFinger} photoKey={row.feedback.photoKey} />
                                  </td>
                                </>
                              )}
                            </tr>
                          ))
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        );
      })}
    </main>
  );
}

/** " (near the cuticle, middle)" for a reason whose position was given. */
function whereSuffix(ev: CandidateEvaluation, reason: string): string {
  const places = ev.reasonWhere?.[reason];
  if (!places || places.length === 0) return "";
  return ` (${places.map((p) => issueWhereLabel(p).toLowerCase()).join(", ")})`;
}

function FeedbackPhoto({
  token,
  handFinger,
  photoKey,
}: {
  token: string;
  handFinger: string;
  photoKey: string | null;
}) {
  if (!photoKey) return <span style={{ color: "#6b7280" }}>—</span>;
  return (
    <a href={`/api/feedback/photo/${token}/${handFinger}`} target="_blank" rel="noreferrer">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`/api/feedback/photo/${token}/${handFinger}`}
        alt={`Feedback photo — ${handFinger.replace("_", " ")}`}
        loading="lazy"
        style={{ width: 90, borderRadius: 6, display: "block", border: "1px solid #374151" }}
      />
    </a>
  );
}

function StatusChip({ status }: { status: string }) {
  const submitted = status === "SUBMITTED";
  return (
    <span
      style={{
        fontSize: "0.75rem",
        fontWeight: 700,
        padding: "0.15rem 0.55rem",
        borderRadius: 999,
        background: submitted ? "#064e3b" : "#422006",
        color: submitted ? "#34d399" : "#fbbf24",
      }}
    >
      {submitted ? "✅ submitted" : "⏳ pending"}
    </span>
  );
}

function Meta({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <dt style={{ color: "#6b7280", fontSize: "0.7rem", textTransform: "uppercase" }}>
        {label}
      </dt>
      <dd
        style={{
          margin: 0,
          fontSize: "0.82rem",
          color: "#d1d5db",
          fontFamily: mono ? "monospace" : undefined,
          wordBreak: "break-all",
        }}
      >
        {value}
      </dd>
    </div>
  );
}

const metaListStyle: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
  gap: "0.6rem 1.25rem",
  margin: "0.75rem 0 1rem",
};

const tableStyle: React.CSSProperties = {
  borderCollapse: "collapse",
  width: "100%",
  fontSize: "0.85rem",
  color: "#e5e7eb",
};

const cellStyle: React.CSSProperties = {
  border: "1px solid #374151",
  padding: "0.4rem 0.6rem",
  textAlign: "left",
  verticalAlign: "top",
};
