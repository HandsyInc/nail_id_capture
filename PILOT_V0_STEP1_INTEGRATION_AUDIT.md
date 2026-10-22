# HANDSY Pilot v0 — Step 1 Integration Audit

**Scope:** read-only trace of `nail_id_capture-master` (active pilot) against `uw-handsy-main` (original).
**Question answered:** can the active pilot reliably produce every authoritative input the frozen engine requires, and where does it quietly depend on something outside itself?
**Nothing was edited, moved, merged, or re-run.** The feedback flow was not re-tested.

**Headline:** the loop is real and closed. Two things sit outside the pilot repo — the frozen engine file (by design) and the SAM2 segmentation module (**not** by design). One correctness gap is live: `canonicalKeys` / `LMM_FLAG` is never passed from the app.

> ### ⚠️ Status update — findings 5.1 and 5.2 are now FIXED
>
> This document is preserved as the record of what was found. **Sections 1–4 describe the state before the fixes** and are no longer current in two places:
>
> - **`canonicalKeys` is now passed** (§2.6 "Live correctness gap") — closed.
> - **The `handsy_sam2` dependency on `uw-handsy-main` is gone** (§3) — closed.
>
> See **§7 Addendum** at the end for what changed and the revised dependency list. Recommendations 5.3–5.7 remain open and were deliberately not implemented.

---

## 1. Measurement-to-engine handoff table

| Value | Created by | Units | Persisted at | Reaches snapshot via | Reaches engine as | Classification |
|---|---|---|---|---|---|---|
| **`Wmax_mm`** | `nail-measure-service` `/api/v1/chord_width` → `measure.py::calculate_width_from_mrr` (Shapely MRR **short** side on mm-space contour) → `depth_correct(w, h=25, D=269)` | **mm**, depth-corrected | `GeometryPackage.widthData.chordMeasurements[HF].width_mm` | `createAndPrefillDraft` → provenance `PREFILLED_CHORD` | `HUMAN[fid]["Wmax_mm"]` | ⚠️ **External dependency** — local FastAPI **+ `handsy_sam2` from `uw-handsy-main`** |
| **`h_c`** (transverse / IC) | Client-side in `TransverseWorkspace` / `TransverseCanvas`: `arcScore = sagittaPx / chordLengthPx` | **dimensionless ratio** | `GeometryPackage.icData.icMeasurements[HF].arcScore` | `createAndPrefillDraft` → `PREFILLED_TRANSVERSE` | `HUMAN[fid]["h_c"]` (nullable) | ✅ **Fully contained** |
| **`L_mm`** | `lib/measure/wz-derive.ts::deriveLmm` — `\|H·A − H·B\| × (D−h)/D` from W(z) cuticle/free-edge clicks + `CaptureImage.h_matrix` | **mm**, card-calibrated + depth-corrected | *not* persisted as a measurement; written straight to the snapshot | explicit founder button `applyDerivedLmm` → `DERIVED_LENGTH`; else typed → `FOUNDER_ENTERED` | `HUMAN[fid]["L_mm"]` | 🟡 **Founder-operated, acceptable** — one explicit click per session, or typed from the HGL card |
| **`W25/W50/W75/W100`** | `lib/measure/wz-derive.ts::deriveRetentions` — `station_px ÷ max(W25..W100_px) × 100` | **retention %** of the finger's own sampled max (scale-free) | source pixels at `widthData.wzMeasurements[HF].pixels` | explicit founder button `applyDerivedWz` → `DERIVED_WZ`; else typed | `HUMAN[fid]["W25".."W100"]` | 🟡 **Founder-operated, acceptable** |
| **`W0`** | `computeWz` → `W0_px` | pixels | `wzMeasurements[HF].pixels.W0_px` | — | **never** | ✅ Correctly excluded — the frozen engine does not consume `W0` |
| **Approved snapshot** | `approveSnapshot()` | — | `CanonicalGeometrySnapshot` (`status=APPROVED`, `approvedAt`, `approvedByArtistId`) | — | read verbatim by `runEngineForCurrentSnapshot` | ✅ **Fully contained** |
| **Locked result** | `run_engine.py` → `predict_finger_shape()` | — | `LockedPrediction` (`results` Json, `engineFileSha256`, `enginePath`) | — | — | ⚠️ **External by design** — frozen `.py` lives outside both repos |

---

## 2. Per-value trace

