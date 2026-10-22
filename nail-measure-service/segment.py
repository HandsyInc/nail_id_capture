"""
Segmentation interface for nail-measure-service.

Segmentation is provided by the in-repo `nail_sam2` package. There is no
fallback to `uw-handsy-main/phase_3/handsy_sam2` — that dependency was
undocumented, was reachable only when a separate repository happened to be on
PYTHONPATH, and degraded to a silent 422 SAM2_UNAVAILABLE when it was not.

The old second fallback, `from sam2 import predict_segment, create_mask_overlay`,
never worked at all: the installed `sam2` distribution is Meta's upstream
package, which exports neither name. It could only ever raise ImportError and
drop through to SAM2_UNAVAILABLE.

If the import below fails it is a real installation problem in THIS repo, and
is reported as such with the underlying error preserved.
"""
from __future__ import annotations

from typing import List, Optional, Tuple
import numpy as np

try:
    from nail_sam2 import predict_segment, create_mask_overlay, runtime_status
    _SAM2_IMPORT_ERROR: Optional[str] = None
except Exception as exc:  # pragma: no cover - import-time environment failure
    predict_segment = None  # type: ignore[assignment]
    create_mask_overlay = None  # type: ignore[assignment]
    runtime_status = None  # type: ignore[assignment]
    _SAM2_IMPORT_ERROR = f"{type(exc).__name__}: {exc}"


def segmentation_status() -> dict:
    """
    Health-check detail: importable? torch present? weights present?

    Surfaced by GET /health so a founder can distinguish a missing checkpoint
    from a missing torch install from a genuine segmentation failure, instead
    of reading all three as one opaque 422.
    """
    if _SAM2_IMPORT_ERROR is not None or runtime_status is None:
        return {
            "ready": False,
            "importable": False,
            "error": _SAM2_IMPORT_ERROR,
            "source": "in-repo (nail-measure-service/nail_sam2)",
        }
    status = runtime_status()
    status["importable"] = True
    return status


def segment_nail(
    image_bytes: bytes,
    positive_points: List[Tuple[float, float]],
    negative_points: Optional[List[Tuple[float, float]]] = None,
) -> Tuple[bool, List[List[float]], str]:
    """
    Segment a nail from image bytes using SAM2.

    Args:
        image_bytes:      Raw JPEG/PNG image bytes
        positive_points:  [(x, y), ...] prompts over the nail plate
        negative_points:  [(x, y), ...] exclusion prompts (optional)

    Returns:
        (success, contour_px, message)
        contour_px: [[x, y], ...] pixel coordinates of the nail contour
                    Empty list if segmentation failed.
        message:    Human-readable status string.
    """
    if _SAM2_IMPORT_ERROR is not None:
        return (
            False,
            [],
            f"SAM2_IMPORT_FAILED: could not import the in-repo nail_sam2 package "
            f"({_SAM2_IMPORT_ERROR}). Install nail-measure-service/requirements.txt "
            f"into the service venv.",
        )

    import io
    from PIL import Image, ImageOps

    pil_image = Image.open(io.BytesIO(image_bytes))
    pil_image = ImageOps.exif_transpose(pil_image).convert("RGB")

    negative_points = negative_points or []
    all_points = positive_points + negative_points
    labels = np.array(
        [1] * len(positive_points) + [0] * len(negative_points), dtype=int
    )

    try:
        masks, _ = predict_segment(pil_image, np.array(all_points), labels)
        _, contours_raw = create_mask_overlay(pil_image, masks[0])
    except FileNotFoundError as exc:
        # A missing checkpoint is the most likely setup failure and is worth
        # distinguishing from a genuine segmentation error.
        return False, [], f"SAM2_CHECKPOINT_MISSING: {exc}"
    except Exception as exc:
        return False, [], f"SAM2_ERROR: {exc}"

    if not contours_raw:
        return False, [], "SAM2_NO_CONTOUR: segmentation returned no contour."

    # Use the largest contour (same logic as phase_3/segmentor.py)
    largest = max(contours_raw, key=lambda c: len(c))
    contour_px = [[float(pt[0][0]), float(pt[0][1])] for pt in largest]
    return True, contour_px, "ok"
