import Link from "next/link";
import { notFound } from "next/navigation";

import { getOrCreateArtist } from "@/lib/artist";
import { prisma } from "@/lib/prisma";
import {
  HAND_FINGERS,
  ALL_FIELDS,
  FOUNDER_ONLY_FIELDS,
  emptyFingerValues,
  isSnapshotComplete,
  completenessCount,
  includedHandFingers,
  isFingerExcluded,
  missingFields,
  type FingerValuesMap,
} from "@/lib/canonical-geometry";
import {
  countMeasurements,
  canonicalReadiness,
  STAGE_LABEL,
  TOTAL_FINGERS,
  stageHref,
  type MeasurementStage,
} from "@/lib/measure/readiness";
import { STATION_KEYS } from "@/lib/measure/wz-derive";
import { slotCheck, type SlotWarning } from "@/lib/measure/slot-check";
import {
  getWzReview,
  applyDerivedWzAction,
  applyDerivedLmmAction,
  getCurrentSnapshot,
  createAndPrefillDraft,
  saveSnapshotDraft,
  approveSnapshot,
  startNewDraftVersion,
  setFingerExcluded,
} from "./actions";

const FIELD_LABELS: Record<string, string> = {
  L_mm: "L_mm",
  Wmax_mm: "Wmax_mm",
  W25: "W25",
  W50: "W50",
  W75: "W75",
  W100: "W100",
  h_c: "h_c",
};

const PROVENANCE_LABEL: Record<string, string> = {
  PREFILLED_CHORD: "from chord tool",
  PREFILLED_TRANSVERSE: "from transverse tool",
  DERIVED_WZ: "derived from W(z)",
  DERIVED_LENGTH: "derived length (card-calibrated)",
  FOUNDER_ENTERED: "founder-confirmed",
  EXCLUDED: "excluded",
};

const PROVENANCE_COLOR: Record<string, string> = {
  PREFILLED_CHORD: "#2563eb",
  PREFILLED_TRANSVERSE: "#7c3aed",
  DERIVED_WZ: "#0d9488",
  DERIVED_LENGTH: "#0369a1",
  FOUNDER_ENTERED: "#059669",
  EXCLUDED: "#991b1b",
};