### 2.1 `Wmax_mm` — is it the chord/MRR short-axis width in mm?

**Yes, confirmed.** `nail-measure-service/measure.py::calculate_width_from_mrr` sorts the MRR edge lengths and takes `width_mm = edge_lengths[(argmax + 1) % 4]` — the shorter side — on the **mm-space** contour (after `H`), then applies `(D − h)/D`. This is the same code as `uw-handsy-main/phase_3/calculation/width_calculator.py`; the pilot file says so in its docstring and the two are functionally identical.

Calibration chain:

1. `h_matrix` is computed **in the browser at capture time** (`lib/capture-v2/card-homography.ts`) and stored on `CaptureImage.h_matrix` by `POST /api/capture/[token]/image`. Note `h_matrix: hMatrix ?? undefined` on update — a retry without card detection cannot null out a good matrix.
2. `app/api/measure/chord/route.ts` applies `resolveCardFrame()` (`lib/measure/card-frame.ts`) at **read time** to fix portrait-capture matrices that assigned 85.6 mm to the 53.98 mm edge. The corrected `H` is what the service measures with; the stored matrix is never rewritten. `card_frame.correctionApplied` is returned top-level.
3. Founder clicks the nail → SAM2 contour → MRR → depth correction → founder accepts.

**Distinguished from `Wmax_px`:** `lib/measure/wz-geometry.ts::computeWz` produces `Wmax_px = max(W25_px, W50_px, W75_px, W100_px)` — a **pixel** quantity from the five-station sidewall sampling, saved at `widthData.wzMeasurements[HF].pixels.Wmax_px` and stamped `canonicalUse: 'REFERENCE_ONLY'`. Verified by grep: **no code path reads that field**. `deriveRetentions` recomputes its own local maximum from the four station pixels and uses it only as a divisor. The two never touch.

**Dependencies:** `NAIL_MEASURE_SERVICE_URL` (default `http://localhost:8000`) → local FastAPI → `segment.py::segment_nail`. See §3 for the SAM2 finding.

### 2.2 Transverse curvature / `IC` → `h_c`

Measured entirely client-side: founder places two chord endpoints and an apex on a `TRANSVERSE` image (auto-proposal via `PERP_BISECTOR_GRADIENT`, founder accepts or corrects; the delta is stored as `apexProvenance.correctionMagnitude`). `POST /api/measure/transverse/accept` persists `chordLengthPx`, `sagittaPx`, `arcScore`, plus mm-space `chordWidthMm`/`sagittaMm`/`icMm` (null when no homography).

**The prefill takes `arcScore`, not `icMm`.** That is correct and is documented against measured evidence — `validation/studies/S2_report.md:37`: *"The transverse re-click study's `original` arcScore values are literally the frozen engine's `h_c` inputs — verified value-for-value."* `h_c` is a dimensionless ratio in the engine, not a millimetre height.

`h_c` may legitimately be null (`ALL_FIELDS` includes it; `REQUIRED_FIELDS` does not) — the engine handles absence via `ARTIST_CONFIRM`.

No external service. **Fully contained.**

### 2.3 Longitudinal / `L_mm`

There are three candidate sources. Only one is canonical, and the code is unusually explicit about it.

| Source | Status |
|---|---|
| Chord `length_mm` (MRR **long** axis) | **Prohibited.** `canonical-geometry.ts:23-30` — *"that prohibition is absolute."* Verified: no prefill or derivation path reads it. |
| W(z) `deriveLmm` — `\|H·A − H·B\| × (D−h)/D` | **Canonical, engine-facing.** Applied only by explicit founder action. Physically validated (ZZ Stacey Test 02: 12.61 vs 12.5 mm ruler; 11.49 vs 11.4 mm). |
| `/measure/longitudinal` → `longitudinalData.longitudinalMeasurements` | **Historical/local only.** Grep-verified: written by its accept route, read only by `countMeasurements` for the readiness panel. **Nothing longitudinal reaches the engine.** W1 says the same: *"the frozen engine does not consume it."* |

**Unresolved seam:** `deriveLmm` inherits the standing `h = 25 mm`, `D = 269 mm` assumption (it warns about this in its own output). It is the same assumption the chord tool uses, deliberately, so `L_mm` and `Wmax_mm` sit in one calibration frame rather than two — but a systematic error there moves both together. Neither the snapshot nor `LockedPrediction` records which `h`/`D` were used.

