# HANDSY — Current-State Pipeline Map & Gap Analysis

**Application audit of `nail_id_capture-master` — pending direct comparison with the frozen engine package**
Prepared for Stacey · No code was modified · Read-only

> **Scope note.** This is an audit of the *application* only. Its conclusions about what the frozen engine needs are provisional until checked directly against the frozen Engine Beta v1 package (`Engine_Beta_v1_Current_Decision_Specification.md`, `engine_beta_v1_decision_spec.py`, `Engine_Beta_v1_Master_Review_v2_final.xlsx`) and the frozen Human Geometry / Product Geometry assets, none of which live in this repository. Beta v1 was developed and reproduced against those **frozen assets**, not against this app's exports. Where this document names a live app field as the source for an engine input, treat it as a *candidate to confirm against the engine spec*, not an established binding.

---

## 0. Orientation — the two HANDSY systems

There are **two HANDSY working folders**, both inspected for this audit:

- **Newer folder — `nail_id_capture-master`** (this repo): the artist dashboard + the capture/geometry work under active development. Next.js + Prisma/Postgres (Neon) + a `nail-measure-service` port of the width math.
- **Original folder — `uw-handsy-main`** (`phase_0…phase_3`): the original HANDSY system, **untouched and still live via `nail-id-capture-bice.vercel.app`**. It contains the original **Bob Cao top-down width pipeline** — `phase_3/calculation/width_calculator.py` computing the Shapely **minimum-rotated-rectangle** on the mm-space contour, exposed as `POST /api/v1/calculate_width_length` (the Postman surface, alongside `/calibrate`, `/segment`, `/upload`), storing `width_mm` + `length_mm` + `angle_deg` per image in a GCP-Postgres `measurements` table. This is the system that **calculated the original calibrated maximum top-down nail width and top-down length.**

Neither folder is the recommendation engine.

| Layer | Where it lives | State |
|---|---|---|
| **Original top-down width/length pipeline (Bob Cao)** | `uw-handsy-main/phase_3` — MRR `width_calculator.py`, `/api/v1/calculate_width_length`, GCP-Postgres, Postman | **Live** at `nail-id-capture-bice.vercel.app`; **source of `Wmax_mm`** (MRR short-axis). Its MRR `length_mm` is **archived/historical — not** the current engine `L_mm` |
| Artist/client capture app | `nail_id_capture-master` — Next.js 14 (`app/`, `components/`, `lib/`), Clerk auth, Prisma + Postgres (Neon), Cloudflare R2 | Working |
| Width measurement math (re-implementation) | `nail-measure-service/` FastAPI (SAM2 → homography → Shapely MRR → depth correction) — reproduces the original MRR math (README uses the uw-handsy V01 contour as its fixture) | Working (Phase 1/2) |
| Founder measurement workspaces | `app/measure/*` + `components/measure/*` (chord, W(z), transverse IC, longitudinal) | Working, founder-operated |
| Participant export | `prisma/export-participant.ts` (manual CLI) | Working, manual |
| **Human Geometry Cards** | Per-participant assets outside both repos (Human Geometry Library) | Believed current — the source of record for finished per-finger geometry, incl. recovered `L_mm` |
| **Engine Beta v1** (`engine_beta_v1_decision_spec.py`, `Engine_Beta_v1_*`) | **Not in either repo** | External |

**The single most important structural finding:** the frozen engine and the app are two disconnected worlds. The **engine is run externally, against the frozen Human and Product Geometry assets (the Human Geometry Cards)** — not against this app's outputs. The app's two JSON exports are not its input, and the engine's output never comes back into the app. In the app, the "Recommendation" is a **manual form Stacey types into by hand** — it is not computed from geometry and is not linked to a GeometryPackage.