export default async function GeometrySnapshotPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams: { sessionId?: string };
}) {
  const artist = await getOrCreateArtist();

  const client = await prisma.client.findFirst({
    where: { id: params.id, artistId: artist.id },
  });
  if (!client) notFound();

  const snapshot = await getCurrentSnapshot(client.id);
  const values = (snapshot?.fingerValues as unknown as FingerValuesMap) ?? {};
  const complete = snapshot ? isSnapshotComplete(values) : false;
  const count = snapshot ? completenessCount(values) : 0;
  const isDraft = !snapshot || snapshot.status === "DRAFT";

  // ── Measurement readiness ────────────────────────────────────────────────
  // Read-only counts from the current GeometryPackage. Resolves the same way
  // createAndPrefillDraft does: the named session if given, otherwise the
  // client's most recent submitted session.
  const readinessSession = searchParams.sessionId
    ? await prisma.captureSession.findFirst({
        where: { id: searchParams.sessionId, clientId: client.id },
        select: { id: true },
      })
    : await prisma.captureSession.findFirst({
        where: { clientId: client.id, status: "SUBMITTED" },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });

  const readinessPackage = readinessSession
    ? await prisma.geometryPackage.findFirst({
        where: { captureSessionId: readinessSession.id, isCurrent: true },
        orderBy: { version: "desc" },
        select: { widthData: true, icData: true, longitudinalData: true },
      })
    : null;

  const stageCounts = countMeasurements(readinessPackage);
  const readiness = canonicalReadiness(snapshot ? values : null);

  // Read-only: what the saved W(z) clicks would produce. Derives nothing.
  const wzReview = await getWzReview(client.id, searchParams.sessionId);

  return (
    <main style={{ padding: "2rem", maxWidth: 1200 }}>
      <p>
        <Link href={`/clients/${client.id}`}>← Back to Client</Link>
      </p>

      <h1>Prepare Geometry — {client.name}</h1>
      <p style={{ color: "#6b7280", fontSize: "0.9rem", maxWidth: 750 }}>
        This is a confirmation screen, not a measurement tool.{" "}
        <span style={{ color: PROVENANCE_COLOR.PREFILLED_CHORD }}>Wmax_mm</span> and{" "}
        <span style={{ color: PROVENANCE_COLOR.PREFILLED_TRANSVERSE }}>h_c</span> are
        prefilled from your already-accepted chord and transverse measurements where
        available. <strong>L_mm, W25, W50, W75, and W100 are never auto-filled</strong> —
        those are always your Fiji / Human Geometry Card values from the same top-down
        image; enter or confirm them below. Approving freezes exactly what you confirmed
        here — a later edit creates a new version rather than changing what any locked
        prediction already used.
      </p>

      <ReadinessPanel
        stageCounts={stageCounts}
        readiness={readiness}
        sessionId={readinessSession?.id ?? null}
        hasSnapshot={Boolean(snapshot)}
      />

      <WzReviewPanel
        review={wzReview}
        clientId={client.id}
        sessionId={searchParams.sessionId}
        canApply={Boolean(snapshot) && isDraft}
        hasSnapshot={Boolean(snapshot)}
      />

      {!snapshot && (
        <form action={createAndPrefillDraft.bind(null, client.id, searchParams.sessionId)}>
          <button type="submit" style={buttonStyle("#334155")}>
            Prefill Draft from Existing Measurements
          </button>
        </form>
      )}

      {snapshot && (
        <>
          <div
            style={{
              display: "inline-block",
              padding: "0.5rem 0.9rem",
              borderRadius: 6,
              marginBottom: "1rem",
              background: snapshot.status === "APPROVED" ? "#dcfce7" : "#fef9c3",
              color: snapshot.status === "APPROVED" ? "#166534" : "#854d0e",
              fontWeight: 600,
              fontSize: "0.85rem",
            }}
          >
            Version {snapshot.version} — {snapshot.status}
            {snapshot.status === "APPROVED" && snapshot.approvedAt
              ? ` — approved ${snapshot.approvedAt.toLocaleString()}`
              : ""}
          </div>

          {(() => {
            const includedCount = includedHandFingers(values).length;
            const excludedCount = HAND_FINGERS.length - includedCount;
            return (
              <p style={{ fontSize: "0.9rem" }}>
                Completeness: <strong>{count} / {includedCount}</strong> included fingers
                have all six required values (h_c may be left blank — the engine treats
                that as excluded transverse capture).
                {excludedCount > 0 && (
                  <>
                    {" "}
                    <strong style={{ color: PROVENANCE_COLOR.EXCLUDED }}>
                      {excludedCount} finger{excludedCount > 1 ? "s" : ""} marked
                      unavailable/excluded
                    </strong>{" "}
                    and not counted here.
                  </>
                )}
              </p>
            );
          })()}

          {isDraft ? (
            <>
              {/*
                The draft form is EMPTY and self-closing. It owns the table's
                inputs through the HTML `form` attribute rather than by DOM
                nesting.

                Wrapping <GeometryTable> in this form is what produced
                "In HTML, <form> cannot be a descendant of <form>": each row
                renders its own setFingerExcluded form in a cell, and nested
                forms are invalid HTML, so React's hydration bailed.

                Associating by id keeps both action sets fully independent —
                Save Draft still submits every field, and each row's
                exclude/un-exclude button still posts only its own action.
              */}
              <form id={DRAFT_FORM_ID} action={saveSnapshotDraft.bind(null, client.id)} />
              <GeometryTable
                values={values}
                editable
                clientId={client.id}
                formId={DRAFT_FORM_ID}
              />
              <div style={{ marginTop: "1rem", display: "flex", gap: "0.75rem" }}>
                <button type="submit" form={DRAFT_FORM_ID} style={buttonStyle("#334155")}>
                  Save Draft
                </button>
              </div>
            </>
          ) : (
            <GeometryTable values={values} editable={false} clientId={client.id} />
          )}

          <SlotCheckPanel warnings={slotCheck(values)} isDraft={isDraft} />

          {isDraft && (
            <form action={approveSnapshot.bind(null, client.id)} style={{ marginTop: "1rem" }}>
              <button
                type="submit"
                disabled={!complete}
                style={{
                  ...buttonStyle("#059669"),
                  opacity: complete ? 1 : 0.4,
                  cursor: complete ? "pointer" : "not-allowed",
                }}
              >
                Approve Snapshot ({count}/{includedHandFingers(values).length} included
                complete)
              </button>
            </form>
          )}

          {!isDraft && (
            <form action={startNewDraftVersion.bind(null, client.id, searchParams.sessionId)} style={{ marginTop: "1rem" }}>
              <button type="submit" style={buttonStyle("#b45309")}>
                Start New Draft Version (does not change this approved snapshot)
              </button>
            </form>
          )}

          {snapshot.status === "APPROVED" && (
            <p style={{ marginTop: "1.5rem" }}>
              <Link href={`/clients/${client.id}/locked-predictions`}>
                → Run the frozen engine (Almond / Coffin / Stiletto) / view Locked
                HANDSY Predictions
              </Link>
            </p>
          )}
        </>
      )}
    </main>
  );
}