**Manual step:** the founder must press *"Apply derived L_mm to draft"*, or type the HGL card value. Never automatic.

### 2.4 W(z) — `W0`, `W25`, `W50`, `W75`, `W100`

**What exists today:** `/measure/wz?sessionId=` → twelve clicks per finger → `SessionSummary` *"Save to session"* → `POST /api/measure/wz/accept` → `widthData.wzMeasurements[HF]` (sibling of `chordMeasurements`, deliberately placed where prefill cannot see it).

**Units:** everything persisted is **pixels** (`L_px, W0_px, W25_px…W100_px, Wmax_px`).

**How they influence the engine:** only through `applyDerivedWz`, which writes **percentages**, not pixels or mm:

```
retention(station) = station_px ÷ max(W25_px, W50_px, W75_px, W100_px) × 100
```

This is correct against the engine's own line 99 (`w_h = human['W25']/100 * Wmax_mm`) and is scale-free — no homography, no depth correction, no double-scaling. `W0` is excluded from the maximum and from the output, matching `S1c`: human `W0` *"exists in the framework and is explicitly not used by this engine."*

**Two real risks:**

- **No auto-save.** The W(z) workspace holds twelve clicks per finger in React state. If the founder navigates away without pressing *Save to session*, the work is gone — and both derivations then have nothing to read. The UI warns, but nothing blocks.
- **A coherence assumption nobody has measured.** `deriveRetentions` sets the widest of four sidewall stations to exactly 100, and the engine then multiplies that 100 by `Wmax_mm` — the chord MRR short axis. That asserts *the widest sampled station equals the whole-contour MRR width*. These are two different constructs measured by two different tools. The code warns only in the narrow `W25`-is-max case. This is the most likely place for a quietly wrong number.

### 2.5 Approved geometry snapshot

**Contains:** `clientId`, `geometryPackageId`, `captureSessionId` (provenance only), `version`, `isCurrent`, `status`, `source` (`"HGL / founder-confirmed"`), and `fingerValues` — ten `HAND_FINGER` keys, each `{ L_mm, Wmax_mm, W25, W50, W75, W100, h_c }` where every field is `{ value, provenance }`. Provenance is one of `PREFILLED_CHORD`, `PREFILLED_TRANSVERSE`, `DERIVED_WZ`, `DERIVED_LENGTH`, `FOUNDER_ENTERED`, `EXCLUDED`, `null`.

**Immutable at:** `approveSnapshot()` — sets `status=APPROVED`, `approvedAt`, `approvedByArtistId`, after `isSnapshotComplete()` verifies all six required fields on every non-excluded finger. **All four mutators refuse a non-DRAFT row**: `saveSnapshotDraft`, `applyDerivedWz`, `applyDerivedLmm`, `setFingerExcluded`. `startNewDraftVersion` creates `version + 1` and moves the `isCurrent` pointer; it never touches the approved row.

**Does the engine consume that exact version?** Yes. `runEngineForCurrentSnapshot` reads `getCurrentSnapshot`, throws unless `status === "APPROVED"`, and `LockedPrediction.snapshotId` is an FK pinning the exact row. A later v2 cannot retroactively change what a locked prediction used.

**Two gaps:**

- The snapshot records **no measurement-side integrity marker** — no `h`/`D` constants, no `card_frame.correctionApplied` flag, no hash of `wz-derive.ts`. The engine side has `engineFileSha256`; the measurement side has only per-field provenance tags.
- `getCurrentSnapshot` filters on `isCurrent`. Once a new draft is started, the previously approved version can no longer be selected for an engine run. Not a wrong-value risk, but it means *"run engine"* always means *"run whatever is current."*

### 2.6 Frozen-engine inputs and locked results

**Invocation path:**

```
/clients/[id]/locked-predictions  (page.tsx, gated on isEngineRunAvailable())
  → runEngineForCurrentSnapshot() | runAllThreeShapes()   [geometry/actions.ts]
  → runFrozenEngine()                                     [lib/engine-runner.ts]
  → spawn python3 engine-runner/run_engine.py             (JSON on stdin/stdout)
  → importlib loads engine_beta_v1_decision_spec.py fresh
  → engine.HUMAN[HANDSY_<clientId>_<L|R>_<FINGER>] = {...}
  → engine.predict_finger_shape(fid, shape)   ← unmodified
```

