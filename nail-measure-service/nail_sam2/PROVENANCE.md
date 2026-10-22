# `nail_sam2` — provenance

This package exists to remove an undocumented runtime dependency of the active
pilot on the legacy repository `uw-handsy-main`.

## What the dependency was

`nail-measure-service/segment.py` used to do:

```python
try:    from handsy_sam2 import predict_segment, create_mask_overlay   # Docker image
except ImportError:
    try:  from sam2 import predict_segment, create_mask_overlay        # local dev
    except ImportError: _SAM2_AVAILABLE = False
```

Neither branch was satisfiable from this repository alone:

- `handsy_sam2` exists **only** in `uw-handsy-main/phase_3/handsy_sam2/`. It
  resolved solely when that separate repo happened to be on `PYTHONPATH`.
- `sam2` is Meta's upstream distribution (`sam_2-1.0`). Its `__init__.py`
  exports only Hydra config initialisation — it defines neither
  `predict_segment` nor `create_mask_overlay`, so this branch could only ever
  raise `ImportError`.

Result: on any machine without the legacy repo laid out correctly,
`_SAM2_AVAILABLE` was `False`, `POST /api/v1/chord_width` returned
**422 `SAM2_UNAVAILABLE`**, and `Wmax_mm` could not be produced at all.

## What was copied, and from where

| Destination | Source | Treatment |
|---|---|---|
| `segmentation.py` → `predict_segment` | `uw-handsy-main/phase_3/handsy_sam2/segmentation.py` | **Verbatim.** Only the import line differs (relative import now resolves to this package). |
| `segmentation.py` → `create_mask_overlay` | same | **Verbatim.** Morphology kernels, ordering, `approxPolyDP` epsilon, contour retrieval mode and overlay colour all unchanged. |
| `model_loader.py` | same directory | **Rewritten** — see below. |

Nothing else was taken. `nail_isolator.py`, `phase_3/api/*`, `phase_3/db/*`,
`calculation/curvature_calculator.py`, the STL and 3D reconstruction code, and
every `phase_0`/`phase_1` artefact were all deliberately left behind.

### Why `model_loader.py` is a rewrite

The legacy loader is ~290 lines whose entire job is locating one YAML file: it
probes for `/app/sam2_repo`, copies config trees at runtime, and `os.chdir()`s
through four candidate directories. None of that affects the model.

The installed `sam2` package already registers its own Hydra config module on
import, so `build_sam2("configs/sam2.1/sam2.1_hiera_l.yaml", ckpt)` resolves
directly. The config it resolves is byte-identical to the one the legacy loader
worked so hard to find:

```
md5 57b686abc1576eed02ba8380494525b9
  uw-handsy-main/phase_3/handsy_sam2/configs/sam2.1/sam2.1_hiera_l.yaml
  uw-handsy-main/phase_3/handsy_sam2/model_large/sam2.1_hiera_l.yaml
  site-packages/sam2/configs/sam2.1/sam2.1_hiera_l.yaml
```

Same architecture config + same `sam2.1_hiera_large.pt` checkpoint = same
model. `tests/test_vendored_sam2.py` asserts that md5, so a future `sam2`
upgrade that alters the config fails a test rather than silently changing
measurements.

The config is **not** vendored into this repo on purpose: a local copy could
drift out of step with the installed `sam2` code that consumes it, which is a
worse failure than the one being fixed.

### Two deliberate behaviour changes

1. **Lazy auto-initialisation.** Legacy `get_predictor()` raised
   `RuntimeError("SAM2 model not initialized")` unless something had already
   called `init_sam2_model()`. **Nothing in nail-measure-service ever did** —
   no startup hook, no lifespan handler, no call anywhere in `main.py`. So the
   chord endpoint could not have segmented even with the legacy package
   importable; it would have surfaced as `SAM2_ERROR`. `get_predictor()` now
   loads on first use, under a lock so concurrent requests cannot both load
   ~900 MB of weights.

2. **Deferred heavy imports.** `torch` and `sam2` are imported inside
   functions rather than at module scope, so this package is importable — and
   its provenance verifiable by tests — without a multi-gigabyte torch
   install. The model is unchanged; the imports simply happen at first predict
   instead of at process start.

## Why the package is named `nail_sam2`

`handsy_sam2` still exists in the legacy repo. Had the vendored copy kept that
name, `import handsy_sam2` could resolve to *either* copy depending on
`sys.path` ordering — and the whole point of this change is to make the
independence provable rather than merely intended. `nail_sam2` exists in
exactly one place, so `tests/test_vendored_sam2.py` can assert the resolved
module file lives inside this repository and have that assertion mean
something.

## Checkpoint

`nail-measure-service/models/sam2.1_hiera_large.pt` (898 MB) is gitignored and
machine-local by design. The loader defaults there and accepts
`SAM2_CHECKPOINT_PATH` as an override. A missing checkpoint fails loudly with
the exact path it looked for, and surfaces as `SAM2_CHECKPOINT_MISSING` rather
than a generic error.

## If you need to change `segmentation.py`

Don't, casually. Those two functions decide the nail contour that becomes
`Wmax_mm`. Changing thresholds, kernel sizes, morphology order or the
`approxPolyDP` epsilon is a **measurement change**, not a refactor — it breaks
comparability with every `Wmax_mm` already collected, including the values
behind the frozen engine's embedded participants. The test pins both function
bodies by checksum so an accidental edit fails rather than quietly shifting
results; update the pinned value only as a conscious, documented decision.
