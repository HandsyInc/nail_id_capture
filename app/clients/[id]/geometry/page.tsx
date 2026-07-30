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
  FOUNDER_ENTERED: "founder-confirmed",
  EXCLUDED: "excluded",
};

const PROVENANCE_COLOR: Record<string, string> = {
  PREFILLED_CHORD: "#2563eb",
  PREFILLED_TRANSVERSE: "#7c3aed",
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
            <form action={saveSnapshotDraft.bind(null, client.id)}>
              <GeometryTable values={values} editable clientId={client.id} />
              <div style={{ marginTop: "1rem", display: "flex", gap: "0.75rem" }}>
                <button type="submit" style={buttonStyle("#334155")}>
                  Save Draft
                </button>
              </div>
            </form>
          ) : (
            <GeometryTable values={values} editable={false} clientId={client.id} />
          )}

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
            <form action={startNewDraftVersion.bind(null, client.id)} style={{ marginTop: "1rem" }}>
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

function GeometryTable({
  values,
  editable,
  clientId,
}: {
  values: FingerValuesMap;
  editable: boolean;
  clientId: string;
}) {
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ borderCollapse: "collapse", width: "100%", fontSize: "0.85rem" }}>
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
                          defaultValue={entry.value ?? ""}
                          placeholder={missing.includes(field) ? "needed" : ""}
                          style={{
                            width: 80,
                            borderColor: missing.includes(field) ? "#f59e0b" : undefined,
                          }}
                        />
                      ) : (
                        <span>{entry.value ?? "—"}</span>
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