**Inputs:** per included finger `{L_mm, Wmax_mm, W25, W50, W75, W100, h_c}`; plus `shape`, `participantKey = HANDSY_<clientId>`, `excludedFingers`. The runner validates that the ten `HAND_FINGER` keys are covered exactly once and that all six required numerics are non-null. Injection uses app-specific keys so a silent fallback to the frozen file's embedded `LILY_*`/`ALEXA_*` data is impossible.

**Output persistence:** one `LockedPrediction` row per shape — `results` verbatim, `engineIdentifier`, `engineFileSha256`, `enginePath`, `runAt`, `runByArtistId`. Grep-verified: **no `update` or `delete` against `LockedPrediction` anywhere in the codebase.** `ResultLink` and `ValidationFeedback` are separate models precisely so minting a link never issues an UPDATE against a locked row.

**Dependencies outside the pilot repo:**

- `/Users/staceywelton/Desktop/Engine Beta v1.0 - Frozen Prospective Pipeline/engine_beta_v1_decision_spec.py` — hardcoded default in `engine-runner.ts:10`, overridable via `ENGINE_SCRIPT_PATH`. Not in either repository; not inspectable in this audit. `isEngineRunAvailable()` is a filesystem check, not an env flag, so a deployed instance cannot pretend to have it.
- `python3` on PATH.

**🔴 Live correctness gap — `canonicalKeys` is never passed.**

`run_engine.py` accepts an optional `canonicalKeys` map so that when the injected values belong to a participant embedded in the frozen file, the engine's own `LMM_FLAG` data-quality flag (keyed by e.g. `ALEXA_L_PINKY`) is carried across to the injected key. `runFrozenEngine` accepts the parameter. **`runEngineForCurrentSnapshot` never supplies it** — it calls `runFrozenEngine(participantKey, shapeLabel, fingerValues, excludedFingers)` with four arguments.

Consequence: for any of the six embedded participants (Lily, Chelle, Alexa, Rachel, Samantha, Kiva), an app-driven run silently skips a check the frozen engine *does* apply to that same real finger. The result can differ from the frozen engine's own answer. For a genuinely new participant this is a no-op. Given that the pilot cohort and the embedded cohort share names, this is a real risk, not a theoretical one.

---

## 3. Dependency map

### Inside `nail_id_capture-master` and dependable

| Concern | Files |
|---|---|
| Hosted capture (30 shots) | `app/capture-v2/`, `components/capture-v2/*`, `app/api/capture/[token]/{image,submit,upload-url}` |
| Card homography | `lib/capture-v2/card-homography.ts`, `card-detector.ts`, `lib/measure/card-frame.ts` |
| Transverse / IC | `app/measure/transverse/`, `components/measure/Transverse*`, `app/api/measure/transverse/accept` |
| W(z) capture + persistence | `app/measure/wz/`, `components/measure/Wz*`, `SessionSummary.tsx`, `app/api/measure/wz/accept` |
| Derivations | `lib/measure/wz-derive.ts` (+ `scripts/wz-derive.test.ts`) |
| Snapshot + approval | `lib/canonical-geometry.ts`, `app/clients/[id]/geometry/{page,actions}.ts` |
| Engine bridge | `lib/engine-runner.ts`, `engine-runner/run_engine.py` |
| Locked results + participant output | `LockedPrediction`, `ResultLink`, `app/r/[token]`, `app/try-these/[token]`, `lib/try-these.ts` |
| Evidence base | `validation/studies/` (S0–S3, W1, S1c, S2b) |

### Outside the pilot repo

| Dependency | Where | Needed for | By design? |
|---|---|---|---|
| Frozen engine `.py` | `~/Desktop/Engine Beta v1.0 - Frozen Prospective Pipeline/` | every engine run | ✅ Yes — local-only, `.vercelignore`d path, sha256 recorded |
| `nail-measure-service` FastAPI | in-repo, but `.vercelignore`d and `localhost:8000` | `Wmax_mm` | ✅ Yes |
| **`handsy_sam2`** | **`uw-handsy-main/phase_3/handsy_sam2/`** | **`Wmax_mm` segmentation** | ❌ **No — see below** |
| `sam2.1_hiera_large.pt` (898 MB) | `nail-measure-service/models/` — gitignored | segmentation | ⚠️ Untracked, machine-local |
| Old Cloud Run API | `app/page.tsx:110` → `https://uw-handsy-107520900999.us-central1.run.app` | legacy `/` demo page only | ⚠️ Dead weight |
| Founder Desktop asset tree | all `prisma/seed-participant-*.ts`, `export-participant.ts` | seeding / export only | 🟡 Dev tooling, not the beta loop |

