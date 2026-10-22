"""
SAM2 segmentation functions for image prediction and mask overlay creation.

── Provenance ────────────────────────────────────────────────────────────────

Both functions below are a VERBATIM copy of
`uw-handsy-main/phase_3/handsy_sam2/segmentation.py`. This is measurement
code: it decides the nail contour that becomes Wmax_mm, so it must produce
byte-identical results to the pipeline every existing measurement was taken
with.

The ONLY change is the import line — `from .model_loader import get_predictor`
still resolves relatively, now to this package. No thresholds, kernel sizes,
morphology order, epsilon values, or contour-selection rules were touched.

If you need to change anything in this file, that is a measurement change, not
a refactor: it invalidates comparability with every Wmax_mm already collected.
`tests/test_vendored_sam2.py` pins the two function bodies by checksum so an
accidental edit fails a test rather than silently shifting results.
"""
import numpy as np
from PIL import Image
import cv2
from typing import Tuple, List

from .model_loader import get_predictor


def predict_segment(image: Image.Image, input_point, input_label):
    """
    Predict segmentation mask from input points

    Args:
        image: PIL Image to segment
        input_point: Point coordinates for segmentation (numpy array or list)
        input_label: Point labels (1 for positive, 0 for negative)

    Returns:
        masks: Array of segmentation masks
        scores: Array of confidence scores for each mask
    """
    predictor = get_predictor()
    predictor.set_image(image)
    masks, scores, logits = predictor.predict(
        point_coords=input_point,
        point_labels=input_label,
        multimask_output=False,
    )
    sorted_ind = np.argsort(scores)[::-1]
    masks = masks[sorted_ind]
    scores = scores[sorted_ind]
    logits = logits[sorted_ind]

    return masks, scores


def create_mask_overlay(image: Image.Image, mask: np.ndarray, contours: bool = True) -> Tuple[Image.Image, List]:
    """
    Create an overlay image with mask and extract contours

    Args:
        image: PIL Image to overlay mask on
        mask: Binary mask array (numpy ndarray)
        contours: Whether to extract and draw contours (default: True)

    Returns:
        overlay: PIL Image with mask overlay
        contours: List of contour arrays
    """
    # Convert PIL.Image to numpy ndarray
    image = np.array(image)
    # Ensure image is uint8
    if image.dtype != np.uint8:
        img_uint8 = (image * 255).astype(np.uint8)
    else:
        img_uint8 = image

    pil_img = Image.fromarray(img_uint8)

    # light blue overlay
    color = np.array([30/255, 144/255, 255/255, 0.6])
    h, w = mask.shape[-2:]
    mask = mask.astype(np.uint8)
    mask_image = mask.reshape(h, w, 1) * color.reshape(1, 1, -1)

    # Morphology (opening→closing): Remove wisps, then smooth boundary.
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)), iterations=1)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)), iterations=1)

    # Find contours
    contours_list, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)

    # Convert mask_image (H, W, 4) to uint8 RGBA
    mask_rgba = (mask_image * 255).astype(np.uint8)

    if contours_list:
        contours_list = [cv2.approxPolyDP(contour, epsilon=0.01, closed=True) for contour in contours_list]
        mask_image = cv2.drawContours(mask_image, contours_list, -1, (1, 1, 1, 0.5), thickness=2)

    pil_mask_rgba = Image.fromarray(mask_rgba, mode="RGBA")

    # Composite overlay using alpha channel of mask
    overlay = pil_img.convert("RGBA")
    overlay = Image.alpha_composite(overlay, pil_mask_rgba)

    # Re-extract and smooth contours for return
    contours_list, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    contours_list = [cv2.approxPolyDP(contour, epsilon=0.01, closed=True) for contour in contours_list]

    return overlay, contours_list
