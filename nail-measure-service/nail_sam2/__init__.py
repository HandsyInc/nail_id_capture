"""
nail_sam2 — in-repo SAM2 segmentation for nail-measure-service.

Replaces the runtime dependency on `uw-handsy-main/phase_3/handsy_sam2`, which
was reachable only if that separate repository happened to be laid out
correctly on PYTHONPATH. See PROVENANCE.md for exactly what was copied.

Named `nail_sam2` rather than `handsy_sam2` deliberately: the old name exists
in the legacy repo, so an import of it could silently resolve there depending
on sys.path ordering. This name exists in exactly one place, which makes the
independence testable rather than merely intended.
"""
from .model_loader import (
    MODEL_CFG,
    checkpoint_path,
    close_sam2_model,
    get_device,
    get_predictor,
    init_sam2_model,
    runtime_status,
)
from .segmentation import create_mask_overlay, predict_segment

__all__ = [
    "MODEL_CFG",
    "checkpoint_path",
    "close_sam2_model",
    "create_mask_overlay",
    "get_device",
    "get_predictor",
    "init_sam2_model",
    "predict_segment",
    "runtime_status",
]