**The `handsy_sam2` finding, precisely.** `nail-measure-service/segment.py` does:

```python
try:    from handsy_sam2 import predict_segment, create_mask_overlay   # Docker image
except: try:  from sam2 import predict_segment, create_mask_overlay    # local dev
        except: _SAM2_AVAILABLE = False
```

The installed package in `.venv310` is `sam_2-1.0` — **Meta's upstream SAM2**, whose `__init__.py` exports only Hydra config initialisation. It does not define `predict_segment` or `create_mask_overlay`. The only place in either repository that defines those two functions is `uw-handsy-main/phase_3/handsy_sam2/segmentation.py`.

So: unless `uw-handsy-main/phase_3` is on `PYTHONPATH` (or the Docker image is in use), `_SAM2_AVAILABLE` is `False`, `/api/v1/chord_width` returns **422 `SAM2_UNAVAILABLE`**, and `Wmax_mm` cannot be produced by the pilot at all. `handsy_sam2` also carries its own `model_loader.py` and `model_large/sam2.1_hiera_l.yaml` config, which the pilot does not have.

This is the single genuine, undocumented dependency of the active pilot on the old repository.

---

## 4. Narrow repo comparison

**Only in `uw-handsy-main`, and the pilot genuinely still needs it:**

- `phase_3/handsy_sam2/` — `predict_segment`, `create_mask_overlay`, `model_loader.py`, `configs/`, `model_large/sam2.1_hiera_l.yaml`. The only working segmentation provider for the chord path.

**Already successfully carried into `nail_id_capture-master`:**

- MRR width/length math — `phase_3/calculation/width_calculator.py` → `nail-measure-service/measure.py`, functionally identical (same Shapely MRR, same centroid-angle corner ordering, same long/short edge selection).
- Homography px→mm and the Jacobian local-scale check — now present on **both** sides (`measure.py::scale_mm_per_px_at_point` and `app/api/measure/chord/route.ts::scaleMmPerPxAt`) and cross-checked against each other.
- Depth correction `(D − h)/D`.
- Largest-contour selection logic from `phase_3/api/routers/segmentor.py`.
- The V01 fixture (`fixtures/V01_LEFT_Straight_left_Middle.csv`) as a regression anchor.

**Should definitely NOT be copied:**

| Item | Why not |
|---|---|
| `phase_3/api/` — routers, `sql/*.sql`, GCP-Postgres `measurements` table, `/api/v1/calculate_width_length`, `/calibrate`, `/upload`, `/segment` | A complete duplicate persistence stack. The pilot's Prisma/Neon + R2 + `GeometryPackage` model is authoritative. Copying it creates two sources of truth for `width_mm`. |
| `phase_3/calculation/curvature_calculator.py` | Computes **contour arc-length in mm**. The beta's `h_c` is a **dimensionless sagitta/chord ratio**, verified value-for-value against the frozen engine. Importing this would create a second, silently incompatible curvature construct — the highest-consequence copy mistake available. |
| `phase_3/calculation/stl_generator.py`, `phase_3/3d/`, `stl_poc/`, `phase_1/a1_3d/`, `phase_1/a2_colmap/` | 3D reconstruction / STL. Not in the beta loop; the frozen engine consumes seven scalars. |
| `phase_0/`, `phase_1/`, `Phase1_Final/`, `docs/` | Historical validation, notebooks, ground-truth CSVs, `.numbers`/`.xlsx` sheets. Reference material, not runtime. |
| `phase_3/nail_isolator.py`, `validate_nail_isolator.py` | Superseded by the founder-click + SAM2 seed workflow. |
| Cloud Run URL in `app/page.tsx:110` | Legacy demo surface pointing at the old deployment. Not part of the founder loop. |

Also in the pilot but **not** part of the beta loop: `try-these-sheets/*.md` (18 hand-written participant sheets — grep-verified, no code reads them), `app/capture/[token]` (legacy stub; the live link is `/capture-v2?token=`), and the root-level `*-export-*.json` dumps.

---

## 5. Recommended follow-up actions, by importance

**Do not implement — awaiting your go-ahead.**