/**
 * Id of the draft-save form. The number inputs and the Save Draft button
 * associate with it via the `form` attribute, so the form element itself
 * never becomes an ancestor of the per-row exclude forms.
 */
const DRAFT_FORM_ID = "geometry-draft-form";

function GeometryTable({
  values,
  editable,
  clientId,
  formId,
}: {
  values: FingerValuesMap;
  editable: boolean;
  clientId: string;
  /** Associates each input with the draft form by id rather than by nesting. */
  formId?: string;
}) {
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={fieldTableStyle}>
        <thead>
          <tr>
            <th style={cellStyle}>Finger</th>
            {ALL_FIELDS.map((f) => (
              <th key={f} style={cellStyle}>
                {FIELD_LABELS[f]}
                {(FOUNDER_ONLY_FIELDS as readonly string[]).includes(f) && (
                  <div style={{ fontWeight: 400, fontSize: "0.7rem", color: "#6b7280" }}>
                    Fiji / card only
                  </div>
                )}
              </th>
            ))}
            {editable && <th style={cellStyle} />}
          </tr>
        </thead>
        <tbody>
          {HAND_FINGERS.map((hf) => {
            const v = values[hf] ?? emptyFingerValues();
            const excluded = isFingerExcluded(v);
            const missing = missingFields(v);

            if (excluded) {
              return (
                <tr key={hf} style={{ background: "#fef2f2" }}>
                  <td style={{ ...cellStyle, fontWeight: 600 }}>{hf.replace("_", " ")}</td>
                  <td
                    colSpan={ALL_FIELDS.length}
                    style={{ ...cellStyle, color: PROVENANCE_COLOR.EXCLUDED, fontStyle: "italic" }}
                  >
                    Excluded — finger unavailable (not sent to the engine)
                  </td>
                  {editable && (
                    <td style={cellStyle}>
                      <form action={setFingerExcluded.bind(null, clientId, hf, false)}>
                        <button type="submit" style={smallButtonStyle}>
                          Un-exclude
                        </button>
                      </form>
                    </td>
                  )}
                </tr>
              );
            }

            return (
              <tr key={hf} style={missing.length > 0 ? { background: "#fffbeb" } : undefined}>
                <td style={{ ...cellStyle, fontWeight: 600 }}>{hf.replace("_", " ")}</td>
                {ALL_FIELDS.map((field) => {
                  const entry = v[field];
                  return (
                    <td key={field} style={cellStyle}>
                      {editable ? (
                        <input
                          type="number"
                          step="any"
                          name={`${hf}.${field}`}
                          form={formId}
                          defaultValue={entry.value ?? ""}
                          placeholder={missing.includes(field) ? "needed" : ""}
                          style={fieldInputStyle(missing.includes(field))}
                        />
                      ) : (
                        <span style={{ color: "#111827", fontWeight: 600 }}>
                          {entry.value ?? "—"}
                        </span>
                      )}
                      {entry.provenance && (
                        <div
                          style={{
                            fontSize: "0.65rem",
                            color: PROVENANCE_COLOR[entry.provenance] ?? "#6b7280",
                          }}
                        >
                          {PROVENANCE_LABEL[entry.provenance] ?? entry.provenance}
                        </div>
                      )}
                    </td>
                  );
                })}
                {editable && (
                  <td style={cellStyle}>
                    <form action={setFingerExcluded.bind(null, clientId, hf, true)}>
                      <button type="submit" style={smallButtonStyle}>
                        Mark unavailable
                      </button>
                    </form>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const smallButtonStyle: React.CSSProperties = {
  padding: "0.25rem 0.5rem",
  background: "#e5e7eb",
  color: "#374151",
  border: "none",
  borderRadius: 4,
  fontSize: "0.7rem",
  cursor: "pointer",
  whiteSpace: "nowrap",
};

const cellStyle: React.CSSProperties = {
  border: "1px solid #e5e7eb",
  padding: "0.35rem 0.5rem",
  textAlign: "left",
};

/**
 * The field table sits on the app's dark global body (`text-gray-100` in
 * globals.css) but renders on light cells, so populated values inherited a
 * near-white colour and were effectively invisible. Colour is set explicitly
 * here rather than left to inheritance.
 *
 * Presentation only — no value, formula, or provenance is touched.
 */
const fieldTableStyle: React.CSSProperties = {
  borderCollapse: "collapse",
  width: "100%",
  fontSize: "0.85rem",
  background: "#ffffff",
  color: "#111827",
};

/** Readable number input: dark text on white, regardless of the body theme. */
function fieldInputStyle(missing: boolean): React.CSSProperties {
  return {
    width: 80,
    padding: "0.25rem 0.35rem",
    color: "#111827",
    background: "#ffffff",
    border: `1px solid ${missing ? "#f59e0b" : "#9ca3af"}`,
    borderRadius: 4,
    fontSize: "0.85rem",
    fontWeight: 600,
  };
}

/**
 * W(z) derivation review.
 *
 * Shows what the saved clicks WOULD produce, beside what the draft holds
 * now. Nothing is written until the founder presses Apply. L_mm is reported
 * separately and is never applied by that button.
 */
async function WzReviewPanel({
  review,
  clientId,
  sessionId,
  canApply,
  hasSnapshot,
}: {
  review: Awaited<ReturnType<typeof getWzReview>>;
  clientId: string;
  sessionId?: string;
  canApply: boolean;
  hasSnapshot: boolean;
}) {
  if (review.savedRecords === 0) {
    return (
      <section style={panelStyle("#fffbeb", "#fcd34d")}>
        <h2 style={{ fontSize: "1rem", margin: 0, marginBottom: "0.4rem" }}>
          W(z) derived values
        </h2>
        <p style={{ fontSize: "0.85rem", margin: 0, color: "#92400e" }}>
          No saved W(z) records for this session. Open{" "}
          {review.sessionId ? (
            <Link href={`/measure/wz?sessionId=${review.sessionId}`}>Measure W(z)</Link>
          ) : (
            "Measure W(z)"
          )}
          , complete all ten fingers, then press <strong>Save to session</strong> in the
          Summary panel. Derivation needs those saved clicks.
        </p>
      </section>
    );
  }

  const rows = review.rows.filter((r) => r.hasRecord);

  return (
    <section style={panelStyle("#f0fdfa", "#5eead4")}>
      <h2 style={{ fontSize: "1rem", margin: 0, marginBottom: "0.3rem" }}>
        W(z) derived values — {review.savedRecords}/10 saved,{" "}
        {review.derivableFingers}/10 derivable
      </h2>
      <p style={{ fontSize: "0.78rem", color: "#115e59", marginTop: 0, maxWidth: 900 }}>
        W25–W100 are <strong>retention percentages of each finger&apos;s own sampled
        maximum</strong> (<code>station_px ÷ max(W25..W100_px) × 100</code>), which is
        what the frozen engine consumes — it converts to mm itself using{" "}
        <code>Wmax_mm</code>. Both terms are pixel lengths from the same image, so the
        scale cancels exactly: no card calibration, no depth correction, no inherited
        error. <strong>W0 is excluded</strong> from the maximum and is not an engine
        input. Exactly one station per finger must read 100.
      </p>

      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", fontSize: "0.8rem", minWidth: 720 }}>
          <thead>
            <tr>
              <th style={cellStyle}>Finger</th>
              {STATION_KEYS.map((k) => (
                <th key={k} style={cellStyle}>
                  {k}
                </th>
              ))}
              <th style={cellStyle}>Max at</th>
              <th style={cellStyle}>Notes</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const d = row.retentions;
              return (
                <tr key={row.handFinger}>
                  <td style={{ ...cellStyle, fontWeight: 600 }}>
                    {row.handFinger.replace("_", " ")}
                  </td>
                  {STATION_KEYS.map((k) => {
                    const derived = d?.ok ? d.retentions[k] : null;
                    const cur = row.current[k];
                    const differs =
                      derived !== null && cur.value !== null && Math.abs(cur.value - derived) > 0.01;
                    return (
                      <td key={k} style={cellStyle}>
                        <div style={{ fontWeight: 600 }}>{derived ?? "—"}</div>
                        {cur.value !== null && (
                          <div
                            style={{
                              fontSize: "0.65rem",
                              color: differs ? "#b45309" : "#6b7280",
                            }}
                          >
                            now: {cur.value}
                            {differs ? " ⚠" : ""}
                          </div>
                        )}
                        {cur.provenance === "FOUNDER_ENTERED" && (
                          <div style={{ fontSize: "0.62rem", color: "#059669" }}>
                            founder — kept
                          </div>
                        )}
                      </td>
                    );
                  })}
                  <td style={cellStyle}>{d?.ok ? d.maxStations.join(" + ") : "—"}</td>
                  <td style={{ ...cellStyle, fontSize: "0.7rem", color: "#92400e", maxWidth: 320 }}>
                    {d?.ok ? d.warnings.join(" ") : d?.reason}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {canApply ? (
        <form action={applyDerivedWzAction.bind(null, clientId, sessionId)} style={{ marginTop: "0.9rem" }}>
          <button type="submit" style={buttonStyle("#0d9488")}>
            Apply derived W(z) to draft
          </button>
          <span style={{ marginLeft: "0.75rem", fontSize: "0.75rem", color: "#6b7280" }}>
            Writes W25–W100 only. Founder-entered cells are kept, not overwritten.
          </span>
        </form>
      ) : (
        <p style={{ fontSize: "0.78rem", color: "#92400e", marginBottom: 0 }}>
          {hasSnapshot
            ? "Snapshot is APPROVED and immutable — start a new draft version to apply derived values."
            : "Prefill a draft below first, then apply."}
        </p>
      )}

      <LmmReport
        review={review}
        clientId={clientId}
        sessionId={sessionId}
        canApply={canApply}
        hasSnapshot={hasSnapshot}
      />
    </section>
  );
}

/**
 * L_mm review and apply.
 *
 * Kept as a separate section with its own button, not folded into the W(z)
 * Apply: W25–W100 are scale-free ratios, whereas L_mm goes through the
 * calibration-card transform and the depth assumption. The founder should
 * be able to accept one without the other.
 */
function LmmReport({
  review,
  clientId,
  sessionId,
  canApply,
  hasSnapshot,
}: {
  review: Awaited<ReturnType<typeof getWzReview>>;
  clientId: string;
  sessionId?: string;
  canApply: boolean;
  hasSnapshot: boolean;
}) {
  const rows = review.rows.filter((r) => r.hasRecord);
  const founderHeld = rows.filter(
    (r) => r.currentLmm?.provenance === "FOUNDER_ENTERED",
  ).length;

  return (
    <details style={{ marginTop: "1rem" }} open>
      <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: "0.85rem" }}>
        L_mm — card-calibrated cuticle-to-tip ({review.lmmDerivableFingers}/10 derivable)
      </summary>

      <p style={{ fontSize: "0.75rem", color: "#92400e", maxWidth: 900 }}>
        Derived as <code>|H·A − H·B| × (D−h)/D</code> from the saved cuticle and
        free-edge clicks, using the orientation-corrected calibration-card transform.
        This is <strong>not</strong> the chord route&apos;s MRR <code>length_mm</code>,
        which is a different construct and is never read here.
      </p>
      <p style={{ fontSize: "0.75rem", color: "#065f46", maxWidth: 900 }}>
        <strong>Physically validated</strong> on this participant: L Thumb 12.61 derived
        vs 12.5 measured, L Index 11.49 vs 11.4 — about 1% high. The depth assumption
        (h=25, D=269) is therefore behaving on lengths. Note this does <em>not</em>{" "}
        vindicate <code>Wmax_mm</code>, which runs on the same transform but through
        SAM2 segmentation.
      </p>

      <table style={{ borderCollapse: "collapse", fontSize: "0.78rem" }}>
        <thead>
          <tr>
            <th style={cellStyle}>Finger</th>
            <th style={cellStyle}>L_px</th>
            <th style={cellStyle}>card-plane mm</th>
            <th style={cellStyle}>L_mm (depth-corrected)</th>
            <th style={cellStyle}>draft now</th>
            <th style={cellStyle}>Warnings</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const derived = row.lmm?.ok ? row.lmm.L_mm : null;
            const cur = row.currentLmm;
            const founderHeld = cur?.provenance === "FOUNDER_ENTERED";
            const differs =
              derived !== null && cur?.value != null && Math.abs(cur.value - derived) > 0.01;
            return (
              <tr key={row.handFinger}>
                <td style={{ ...cellStyle, fontWeight: 600 }}>
                  {row.handFinger.replace("_", " ")}
                </td>
                <td style={cellStyle}>{row.lmm?.ok ? row.lmm.L_px : "—"}</td>
                <td style={cellStyle}>{row.lmm?.ok ? row.lmm.cardPlaneMm : "—"}</td>
                <td style={{ ...cellStyle, fontWeight: 600 }}>{derived ?? "—"}</td>
                <td style={cellStyle}>
                  <div style={{ color: differs ? "#b45309" : undefined }}>
                    {cur?.value ?? "—"}
                    {differs ? " ⚠" : ""}
                  </div>
                  {founderHeld && (
                    <div style={{ fontSize: "0.62rem", color: "#059669" }}>founder — kept</div>
                  )}
                </td>
                <td style={{ ...cellStyle, fontSize: "0.68rem", color: "#92400e", maxWidth: 380 }}>
                  {row.lmm?.ok ? row.lmm.warnings.join(" ") : row.lmm?.reason}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {canApply ? (
        <form
          action={applyDerivedLmmAction.bind(null, clientId, sessionId)}
          style={{ marginTop: "0.9rem" }}
        >
          <button type="submit" style={buttonStyle("#0369a1")}>
            Apply derived L_mm to draft
          </button>
          <span style={{ marginLeft: "0.75rem", fontSize: "0.75rem", color: "#6b7280" }}>
            Writes L_mm only, for the {review.lmmDerivableFingers} finger
            {review.lmmDerivableFingers === 1 ? "" : "s"} with a valid transform.
            {founderHeld > 0 &&
              ` ${founderHeld} founder-entered value${founderHeld === 1 ? "" : "s"} will be kept.`}{" "}
            Wmax_mm, h_c and W25–W100 are untouched.
          </span>
        </form>
      ) : (
        <p style={{ fontSize: "0.78rem", color: "#92400e", marginBottom: 0 }}>
          {hasSnapshot
            ? "Snapshot is APPROVED and immutable — start a new draft version to apply derived lengths."
            : "Prefill a draft below first, then apply."}
        </p>
      )}
    </details>
  );
}

function panelStyle(bg: string, border: string): React.CSSProperties {
  return {
    margin: "1.25rem 0",
    padding: "1rem 1.25rem",
    border: `1px solid ${border}`,
    borderRadius: 10,
    background: bg,
    color: "#111827",
    maxWidth: 1100,
  };
}

/**
 * Measurement readiness for this session, plus what still blocks approval.
 *
 * Entirely derived — it counts records that already exist and reads the
 * draft's own missing-field data. It never writes and never fills a value.
 */
function ReadinessPanel({
  stageCounts,
  readiness,
  sessionId,
  hasSnapshot,
}: {
  stageCounts: ReturnType<typeof countMeasurements>;
  readiness: ReturnType<typeof canonicalReadiness>;
  sessionId: string | null;
  hasSnapshot: boolean;
}) {
  const stages: MeasurementStage[] = ["chord", "transverse", "longitudinal", "wz"];

  return (
    <section
      style={{
        margin: "1.25rem 0",
        padding: "1rem 1.25rem",
        border: "1px solid #e5e7eb",
        borderRadius: 10,
        background: "#f9fafb",
        color: "#111827",
        maxWidth: 900,
      }}
    >
      <h2 style={{ fontSize: "1rem", margin: 0, marginBottom: "0.6rem" }}>
        Session readiness
      </h2>

      <div style={{ display: "flex", gap: "1.5rem", flexWrap: "wrap", marginBottom: "0.75rem" }}>
        {stages.map((stage) => {
          const n = stageCounts[stage];
          const done = n >= TOTAL_FINGERS;
          return (
            <div key={stage} style={{ fontSize: "0.85rem" }}>
              <div style={{ color: "#6b7280" }}>{STAGE_LABEL[stage]}</div>
              <div style={{ fontWeight: 700, color: done ? "#059669" : "#b45309" }}>
                {n}/{TOTAL_FINGERS}
                {stage === "wz" && !done && n === 0 && (
                  <span style={{ fontWeight: 400, color: "#6b7280" }}> · not saved</span>
                )}
              </div>
              {sessionId && !done && (
                <Link href={stageHref(stage, sessionId)} style={{ fontSize: "0.75rem" }}>
                  open →
                </Link>
              )}
            </div>
          );
        })}
      </div>

      <div style={{ fontSize: "0.85rem", borderTop: "1px solid #e5e7eb", paddingTop: "0.7rem" }}>
        {!hasSnapshot ? (
          <span style={{ color: "#6b7280" }}>
            No draft snapshot yet — prefill one below to see what is still required.
          </span>
        ) : readiness.approvable ? (
          <span style={{ color: "#059669", fontWeight: 600 }}>
            All {readiness.includedFingers} included fingers are complete — ready to approve.
          </span>
        ) : (
          <>
            <div style={{ marginBottom: "0.35rem" }}>
              <strong>{readiness.completeFingers}</strong> of{" "}
              <strong>{readiness.includedFingers}</strong> included fingers complete
              {readiness.excludedFingers > 0 && (
                <span style={{ color: "#6b7280" }}> · {readiness.excludedFingers} excluded</span>
              )}
              {" — "}
              <strong>{readiness.missingTotal}</strong> value
              {readiness.missingTotal === 1 ? "" : "s"} still required,{" "}
              <strong>{readiness.missingFounderOnly}</strong> of them founder-confirmed only.
            </div>
            <div style={{ display: "flex", gap: "0.9rem", flexWrap: "wrap", color: "#6b7280" }}>
              {Object.entries(readiness.missingByField)
                .filter(([, n]) => n > 0)
                .map(([field, n]) => (
                  <span key={field}>
                    {FIELD_LABELS[field] ?? field}:{" "}
                    <strong
                      style={{
                        color: (FOUNDER_ONLY_FIELDS as readonly string[]).includes(field)
                          ? "#b45309"
                          : "#2563eb",
                      }}
                    >
                      {n}
                    </strong>{" "}
                    missing
                  </span>
                ))}
            </div>
          </>
        )}
      </div>

      <p style={{ fontSize: "0.75rem", color: "#6b7280", marginBottom: 0, marginTop: "0.6rem" }}>
        W(z) values are saved as reference-only pixel geometry. They are never
        converted into W25–W100, and the chord tool&apos;s MRR length is never used as
        L_mm — both remain founder-confirmed. Longitudinal is saved as provenance and
        is not an engine input.
      </p>
    </section>
  );
}

function buttonStyle(bg: string): React.CSSProperties {
  return {
    display: "inline-block",
    padding: "0.6rem 1.1rem",
    background: bg,
    color: "white",
    borderRadius: 6,
    border: "none",
    fontWeight: 600,
    fontSize: "0.875rem",
  };
}

/** Finger-slot check (lib/measure/slot-check.ts): a warning only. Never blocks
 * approval and never changes a value. */
function SlotCheckPanel({ warnings, isDraft }: { warnings: SlotWarning[]; isDraft: boolean }) {
  if (warnings.length === 0) {
    return (
      <p style={{ marginTop: "1rem", fontSize: "0.85rem", color: "#166534" }}>
        Finger-slot check: OK (thumbs widest, pinkies narrowest, left and right within 15%).
      </p>
    );
  }
  return (
    <div
      role="alert"
      style={{
        marginTop: "1rem",
        padding: "0.75rem 1rem",
        borderRadius: 6,
        border: "1px solid #f59e0b",
        background: "#fffbeb",
        color: "#78350f",
        fontSize: "0.9rem",
      }}
    >
      <strong>Finger-slot check: {warnings.length} warning{warnings.length > 1 ? "s" : ""}.</strong>{" "}
      {isDraft
        ? "Check these photos before approving. If fingers are in the wrong slots, fix the order or send a retake link."
        : "This snapshot is already approved; check whether these fingers were in the right slots."}
      <ul style={{ margin: "0.5rem 0 0", paddingLeft: "1.2rem" }}>
        {warnings.map((w, i) => (
          <li key={i}>{w.message}</li>
        ))}
      </ul>
      <p style={{ margin: "0.5rem 0 0", fontSize: "0.8rem" }}>
        A warning, not a block: you can still approve. Nothing is changed.
      </p>
    </div>
  );
}