**Corrected sub-finding (see the crosswalk in §1A):** the seven Beta v1 human inputs are assembled on the **Human Geometry Cards** (believed current, incl. recovered `L_mm`), not read live from this app's database. Provenance differs per variable:
- **`Wmax_mm`** comes from the **original Bob Cao top-down MRR pipeline** in `uw-handsy-main` (short-axis `width_mm`) — *not* the later W(z) tool's `Wmax_px`.
- **`L_mm` (canonical, engine-facing)** is the **card-calibrated cuticle-to-tip length** — `L_px` (cuticle→free-edge) converted to mm via the perspective-corrected calibration-card scale, confirmed complete for 60/60 fingers in HGL v1.16 and believed to be on the current cards. **This is a different construct from Bob's MRR `length_mm`, which is archived/historical.** There is **no confirmed live app-DB field** holding this canonical `L_mm` today. In particular, do **not** treat the app's `widthData.chordMeasurements[HF].length_mm` (an MRR long-axis, the same construct as Bob's archived length) as the engine's `L_mm`.
- **`h/c`** is persisted in the app (transverse IC `arcScore`).
- **`W25`–`W100`** are computed by the W(z) tool in pixels, **not DB-persisted**, but **preserved via the tool's "Export JSON" → Human Geometry Card** (mm conversion happens in the card workflow).

The two existing app exports are **not** an engine bridge (they carry only `h/c`). The blocked D4.10 longitudinal mm-scaling is **not** an engine blocker — Beta v1 uses the card-calibrated top-down `L_mm`, not longitudinal `lengthMm`/`h/L`/AP%.

---

## 1. Data model (Prisma) — where everything is stored

```
Artist ──< Client ──< CaptureSession ──< CaptureImage
                           │
HandsyFit ──< GeometryPackage (versioned, isCurrent) ─┘
                 widthData · lengthData · icData · longitudinalData · rawVariables
Product        (architectureData: null)
Recommendation (sizesLeft/Right JSON, manual) ──< FitNote / Revision
```

- **Client.status** enum exists (`PENDING_CAPTURE → PROCESSING → READY → ACTIVE / NEEDS_RECAPTURE`) but **no code ever advances it**. Every client sits at `PENDING_CAPTURE` forever. There is no state machine.
- **GeometryPackage** is the human-geometry store. **Five JSON fields — three actively-used measurement stores (each keyed `HAND_FINGER`, e.g. `LEFT_INDEX`) plus two effectively-unused fields:**
  - `widthData.chordMeasurements` — **chord results only** (top-down chord width/length). The W(z) profile is **not** written here — it is never persisted to the database (see §1A / Stage 4)
  - `icData.icMeasurements` — from transverse (front profile) curvature
  - `longitudinalData.longitudinalMeasurements` — from side profile
  - `lengthData`, `rawVariables` — declared but effectively unused
- A GeometryPackage is **auto-provisioned** the first time any measurement is accepted (creates a `HandsyFit` with `publicIdentifier: hf-auto-<sessionId>`, version 1, `isCurrent: true`, `pipelineVersion: 'founder-measure-v1'`).
- **Recommendation.geometryPackageId** exists in the schema but is **never populated** by the app (the manual form doesn't set it).
- **Revision** model (originalSize / revisedSize / direction / reason) exists but **no UI writes to it** — it's the closest thing to a fit-validation record, but it is unwired and per-recommendation, not a study capture.

---

## 1A. Beta v1 human-input crosswalk (source-to-engine)

The frozen engine consumes **seven human inputs** per finger. The **source of record is the Human Geometry Card** for each participant (believed current). This table traces each variable to where it originates and how it reaches the card. **Every binding is a candidate to confirm against the frozen engine spec** (see scope note).

| Beta v1 input | Origin / source of record | Confirmed live app-DB field? | Preserved via | Units |
|---|---|---|---|---|
| `L_mm` | **Card-calibrated cuticle-to-tip length** — `L_px` (cuticle→free-edge) → mm via perspective-corrected calibration-card scale; confirmed 60/60 in HGL v1.16 and believed to be on the current cards. **Distinct from — and supersedes — Bob's archived MRR `length_mm`.** | **No** (canonical `L_mm` is not persisted in the app; `L_px` exists in the W(z) tool result but is pixels/unpersisted, and the app's MRR `widthData…length_mm` is a *different* construct — do not use it) | Human Geometry Card / HGL v1.16 | mm — card-calibrated cuticle-to-tip |
| `Wmax_mm` | **Original Bob Cao top-down MRR max width** (`uw-handsy` `calculate_width_length`, short side). Newer app reproduces it as `widthData.chordMeasurements[HF].width_mm` | **Yes** (newer app `width_mm`) | Human Geometry Card | mm — top-down MRR short-axis, calibrated |
| `W25` | W(z) tool `wz-geometry` `W25_px` → **Export JSON → Human Geometry Card** | **No** | `wz-session-*.json` → card (mm conversion in card workflow) | px at source; mm on card |
| `W50` | W(z) tool `W50_px` → Export JSON → card | **No** | same | px → mm on card |
| `W75` | W(z) tool `W75_px` → Export JSON → card | **No** | same | px → mm on card |
| `W100` | W(z) tool `W100_px` → Export JSON → card | **No** | same | px → mm on card |
| `h/c` | Transverse IC `icData.icMeasurements[HF].arcScore` (= `sagittaPx / chordLengthPx`) | **Yes** (newer app) | Human Geometry Card | dimensionless ratio |

**Reading of the crosswalk:**
- **`L_mm` is card-sourced, not a live app field.** The canonical engine `L_mm` is the **card-calibrated cuticle-to-tip** length — confirmed 60/60 in HGL v1.16 and believed to be on the current Human Geometry Cards. The app's persisted `widthData.chordMeasurements[HF].length_mm` is an **MRR long-axis** — the same construct as Bob's **archived** `length_mm` — and must **not** be mapped into the engine as `L_mm`. The W(z) tool does compute the right *geometry* (`L_px` = cuticle→free-edge, `A→B`), but only in pixels and unpersisted; its mm form is confirmed in HGL v1.16 and believed to be on the current cards. **Persisting the canonical `L_mm` in the app is a later data-model/wiring task — not new measurement or recapture.**
- **`Wmax_mm` is resolved, not ambiguous:** the **original calibrated maximum top-down nail width** from the Bob Cao MRR pipeline (`uw-handsy` short-axis `width_mm`), reproduced by the newer app's width service. **Not** the later W(z) tool's `Wmax_px`. Confirm the exact field name the engine reads against the spec.
- **The four W(z) widths (`W25`–`W100`) are not DB-persisted, but were not lost.** `SessionSummary`'s **"Export JSON"** downloads a `wz-session-<id>.json` (full `result` + raw landmarks), used to **update the Human Geometry Card**, where mm conversion lives. Source of record is the card, via a manual JSON-to-card step.
- **Only `h/c` is carried by the two existing app JSON exports.** Those exports are not the engine's input path.
- **The engine's established input set is the Human Geometry Cards / frozen assets**, assembled from the original Bob Cao system (`Wmax_mm` only), the newer card-calibrated cuticle-to-tip method (`L_mm`), and the newer app's W(z) + IC tools (`W25`–`W100`, `h/c`) — not the newer app's database or its exports.

---

## 2. Stage-by-stage current-state map

Legend: 👁 = what the artist/client sees · 🖐 = manual step Stacey performs · 💾 = data written · → = what triggers the next stage

### Stage 1 — Participant / session creation
- **Exists:** Yes. `app/clients/new` creates a `Client`; `startCaptureSession` (server action on the client page) creates a `CaptureSession` (PENDING) with a 30-day `captureLinkToken`.
- 👁 Artist: a bare form (name/email) and a "Start Capture Session" button, then an "Open Capture Link" button.
- 🖐 Stacey: creates the client, clicks Start Capture Session.
- 💾 `Client` (status PENDING_CAPTURE), `CaptureSession` (status PENDING, token).
- → Next stage triggered by the client/artist opening the capture link.
- **Stops / improvises:** Client status never changes; no notion of "which participant is at which stage."

### Stage 2 — Capture (top-down, transverse, longitudinal in one flow)
- **Exists:** Yes. `app/capture-v2?token=…` runs a fixed 30-shot sequence: **10 top-down + 10 transverse (front profile) + 10 longitudinal (side profile)** = all 5 fingers × 2 hands per view (`lib/capture-v2/shot-spec.ts`). Top-down shots use a dark card on white paper for scale (card homography → `h_matrix`); transverse/longitudinal need no card.
- 👁 Client/artist: guided per-section instructions, live camera view with card-detection overlay, per-shot preview.
- 💾 Each shot uploaded via `POST /api/capture/[token]/image` → R2, one `CaptureImage` row (imageType, hand, finger, sequenceNumber, `h_matrix`). `POST /api/capture/[token]/submit` sets session `SUBMITTED`.
- → Session appears in the dashboard "Needs Review" list.
- **Note:** This **30-image sequence is the final, locked capture workflow** (the earlier 28-image version was superseded). The **three captured views are top-down, transverse, and longitudinal**, collected as one continuous 30-shot capture. **W(z) is not a capture type** — it is a downstream measurement derived from the top-down images.

### Stage 3 — Quality review
- **Exists:** Partially, and it is purely visual. `dashboard` shows a "Needs Review" list of SUBMITTED sessions; `dashboard/captures/[id]` shows the uploaded images in a grid.
- 👁 Stacey: thumbnails only. No pass/fail gate, no blur/coverage flags surfaced here.
- 🖐 Stacey: eyeballs the images, then clicks "Measure Chord Width →" or "Measure W(z) →".
- **Stops / improvises:** No automated QC. A per-measurement `regionBlurScore` is computed later during measurement but is **not** used as a gate. There's no "accept/reject capture" action. Retakes go through the separate **Request Recapture** form on the client page (creates a RECAPTURE session targeting a specific finger/hand).

### Stage 4 — Measurement (founder-assisted) → produces geometry
**Four** separate founder workspaces, each launched by URL with `?sessionId=`. **Stacey does the clicking on every finger.** Only the **three database-backed tools (chord, transverse, longitudinal)** have an **Accept** action that updates the GeometryPackage; the **W(z) tool** has no Accept — it only offers **Export JSON** (preserved to the card manually, not the DB).

| Workspace | Route | Input images | Writes to | Notes |
|---|---|---|---|---|
| Chord width | `/measure/chord` | TOP_DOWN | `widthData.chordMeasurements` (DB) | Calls the Python service `POST /api/v1/chord_width` (`NAIL_MEASURE_SERVICE_URL`, default `localhost:8000`) for SAM2 width → persists `width_mm`, `length_mm` |
| W(z) profile | `/measure/wz` | TOP_DOWN | **No DB write** → **"Export JSON" download → Human Geometry Card** | Founder clicks A (cuticle), B (free-edge), and W0/W25/W50/W75/W100 sidewalls. `SessionSummary` computes `L_px` (= cuticle-to-tip `A→B`, the geometry behind canonical `L_mm`), `W*_px`, `Wmax_px`, `retention_pct` in **pixels** and offers **Export JSON** (`wz-session-*.json`, full result + landmarks). No `wz/accept` route; values reach the card via the manual JSON-to-card step, where card-scale mm conversion happens. |
| Transverse IC | `/measure/transverse` (D4.9) | TRANSVERSE | `icData.icMeasurements` (DB) | Founder places chord + apex; computes IC curvature (`arcScore` = `h/c`) |
| Longitudinal | `/measure/longitudinal` (D4.10) | LONGITUDINAL | `longitudinalData.longitudinalMeasurements` | Founder places cuticle/free-edge/apex; mm scaling falls back to pixel ratios per D4.10 notes. **See correction below — the frozen engine does not use these longitudinal values, so this is not an engine blocker.** |

> **Correction — engine-facing `L_mm` is the card-calibrated cuticle-to-tip length, not a longitudinal or MRR field.**
> Beta v1 maps human W25/W50/W75/W100 positions onto the product using the **card-calibrated cuticle-to-tip length `L_mm`**: `L_px` (cuticle→free-edge, the `A→B` axis) converted to mm via the perspective-corrected calibration-card scale. HGL v1.16 recovered it for all 60 development fingers; it is confirmed in HGL v1.16 and believed to be on the current Human Geometry Cards. It does **not** use D4.10 longitudinal `lengthMm`/`h/L`/AP%.
> **There is no confirmed live app-DB field for this canonical `L_mm`.** The W(z) tool computes the correct geometry (`L_px = distance(A,B)`) but only in pixels and unpersisted; the mm value is confirmed in HGL v1.16 and believed to be on the current cards. The app's persisted `widthData.chordMeasurements[HAND_FINGER].length_mm` is the **MRR long-axis** — the same construct as Bob's **archived** `length_mm` — and must **not** be mapped into the engine as `L_mm`.
> Therefore the blocked **longitudinal** mm scaling is **not** a blocker for the engine's coverage calculation. And persisting the canonical `L_mm` in the app is a **later data-model/wiring task**, not new measurement or recapture — for the pilot, read `L_mm` from the current Human Geometry Cards.

- 💾 Each "accept" merges one `HAND_FINGER` record into the current GeometryPackage (auto-provisioning it on first accept).
- → No automatic trigger. Stacey decides when a participant is "done."
- **Stops / improvises:** Three DB-writing tools plus the W(z) tool, run one finger at a time, no unified "measure this participant" view. The capture viewer only links **chord/W(z)** — the transverse and longitudinal workspaces must be reached by hand-editing the URL. The W(z) profile depends on the manual Export-JSON → card step to be preserved.

### Stage 5 — Geometry completion
- **Exists:** Implicitly, not explicitly. There is **no "geometry complete" flag or status**. "Complete" = 10/10 fingers present in a given JSON bucket, and that is only ever computed inside the export script.
- 💾 GeometryPackage accumulates up to 10 keys per bucket.
- **Stops / improvises:** Nothing tells Stacey "this participant has all required per-finger geometry" (the 30 refers to capture images and does not include the separate W(z) workflow, which isn't DB-tracked at all). She tracks completeness herself. `lengthData` and `rawVariables` are never populated.

### Stage 6 — Export (a partial dump, not the engine feed)
- **Exists:** Yes — `prisma/export-participant.ts`, run manually: `npx tsx prisma/export-participant.ts <ParticipantName>`.
- 🖐 Stacey: runs the CLI per participant. It finds the best TRANSVERSE and best LONGITUDINAL session (10/10 wins, else most recent partial) and writes **two JSON files** to `Desktop/Handsy Platform/Human Geometry Assets/Participants/<Name>/Working Analysis/`.
- 💾 `<name>-transverse-ic-export.json` and `<name>-longitudinal-export.json`. Read-only against the DB.
- **Scope note (this export is not the engine feed):** the export's SELECT pulls **only `icData` + `longitudinalData`** — it never selects `widthData`, carries only `h/c` of the seven inputs, and was never the engine's input path. Do not "fix" it by mapping the app's `widthData…length_mm` into `L_mm`: that field is the MRR long-axis (Bob's archived construct), **not** the canonical card-calibrated cuticle-to-tip `L_mm`.
- **Source of record note:** for the pilot, the finished per-finger geometry lives on the **Human Geometry Cards** (believed current), not in this app's DB export. The card consolidates multiple sources — **`Wmax_mm`** from the original Bob Cao MRR pipeline, **canonical `L_mm`** from the card-calibrated cuticle-to-tip method (HGL v1.16, 60/60), the **W(z) Export-JSON widths** (`W25`–`W100`), and the app's IC **`h/c`**. The pilot should read all seven variables from the cards.

### Stage 7 — Engine input
- **Exists:** No established bridge. The frozen engine was developed and reproduced against the **frozen Human Geometry / Product Geometry assets (the cards)** — those, not this app's exports, are its input set. The two JSON files this app produces (`transverse-ic`, `longitudinal`) carry only `h/c`; they omit `Wmax_mm`, cannot supply the card-calibrated `L_mm` (no live app field for it), and cannot supply `W25`–`W100` (pixel-only, unpersisted — §1A). There is no adapter shaping app data → the structure `engine_beta_v1_decision_spec.py` expects.
- **Stops / improvises:** Feeding the engine from the app today is not possible for five of seven variables. The engine's inputs come from the Human Geometry Cards. This is why the pilot's minimum bridge (§4) reads the seven variables **from the cards**, not from the app.

### Stage 8 — Recommendation output
> **Distinction — dashboard recommendations are NOT frozen-engine output.** The artist dashboard has a working clients + recommendation feature, but its `Recommendation` rows are **manually entered**, not engine-generated. There is **no evidence in either repo that the frozen engine ever produced a formal whole-set compatibility result** wired into the app. Do not read the dashboard's recommendation list as engine output.

- **Exists:** Not as an automated output. The engine runs **outside** both repos. Its results are **not written back** to the database by any code path.
- What the app *does* have: a **manual `RecommendationForm`** on the client page where Stacey selects a Product from a dropdown and **types every finger's size by hand** (`createRecommendation`). This creates a `Recommendation` row that is **not linked** to any GeometryPackage and is unrelated to the engine's computation. It has no Natural/Sculpted construction decision (the engine's finger-level output), and no shape-compatibility % or whole-set status (summaries separately derived from that output) — none of which the form represents.
- 👁 Artist: a list of manually-entered recommendations (product name + 10 sizes).
- **Stops / improvises:** The connection "geometry → engine → locked recommendation record" does not exist. Everything between the geometry and the typed form is off-platform and in Stacey's head.

### Stage 9 — Physical fit validation
- **Exists:** No. There is **no data model or UI** for: showing the artist the exact recommended tips, asking "is each unmodified tip wearable?", recording adjacent-size tests, or classifying the failure by engine stage. The `Revision` table is the nearest primitive but is unwired and not designed for this study.

---

## 3. Answers to the per-stage audit questions (summary)

| Question | Answer |
|---|---|
| Is there a participant-level progress view? | **No.** Dashboard shows global counts + a "Needs Review" list. No per-stage / per-finger completeness view. |
| What does Stacey do manually? | Create client, start session, eyeball QC, click-measure across the chord/transverse/longitudinal tools **plus the W(z) tool**, **download the W(z) Export JSON and update the Human Geometry Card**, run the engine off-platform, and **type** recommendations into the dashboard by hand (not engine output). |
| What triggers each next stage? | Only two automatic triggers exist: capture submit → "Needs Review"; measurement accept → GeometryPackage write. Everything else is Stacey deciding to move on. |
| Adapter between stored geometry and the frozen engine? | **None, and the existing 2-file export is not an engine bridge.** It carries only `h/c`; omits `Wmax_mm`; has no live field for the card-calibrated `L_mm`; and cannot supply `W25`–`W100` (pixel-only, unpersisted — §1A). The engine's established inputs are the Human Geometry Cards, not these files. |
| How does engine output become a locked participant record? | **It doesn't.** No write-back; recommendations are manually typed and not versioned/timestamped/locked. |
| How do returned fit results enter the validation dataset? | **No mechanism.** No fit-validation capture exists. |
| Where does the workflow stop / require improvisation? | At every seam after "measurement accepted": completion tracking, export scope, engine hand-off, recommendation write-back, and fit validation are all manual or absent. |

---

## 4. Gap analysis — current pipeline vs. required pilot flow

The pilot flow requires, per participant: capture → run frozen engine → **lock & timestamp predictions** → show exact recommended tips → record wearable? per finger → test adjacent sizes on failure → classify failure by engine stage. Dividing the gaps:

### A. The minimum three-person bridge (Lily, Chelle, Kiva)

The three-person pilot does **not** require any in-app software — no adapter, no database prediction model, no wired dropdown, no in-app validation UI. It requires a **coherent, repeatable manual bridge** that produces reproducible pilot artifacts.

**Precondition — one-time card-completeness check.** Before the pilot, directly verify each pilot participant's Human Geometry Card has all seven variables present for all ten fingers. `L_mm` is **confirmed 60/60 in HGL v1.16**, but the individual cards are only **believed** current — treat them as unverified until this check is done. This is a completeness/consistency check, not remeasurement.

Minimum steps, per participant:

1. **Assemble and export the seven human variables** (`L_mm`, `Wmax_mm`, `W25`, `W50`, `W75`, `W100`, `h/c`) for all ten fingers — read from the participant's **Human Geometry Card** (source of record; see §1A), which consolidates `Wmax_mm` (original Bob Cao MRR), the card-calibrated cuticle-to-tip **`L_mm`** (confirmed 60/60 in HGL v1.16), the W(z) Export-JSON widths, and the app's IC `h/c`. In particular, read **`L_mm` from the card** — not from the app's MRR `length_mm`. Output a single per-participant input set. (No new measurement or recapture required once the card-completeness check passes.)
2. **Manually select the shape** to evaluate (Almond / Coffin / Stiletto) — a human choice, not a UI dropdown.
3. **Run the frozen engine** (`engine_beta_v1_decision_spec.py`) against that input set for the selected shape.
4. **Save a timestamped, uneditable output** — the engine's **finger-level** construction + size decisions, frozen at the moment of the run and never edited afterward. (The frozen engine produces per-finger decisions only; any whole-set summary must be **separately derived and labelled**, not read as engine output.)
5. **Provide the exact recommended tips** to the artist (the unmodified sizes the engine returned).
6. **Record results in a structured validation workbook** — per finger: wearable yes/no for a paid custom set, adjacent sizes tested on failure, which alternative worked, and the engine stage the failure is attributed to.

Everything here can be a spreadsheet + a script run + a saved file. The point is reproducibility and lock/timestamp integrity, not application development.

### B. May remain manual during the 3-person pilot
1. Client creation, session start, and the recapture request flow.
2. Founder-assisted measurement clicking across the four workspaces (chord, W(z), transverse, longitudinal) — inherently manual today and fine to keep so.
3. Assembling the seven variables and running the engine via script/CLI rather than any in-app button.
4. Shape selection as a human decision.
5. Quality review by eyeballing thumbnails.
6. The blocked longitudinal mm-scaling (pixel-ratio fallback). **Not a pilot blocker** — Beta v1 does not use D4.10 longitudinal `lengthMm`/`h/L`/AP% in its coverage calculation. Leave as-is; revisit only if a future engine version consumes longitudinal mm values.

### C. Required before recruiting new artists (24 refinement / 20 holdout)
1. **A participant-level progress view** (per-finger completeness across the seven variables and capture→measure→engine→validation status). Manual tracking won't scale past ~6 people.
2. **A real Client status machine** (advance PENDING_CAPTURE → … → validated) so cohorts can be managed.
3. **Unify the measurement entry points** — one "measure this participant" surface linking all four workspaces (today transverse/longitudinal are reached by hand-editing URLs), and surface the blur/quality scores as review gates.
4. **Persist the canonical human variables in the app** — add persisted, mm-calibrated fields for the card-calibrated cuticle-to-tip **`L_mm`** (currently on the card only; the app has `L_px` unpersisted and an unrelated MRR `length_mm`), the **W(z) profile** `W25`–`W100`, and a clearly-named **`Wmax_mm`** distinct from the W(z) `Wmax_px`. This is a **data-model/wiring task, not new measurement or recapture**, and is the prerequisite for any in-app adapter later.
5. **Blind-holdout integrity controls** — "collect captures without asking known sizes" and "lock predictions before showing tips." Enforce lock/timestamp and prevent edits after reveal (the pilot workbook does this manually; new-artist scale needs it enforced).

### D. Later productization
1. **In-app adapter: GeometryPackage → engine input**, matching the exact structure `engine_beta_v1_decision_spec.py` expects and supplying all seven variables from persisted app fields. (Depends on C.4.)
2. **Artist-facing recommendation UI driven by the engine** — the shape **dropdown**, plus a compatibility % and a whole-set status **separately derived from the engine's finger-level decisions and labelled as a summary** — replacing the manual typing form.
3. **A database prediction model with engine write-back** — automatic geometry → engine → locked participant record, versioned and timestamped, no CLI.
4. **An in-app fit-validation UI** replacing the manual validation workbook.
5. The **compatibility-percentage definition** itself (explicitly still undefined and unvalidated — must not conceal an unsupported finger).
6. **Complete-set policy decision** (single-construction vs mixed Natural/Sculpted) surfaced in the product, after workflow/inventory/visual-consistency review.
7. Automated QC gating, notifications, and self-serve client capture at scale.

---

## 5. The three pilot artifacts to produce first (recommended focus)

These are **reproducible study artifacts**, not application features. They are what the three-person pilot needs and nothing more:

1. **A confirmed seven-variable input set, per participant.** One assembled record of `L_mm`, `Wmax_mm`, `W25`, `W50`, `W75`, `W100`, `h/c` for all ten fingers, **read from the Human Geometry Cards after the one-time card-completeness check (§4A)** — with `L_mm` taken as the card-calibrated cuticle-to-tip value (not the app's MRR `length_mm`) per §1A. This is the reproducible input the frozen engine runs against.
2. **A timestamped, uneditable engine-output file, per participant.** The engine's **per-finger** construction + size decisions for the manually-selected shape, frozen at run time and never edited — satisfying the pilot's "lock predictions before showing the artist" standard without any in-app prediction model. (The engine emits finger-level decisions only; any whole-set summary is **separately derived and labelled**.)
3. **A structured validation workbook.** One row per finger recording wearable yes/no, adjacent sizes tested, which worked, and the attributed engine-failure stage — the dataset the study exists to produce.

Stages 1–6 of the app largely exist and work. The pilot does not require closing the app's Stage 7–9 gaps in software; it requires producing the three artifacts above by a coherent, repeatable manual process. Building those gaps in software (in-app adapter, engine-driven UI, prediction write-back, validation UI) is **later productization** (§4D), gated on first persisting the canonical human variables in-app — the card-calibrated `L_mm`, the W(z) profile, and a disambiguated `Wmax_mm` (§4C.4), a data-model/wiring task, not new measurement.

---

*Next step per your brief: review this map. Implementation should begin only after you agree it reflects reality.*