1. **Pass `canonicalKeys` in `runEngineForCurrentSnapshot`** (or consciously decide not to, and document why). Today the app cannot reproduce the frozen engine's own answer for the six embedded participants. One-line change; highest correctness impact. *(`app/clients/[id]/geometry/actions.ts:639`)*

2. **Resolve the `handsy_sam2` dependency.** Either vendor it into `nail-measure-service/` with its config and a pinned checkpoint, or document the exact `PYTHONPATH`/Docker invocation in the run-book and accept it as a stated constraint. Right now the chord path silently 422s on any machine that does not happen to have the old repo laid out correctly.

3. **Write the constraint into the run-book, not into memory.** Chord and engine are local-only; W(z) must be explicitly saved; `L_mm`/`W25–W100` require explicit Apply or typing. These are all recoverable errors *if* they are on a checklist and silent failures if they are not.

4. **Record measurement-side provenance on the snapshot** — `h_mm`, `D_mm`, and `card_frame.correctionApplied` per finger, alongside the existing per-field provenance. The engine side has a sha256; the measurement side has nothing equivalent.

5. **Add a coherence check between `Wmax_mm` and the W(z) max station.** Convert the winning station's pixel width through the same `H` and flag when it disagrees with the chord MRR width by more than a chosen tolerance. This is the one place two independent tools are assumed to agree and nothing verifies it.

6. **Guard W(z) against navigation loss** — block-on-unload or autosave. Currently a warning string.

7. **Cosmetic cleanup, last:** the dead Cloud Run URL, the `/capture/[token]` stub, root-level export JSONs. Zero correctness value; do it when nothing else is pending.

---

## 6. Conclusion

**Yes — the founder-operated beta can run today**, under these documented constraints:

1. **Two steps require your machine.** Chord width (`localhost:8000`) and every engine run (`isEngineRunAvailable()` filesystem check). Capture, review, transverse, W(z), geometry approval, result links, and feedback all work hosted with your laptop closed.
2. **The measure service must be able to import `handsy_sam2`** from `uw-handsy-main/phase_3` — via `PYTHONPATH` or the Docker image. Otherwise chord returns 422 and `Wmax_mm` must be typed from the Human Geometry Card instead.
3. **The frozen engine file must be at its Desktop path** (or `ENGINE_SCRIPT_PATH` set). Its sha256 is recorded on every locked prediction; check it matches the expected `e904de28…`.
4. **W(z) must be explicitly saved** before leaving `/measure/wz`, or both derivations have nothing to read.
5. **`L_mm` and `W25–W100` never appear by themselves.** Either press the two Apply buttons after reviewing the derivation, or type all fifty numbers from the card. Only `Wmax_mm` and `h_c` prefill.
6. **Do not re-run any of the six embedded participants through the app** and treat the output as engine-faithful until item 5.1 is closed. New participants are unaffected.
7. **Nothing longitudinal reaches the engine.** `/measure/longitudinal` is optional for the beta.

Within those constraints the chain is sound: an approved snapshot is immutable, the engine reads exactly that row, the locked prediction pins the snapshot id and the engine file hash, and no code path anywhere updates or deletes a locked result. The units are right at every hop — `Wmax_mm` and `L_mm` in millimetres, `W25–W100` as retention percentages, `h_c` as a dimensionless ratio — and the two constructs that must never be confused (`Wmax_px`, chord `length_mm`) are both explicitly fenced off and grep-verified unreachable.

---

*Read-only audit. No files were modified, no branches merged, no measurements re-run, and the recommendation engine was not touched.*

---

# 7. Addendum — fixes applied

Follow-up items **5.1** (`canonicalKeys`) and **5.2** (`handsy_sam2`) were implemented. Items 5.3–5.7 were deliberately left open.

Constraints honoured: the frozen engine file, its decision logic and its hash were not touched; `uw-handsy-main` was not merged or broadly copied; W(z) derivation and engine math are unchanged.

## 7.1 What changed

### Fix 1 — `canonicalKeys` / `LMM_FLAG` propagation

`runEngineForCurrentSnapshot` now passes `canonicalKeys` as the fifth argument to `runFrozenEngine`, which `run_engine.py` has always accepted and nothing ever supplied.

The client → embedded-participant link is declared **explicitly by client id** in `lib/engine-embedded-participants.ts`, never inferred from `Client.name`. Name matching would reintroduce exactly the silent-wrong-value failure this closes: "Alexa", "Alexa T" and a genuinely different Alexa are indistinguishable to a string match, and a wrong mapping applies one person's data-quality flag to another's fingers.

