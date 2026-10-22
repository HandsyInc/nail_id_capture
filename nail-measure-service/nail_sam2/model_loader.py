"""
SAM2 model loading for nail-measure-service.

── What this replaces, and why it is a rewrite rather than a copy ────────────

The legacy `uw-handsy-main/phase_3/handsy_sam2/model_loader.py` is ~290 lines
of Hydra config-path negotiation: it probes for `/app/sam2_repo`, copies YAML
trees around at runtime, `os.chdir()`s into four different candidate
directories, and raises if none match. All of that exists to locate a config
file — none of it affects the model, the weights, or a single pixel of output.

The installed `sam2` package already solves this. Its `__init__.py` calls
`initialize_config_module("sam2")`, so `build_sam2()` resolves
`configs/sam2.1/sam2.1_hiera_l.yaml` from the package itself with no Hydra
setup at all.

That config is byte-identical to the one the legacy loader went to such
lengths to find:

    md5 57b686abc1576eed02ba8380494525b9
      phase_3/handsy_sam2/configs/sam2.1/sam2.1_hiera_l.yaml
      phase_3/handsy_sam2/model_large/sam2.1_hiera_l.yaml
      site-packages/sam2/configs/sam2.1/sam2.1_hiera_l.yaml

Same architecture config + same checkpoint = same model. The rewrite drops the
path-hunting, not the behaviour. `tests/test_vendored_sam2.py` asserts that md5
still matches, so a future `sam2` upgrade that changes the config fails a test
instead of silently altering measurements.

── Two deliberate behaviour changes ─────────────────────────────────────────

1. **Lazy auto-initialisation.** The legacy `get_predictor()` raised
   `RuntimeError("SAM2 model not initialized")` unless something had already
   called `init_sam2_model()`. Nothing in nail-measure-service ever did — no
   startup hook, no lifespan handler. So the chord endpoint could not have
   segmented even with the legacy package importable; it would have surfaced
   as `SAM2_ERROR` from segment.py's except branch. `get_predictor()` now
   initialises on first use.

2. **Deferred heavy imports.** `torch` and `sam2` are imported inside the
   functions rather than at module scope, so this package can be imported —
   and its provenance verified by tests — on a machine without a 2 GB torch
   install. Nothing about the model changes; the imports simply happen at
   first predict instead of at process start.
"""
from __future__ import annotations

import os
import threading
from typing import Any, Optional

# ── Checkpoint resolution ────────────────────────────────────────────────────
#
# The 898 MB checkpoint is gitignored (see .gitignore: nail-measure-service/
# models/), so it is machine-local by design. Default to the in-repo location
# the founder already uses; allow an override for anyone who keeps weights
# elsewhere.

DEFAULT_CHECKPOINT_FILENAME = "sam2.1_hiera_large.pt"

#: Architecture config, resolved from the installed sam2 package's own Hydra
#: config module. Must stay paired with the hiera-large checkpoint above.
MODEL_CFG = "configs/sam2.1/sam2.1_hiera_l.yaml"

_SERVICE_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_CHECKPOINT_PATH = os.path.join(
    _SERVICE_ROOT, "models", DEFAULT_CHECKPOINT_FILENAME
)

_predictor: Optional[Any] = None
_lock = threading.Lock()


def checkpoint_path() -> str:
    """Where the SAM2 weights are expected. Override with SAM2_CHECKPOINT_PATH."""
    return os.environ.get("SAM2_CHECKPOINT_PATH") or DEFAULT_CHECKPOINT_PATH


def get_device():
    """Select the device for computation (CUDA, MPS, or CPU)."""
    import torch

    if torch.cuda.is_available():
        return torch.device("cuda")
    if torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def init_sam2_model(
    checkpoint: Optional[str] = None,
    model_cfg: str = MODEL_CFG,
):
    """
    Build the SAM2 model and predictor. Idempotent — repeat calls reuse the
    already-loaded predictor rather than reloading ~900 MB of weights.
    """
    global _predictor

    if _predictor is not None:
        return _predictor

    with _lock:
        # Re-check inside the lock: two concurrent requests must not both load.
        if _predictor is not None:
            return _predictor

        ckpt = checkpoint or checkpoint_path()
        if not os.path.exists(ckpt):
            raise FileNotFoundError(
                f"SAM2 checkpoint not found at {ckpt}. Download "
                f"{DEFAULT_CHECKPOINT_FILENAME} into {os.path.dirname(ckpt)}/ "
                f"or set SAM2_CHECKPOINT_PATH to point at it. "
                f"See nail-measure-service/README.md."
            )

        # Apple MPS fallback for ops without a Metal kernel.
        os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

        from sam2.build_sam import build_sam2  # type: ignore
        from sam2.sam2_image_predictor import SAM2ImagePredictor  # type: ignore

        device = get_device()
        print(f"SAM2: device={device}")
        print(f"SAM2: checkpoint={ckpt}")
        print(f"SAM2: config={model_cfg}")

        # No Hydra initialize() / chdir() needed: the installed sam2 package
        # registers its own config module on import, so this path resolves
        # against the package itself.
        sam2_model = build_sam2(model_cfg, ckpt, device=device)

        _predictor = SAM2ImagePredictor(sam2_model)
        print("SAM2: model loaded")
        return _predictor


def get_predictor():
    """
    The process-wide SAM2 predictor, loading it on first use.

    Unlike the legacy loader this does not require a separate init call — see
    the module docstring, behaviour change 1.
    """
    if _predictor is None:
        return init_sam2_model()
    return _predictor


def close_sam2_model() -> None:
    """Drop the loaded predictor (frees GPU/MPS memory)."""
    global _predictor
    with _lock:
        _predictor = None


def runtime_status() -> dict:
    """
    Whether a real segmentation could run right now, without loading anything.

    Reported by GET /health so a founder can tell a missing checkpoint from a
    missing torch install from a genuine segmentation failure, rather than
    reading all three as one opaque 422.
    """
    ckpt = checkpoint_path()

    try:
        import torch  # noqa: F401

        torch_ok, torch_err = True, None
    except Exception as exc:  # pragma: no cover - environment dependent
        torch_ok, torch_err = False, f"{type(exc).__name__}: {exc}"

    try:
        import sam2  # noqa: F401

        sam2_ok, sam2_err = True, None
    except Exception as exc:  # pragma: no cover - environment dependent
        sam2_ok, sam2_err = False, f"{type(exc).__name__}: {exc}"

    ckpt_ok = os.path.exists(ckpt)

    return {
        "ready": bool(torch_ok and sam2_ok and ckpt_ok),
        "loaded": _predictor is not None,
        "torch": {"ok": torch_ok, "error": torch_err},
        "sam2_package": {"ok": sam2_ok, "error": sam2_err},
        "checkpoint": {"ok": ckpt_ok, "path": ckpt},
        "model_cfg": MODEL_CFG,
        "source": "in-repo (nail-measure-service/nail_sam2)",
    }
