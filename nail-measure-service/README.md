# nail-measure-service

Phase 1 local proof for **Layer 2A.1 Absolute Width**.

Implements the validated V1 width pipeline as a self-contained FastAPI microservice:

```
image  →  [SAM2 segmentation]  →  contour_px
       →  homography (H)        →  contour_mm
       →  Shapely MRR           →  (width_raw, length_raw, angle)
       →  depth correction      →  width_mm_final
```

---

## Setup (local machine)

```bash
cd nail-measure-service
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

---

## Run the service

```bash
uvicorn main:app --reload --port 8001
```

Health check:
```bash
curl http://localhost:8001/health
```

Swagger UI: http://localhost:8001/docs

---

## Phase 1 test (no SAM2 required)

The test uses the V01 Left Middle contour from uw-handsy as a math fixture.
Expected result: **12.16mm ± 0.10mm** (matches V1 benchmark, h=25, D=269).

```bash
python3 test_phase1.py
```

Expected output:
```
[PASS ✓]  Shapely MRR + depth on V1 mm coords     got=12.16mm
[PASS ✓]  px→H→mm→MRR→depth (V01)                 got=12.16mm
[PASS ✓]  HTTP /measure round-trip                  got=12.16mm
Phase 1 proof: ALL PASS — service math layer matches V1 ✓
```

---

## Phase 1 API call (with contour override)

```bash
curl -X POST http://localhost:8001/measure \
  -F "image=@/path/to/IMG_4591 mid left.jpg" \
  -F 'H_matrix=[[0.07335,0.000301,-154.615],[-0.001628,0.07038,-167.403],[-2.328e-6,2.216e-6,1.0]]' \
  -F "h_mm=25" \
  -F "D_mm=269" \
  -F 'contour_px=[[x0,y0],[x1,y1],...]'
```

---

## Segmentation — in-repo, no external repository required

Segmentation lives in **`nail_sam2/`**, inside this service. It previously
imported `handsy_sam2` from `uw-handsy-main/phase_3`, which meant chord
measurement only worked when that separate repository happened to be on
`PYTHONPATH` — and returned `422 SAM2_UNAVAILABLE` when it was not. That
dependency is gone. See `nail_sam2/PROVENANCE.md` for exactly what was copied
and what was rewritten.

### What you need

```bash
pip install -r requirements.txt                 # service + math layer
pip install -r requirements-segmentation.txt    # torch + upstream sam2 (~2 GB)
```

Plus the checkpoint at `models/sam2.1_hiera_large.pt` (898 MB, gitignored —
machine-local by design). Override the location with `SAM2_CHECKPOINT_PATH` if
you keep weights elsewhere.

`requirements-segmentation.txt` pins the exact SAM2 commit the verified venv
runs, because that commit determines the architecture config the loader
resolves — see the comments in that file.

Nothing else. No `uw-handsy-main`, no `PYTHONPATH` entry, no Docker image.

### Check before a measurement session

```bash
curl -s http://localhost:8000/health | python3 -m json.tool
```

```json
{
  "status": "ok",
  "segmentation": {
    "ready": true,
    "loaded": false,
    "torch":         { "ok": true, "error": null },
    "sam2_package":  { "ok": true, "error": null },
    "checkpoint":    { "ok": true, "path": ".../models/sam2.1_hiera_large.pt" },
    "source": "in-repo (nail-measure-service/nail_sam2)"
  }
}
```

`ready: false` tells you which of the three is missing **before** you start
clicking nails, rather than after the tenth finger. The model loads lazily on
the first `/api/v1/chord_width` call, so `loaded: false` at startup is normal.

### Verify the vendoring

```bash
python3 tests/test_vendored_sam2.py
```

Scrubs any `uw-handsy` entry from `sys.path`, asserts the legacy package is not
importable, confirms `nail_sam2` resolves inside this repository, checks both
segmentation functions against pinned checksums, and runs the real contour
extraction on a synthetic mask. Needs only numpy/PIL/cv2 — no torch, no
weights, so it runs anywhere.

---

## Architecture position

```
Next.js (V2 app)
  └─ POST /measure ──────────────▶  nail-measure-service  (this service)
        image bytes                       SAM2 segmentation
        H_matrix (from card detection)    Shapely MRR
        h_mm, D_mm                        depth correction
                                          ◀── width_mm (JSON)
```

The service does **not** connect to Neon or Prisma.
Persistence of `width_mm` is handled by the Next.js app (Phase 2).

---

## Files

| File | Purpose |
|------|---------|
| `main.py` | FastAPI app, `POST /measure` and `POST /api/v1/chord_width` |
| `measure.py` | Core math: px→mm, Shapely MRR, depth correction |
| `segment.py` | Segmentation interface — delegates to `nail_sam2` |
| `nail_sam2/segmentation.py` | `predict_segment` + `create_mask_overlay`, verbatim from the legacy implementation |
| `nail_sam2/model_loader.py` | Checkpoint resolution and lazy SAM2 load |
| `nail_sam2/PROVENANCE.md` | What was copied, what was rewritten, and why |
| `requirements.txt` | Python dependencies |
| `test_phase1.py` | Phase 1 end-to-end math test suite |
| `tests/test_vendored_sam2.py` | Proves segmentation works without `uw-handsy-main` |
| `fixtures/V01_LEFT_Straight_left_Middle.csv` | V1 contour used as test fixture |