The shipped map is **empty**. Until you declare an entry, behaviour is byte-identical to before. `run_engine.py` additionally ignores any id absent from the frozen file's own `LMM_FLAG`, so an over-complete map cannot invent a flag the frozen engine would not itself apply.

**To activate for an embedded participant** — add one line to `EMBEDDED_PARTICIPANT_BY_CLIENT_ID`:

```ts
"cmr8a7jt90001ka8zh3f43lbg": "ALEXA",  // confirmed via <how>
```

Confirm the name against `engine.PARTS` in the frozen file. Do not infer it from a name that merely looks familiar.

### Fix 2 — segmentation is now in-repo

New package `nail-measure-service/nail_sam2/` replaces the `uw-handsy-main/phase_3/handsy_sam2` import.

- `segmentation.py` — `predict_segment` and `create_mask_overlay` copied **verbatim**. Diff-verified byte-identical to the legacy functions, and pinned by checksum so a future edit fails a test instead of silently shifting every `Wmax_mm`.
- `model_loader.py` — **rewritten**, ~290 lines to ~150. The legacy loader's entire bulk was Hydra config-path negotiation (`/app/sam2_repo` probing, runtime YAML copying, four `os.chdir()` candidates). The installed `sam2` package registers its own config module, so that all collapses to one `build_sam2()` call. The config it resolves is byte-identical (md5 `57b686abc1576eed02ba8380494525b9`) to the one the legacy loader hunted for — asserted by test.

Named `nail_sam2`, not `handsy_sam2`, so the import cannot silently resolve to the legacy copy depending on `sys.path` ordering. That is what makes the independence testable rather than merely intended.

**Two behaviour changes, both deliberate:**

1. **Lazy auto-init.** Legacy `get_predictor()` raised unless something had called `init_sam2_model()` first — and **nothing in nail-measure-service ever did.** No startup hook, no lifespan handler, no call anywhere in `main.py`. So chord could not have segmented even with the legacy repo on `PYTHONPATH`; it would have surfaced as `SAM2_ERROR`. This was a second, latent half of the same defect, found while fixing the first.
2. **Deferred torch/sam2 imports**, so the package is importable and its provenance verifiable without a 2 GB install.

`GET /health` now reports segmentation readiness — importable, torch present, checkpoint present — so a missing checkpoint is visible before a session rather than on the tenth finger.

## 7.2 Files changed

**New (8):**

| File | Purpose |
|---|---|
| `lib/engine-embedded-participants.ts` | Client → engine participant map, id construction |
| `scripts/canonical-keys.test.ts` | Fix 1 tests (31 checks) |
| `nail-measure-service/nail_sam2/__init__.py` | Package exports |
| `nail-measure-service/nail_sam2/segmentation.py` | Verbatim segmentation math |
| `nail-measure-service/nail_sam2/model_loader.py` | Checkpoint resolution, lazy load, health status |
| `nail-measure-service/nail_sam2/PROVENANCE.md` | What was copied vs rewritten, and why |
| `nail-measure-service/tests/test_vendored_sam2.py` | Fix 2 tests (31 checks) |
| `nail-measure-service/requirements-segmentation.txt` | Pinned torch + SAM2 commit |

**Modified (5):**

| File | Change |
|---|---|
| `app/clients/[id]/geometry/actions.ts` | +3 lines of code: import, `canonicalKeysFor(client.id)`, pass as 5th arg |
| `nail-measure-service/segment.py` | Imports `nail_sam2`; legacy fallbacks removed; specific failure messages; `segmentation_status()` |
| `nail-measure-service/main.py` | `/health` reports segmentation readiness |
| `nail-measure-service/README.md` | Segmentation setup, health check, verification steps |
| `.gitignore` | `__pycache__`; note that `nail_sam2/` IS tracked |

Nothing else in the pilot was touched. No Prisma schema change, no migration, no engine math, no W(z) derivation.

## 7.3 Test results

