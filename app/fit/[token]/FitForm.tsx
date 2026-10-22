"use client";

import { useMemo, useState } from "react";
import {
  FIT_FINGERS,
  CONSTRUCTIONS,
  SEATING,
  COVERAGE,
  PINCH,
  GAPLIFT,
  PREFERENCE,
  pglArchitectureId,
} from "@/lib/fit/contract";

type ObsKey = "seating" | "coverage" | "pinching_flattening" | "gap_lift";
const OBS: { key: ObsKey; label: string; vocab: readonly string[] }[] = [
  { key: "seating", label: "Seating", vocab: SEATING },
  { key: "coverage", label: "Coverage", vocab: COVERAGE },
  { key: "pinching_flattening", label: "Pinching / flattening", vocab: PINCH },
  { key: "gap_lift", label: "Gap / lift", vocab: GAPLIFT },
];

type Construction = {
  product_line: string;
  kit_or_box_id: string;
  tested: Record<string, boolean>;
  wearable: Record<string, boolean>;
  best_size: string | null;
  observations: Record<ObsKey, { status: string; note: string }>;
};

function emptyConstruction(): Construction {
  return {
    product_line: "",
    kit_or_box_id: "",
    tested: {},
    wearable: {},
    best_size: null,
    observations: {
      seating: { status: "flush", note: "" },
      coverage: { status: "full", note: "" },
      pinching_flattening: { status: "none", note: "" },
      gap_lift: { status: "none", note: "" },
    },
  };
}

type FingerState = {
  natural: Construction;
  sculpted: Construction;
  overall_preference: string;
  notes: string;
};

function emptyFinger(): FingerState {
  return { natural: emptyConstruction(), sculpted: emptyConstruction(), overall_preference: "Neither", notes: "" };
}