| Suite | Result |
|---|---|
| `scripts/canonical-keys.test.ts` *(new)* | **31/31 pass** |
| `nail-measure-service/tests/test_vendored_sam2.py` *(new)* | **31/31 pass** (1 skip: config md5 needs `sam2` installed) |
| `scripts/wz-derive.test.ts` | 46/46 pass |
| `scripts/founder-flow.test.ts` | 30/30 pass |
| `scripts/feedback-submit-state.test.ts` | 70/70 pass |
| `scripts/feedback-bundle.test.ts` | 48/48 pass |
| `scripts/feedback-review.test.ts` | 42/42 pass |
| `scripts/card-frame.test.ts` | 27/27 pass |
| `scripts/public-form-contrast.test.ts` | 25/25 pass |
| `scripts/transverse-orientation.test.ts` | 23/23 pass |
| `scripts/feedback-status-logic.test.ts` | 22/22 pass |
| `scripts/no-nested-forms.test.ts` | 17/17 pass |
| `npx tsc --noEmit` | clean |
| `python3 -m py_compile` (all service modules) | clean |

**Total: 412 checks, 0 failures.**

Notable checks in the new suites:

- `LEFT_MIDDLE → ALEXA_L_MID`, not `L_MIDDLE` — the one non-literal mapping, and the one that would look plausible while never matching.
- TS constants parsed from and compared against `run_engine.py`'s own dicts, so drift fails here rather than quietly disabling the flag.
- `canonicalKeys` asserted to be the **5th positional argument** of the `runFrozenEngine(...)` call specifically — the original bug was a parameter that existed but was never passed.
- The mapping module is asserted to never read a `.name` and never touch Prisma.
- The Python suite **scrubs `uw-handsy` from `sys.path`**, asserts `handsy_sam2` is not importable, then proves segmentation still works — so a pass cannot be an artefact of a machine that has the legacy repo configured.
- The real `create_mask_overlay` runs on a synthetic 40×60 mask and returns a contour with a 40×60 bounding box.

### The one skip

`config md5 comparison` skips where `sam2` is not installed (this sandbox). It will execute on your machine. **Run the Python suite in the service venv once** to close that gap:

```bash
cd nail-measure-service && source .venv310/bin/activate && python3 tests/test_vendored_sam2.py
```

### What the tests do not prove

No test loads real weights or segments a real photograph — that needs the 898 MB checkpoint and a torch install. The provenance chain (identical code + identical config + identical checkpoint) is verified; the end-to-end measurement is not. **Confirm with one real chord measurement against a known finger before a participant session.**

## 7.4 Revised founder-beta dependencies

1. **Two steps still require your machine.** Chord width (`localhost:8000`) and every engine run (`isEngineRunAvailable()` filesystem check). Capture, review, transverse, W(z), geometry approval, result links and feedback all work hosted with your laptop closed. *(unchanged)*
2. ~~The measure service must import `handsy_sam2` from `uw-handsy-main`~~ — **removed.** The service is self-contained. It needs `requirements.txt` + `requirements-segmentation.txt` in its venv and the checkpoint at `models/sam2.1_hiera_large.pt` (or `SAM2_CHECKPOINT_PATH`). Verify with `curl -s localhost:8000/health`.
3. **The frozen engine file must be at its Desktop path** (or `ENGINE_SCRIPT_PATH` set). Its sha256 is recorded on every locked prediction; confirm it matches `e904de28…`. *(unchanged)*
4. **W(z) must be explicitly saved** before leaving `/measure/wz`. *(unchanged — recommendation 5.6 still open)*
5. **`L_mm` and `W25–W100` never appear by themselves.** Press the two Apply buttons after reviewing, or type all fifty numbers from the card. *(unchanged)*
6. ~~Do not re-run the six embedded participants and treat output as engine-faithful~~ — **superseded.** Add the client id to `EMBEDDED_PARTICIPANT_BY_CLIENT_ID` first; `LMM_FLAG` then propagates. Without an entry the previous caveat still applies, so **declare the mapping before running any of the six.**
7. **Nothing longitudinal reaches the engine.** `/measure/longitudinal` remains optional. *(unchanged)*

**New:** `uw-handsy-main` is no longer required at runtime by any part of the founder loop. It remains useful only as a historical reference. The active pilot's sole external runtime dependency is now the frozen engine file — which is external **by design**, gated by a filesystem check, and hash-recorded on every result.

## 7.5 Still open (not implemented)

Audit recommendations 5.3–5.7, unchanged: run-book, measurement-side provenance on the snapshot, the `Wmax_mm` ↔ W(z)-max-station coherence check, W(z) navigation guard, and cosmetic cleanup. The coherence check (5.5) remains the most valuable outstanding item — it is the one place two independent tools are assumed to agree and nothing verifies it.