export function FitForm({
  token,
  participant,
  shape,
  sizes,
}: {
  token: string;
  participant: string;
  shape: string;
  sizes: string[];
}) {
  const [state, setState] = useState<Record<string, FingerState>>(() => {
    const s: Record<string, FingerState> = {};
    for (const f of FIT_FINGERS) s[f.key] = emptyFinger();
    return s;
  });
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function update(fk: string, mut: (fs: FingerState) => void) {
    setState((prev) => {
      const next = { ...prev, [fk]: JSON.parse(JSON.stringify(prev[fk])) as FingerState };
      mut(next[fk]);
      return next;
    });
  }

  const items = useMemo(() => {
    const out: any = {};
    for (const f of FIT_FINGERS) {
      const fs = state[f.key];
      const build = (c: Construction, construction: string) => {
        const wearable = sizes.filter((s) => c.wearable[s]);
        const tested = sizes.filter((s) => c.tested[s] || c.wearable[s]);
        return {
          product_tested: {
            brand: "Aprés",
            product_line: c.product_line,
            shape,
            construction,
            size_class: "Medium",
            kit_or_box_id: c.kit_or_box_id,
            pgl_architecture_id: pglArchitectureId(construction, shape),
          },
          sizes_tested: tested,
          best_size: c.best_size && wearable.includes(c.best_size) ? c.best_size : null,
          wearable_sizes: wearable,
          observations: c.observations,
        };
      };
      out[f.key] = {
        hand: f.hand,
        finger: f.finger,
        natural: build(fs.natural, "Natural"),
        sculpted: build(fs.sculpted, "Sculpted"),
        overall_preference: fs.overall_preference,
        notes: fs.notes,
      };
    }
    return out;
  }, [state, sizes, shape]);

  async function submit() {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/fit/${token}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items, collected_blind: true }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError((data?.details && data.details.join("; ")) || data?.error || "Submission failed");
      } else {
        setDone(true);
      }
    } catch (e: any) {
      setError(e?.message || "Network error");
    } finally {
      setSubmitting(false);
    }
  }

  if (done) {
    return (
      <main style={{ padding: "2rem", maxWidth: 640 }}>
        <h1>Thank you</h1>
        <p>Your fit feedback has been recorded. You can close this page.</p>
      </main>
    );
  }

  const cell: React.CSSProperties = { border: "1px solid #e2e8f0", borderRadius: 8, padding: "0.75rem", marginBottom: "0.5rem" };
  // Layout only — colour, background, border and placeholder contrast come
  // from the shared .handsy-field class in globals.css, so this form and
  // /try-these cannot drift apart.
  const sel: React.CSSProperties = {};

  return (
    <main style={{ padding: "1.25rem", maxWidth: 900, margin: "0 auto" }}>
      <h1>Fit Feedback — {shape}</h1>
      <p style={{ color: "#475569" }}>
        For each finger, try the tips and record what fits. Do this independently — there is no
        &ldquo;right answer&rdquo; shown here. For <strong>both Natural and Sculpted</strong>, mark which sizes you
        tried, which were wearable, your best size, and how it sat.
      </p>

      {FIT_FINGERS.map((f) => {
        const fs = state[f.key];
        return (
          <section key={f.key} style={{ ...cell, background: "#f8fafc" }}>
            <h2 style={{ margin: "0 0 0.5rem" }}>{f.label}</h2>

            {CONSTRUCTIONS.map((constr) => {
              const ckey = constr.toLowerCase() as "natural" | "sculpted";
              const c = fs[ckey];
              const wearableList = sizes.filter((s) => c.wearable[s]);
              return (
                <div key={constr} style={cell}>
                  <strong>{constr}</strong>{" "}
                  <span style={{ color: "#94a3b8", fontSize: 12 }}>({pglArchitectureId(constr, shape)})</span>
                  <div style={{ display: "flex", gap: "0.5rem", margin: "0.4rem 0", flexWrap: "wrap" }}>
                    <input
                      className="handsy-field"
                      placeholder="Product line (e.g. Gel-X)"
                      value={c.product_line}
                      onChange={(e) => update(f.key, (x) => (x[ckey].product_line = e.target.value))}
                      style={sel}
                    />
                    <input
                      className="handsy-field"
                      placeholder="Kit / box id"
                      value={c.kit_or_box_id}
                      onChange={(e) => update(f.key, (x) => (x[ckey].kit_or_box_id = e.target.value))}
                      style={sel}
                    />
                  </div>

                  <table style={{ fontSize: 13, borderCollapse: "collapse" }}>
                    <thead>
                      <tr style={{ color: "#64748b" }}>
                        <th style={{ textAlign: "left", paddingRight: 8 }}>Size</th>
                        {sizes.map((s) => (
                          <th key={s} style={{ padding: "0 3px" }}>{s}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td style={{ paddingRight: 8 }}>Tested</td>
                        {sizes.map((s) => (
                          <td key={s} style={{ textAlign: "center" }}>
                            <input
                              type="checkbox"
                              checked={!!c.tested[s]}
                              onChange={(e) => update(f.key, (x) => (x[ckey].tested[s] = e.target.checked))}
                            />
                          </td>
                        ))}
                      </tr>
                      <tr>
                        <td style={{ paddingRight: 8 }}>Wearable</td>
                        {sizes.map((s) => (
                          <td key={s} style={{ textAlign: "center" }}>
                            <input
                              type="checkbox"
                              checked={!!c.wearable[s]}
                              onChange={(e) =>
                                update(f.key, (x) => {
                                  x[ckey].wearable[s] = e.target.checked;
                                  if (e.target.checked) x[ckey].tested[s] = true;
                                  if (!e.target.checked && x[ckey].best_size === s) x[ckey].best_size = null;
                                })
                              }
                            />
                          </td>
                        ))}
                      </tr>
                    </tbody>
                  </table>

                  <div style={{ marginTop: 6 }}>
                    Best size:{" "}
                    <select
                      className="handsy-field"
                      value={c.best_size ?? ""}
                      onChange={(e) => update(f.key, (x) => (x[ckey].best_size = e.target.value || null))}
                      style={sel}
                    >
                      <option value="">none wearable</option>
                      {wearableList.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", marginTop: 6 }}>
                    {OBS.map((o) => (
                      <label key={o.key} style={{ fontSize: 13 }}>
                        {o.label}{" "}
                        <select
                          className="handsy-field"
                          value={c.observations[o.key].status}
                          onChange={(e) => update(f.key, (x) => (x[ckey].observations[o.key].status = e.target.value))}
                          style={sel}
                        >
                          {o.vocab.map((v) => (
                            <option key={v} value={v}>
                              {v}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}

            <div style={{ display: "flex", gap: "0.75rem", alignItems: "center", flexWrap: "wrap" }}>
              <label>
                Overall preference:{" "}
                <select
                  className="handsy-field"
                  value={fs.overall_preference}
                  onChange={(e) => update(f.key, (x) => (x.overall_preference = e.target.value))}
                  style={sel}
                >
                  {PREFERENCE.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
              <input
                className="handsy-field"
                placeholder="Notes (optional)"
                value={fs.notes}
                onChange={(e) => update(f.key, (x) => (x.notes = e.target.value))}
                style={{ ...sel, flex: 1, minWidth: 200 }}
              />
            </div>
          </section>
        );
      })}

      {error && <p style={{ color: "#b91c1c" }}>Error: {error}</p>}
      <button
        onClick={submit}
        disabled={submitting}
        style={{ padding: "10px 16px", background: "#0f172a", color: "white", borderRadius: 6, fontWeight: 600 }}
      >
        {submitting ? "Submitting…" : "Submit fit feedback"}
      </button>
    </main>
  );
}
