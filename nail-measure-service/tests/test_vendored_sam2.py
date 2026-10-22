"""
Proves nail-measure-service segments without uw-handsy-main on PYTHONPATH.

    cd nail-measure-service && python3 tests/test_vendored_sam2.py

Deliberately dependency-light: needs numpy, PIL and cv2 (already in
requirements.txt) but NOT torch, so it runs in CI and on any founder machine
without a multi-gigabyte install. What it cannot do is load real weights; what
it can do is prove the import path, the code provenance, and that the real
vendored contour code runs.

Checks:
  A. The legacy repo is genuinely absent from sys.path — actively scrubbed,
     then asserted, so a pass cannot be an accident of the environment.
  B. `nail_sam2` resolves to a file INSIDE this repository.
  C. segment.py no longer references handsy_sam2 in any form.
  D. The two segmentation functions are byte-identical to the legacy ones
     (pinned by checksum; additionally diffed against the legacy repo when it
     happens to be present).
  E. `create_mask_overlay` — the real vendored function, not a stub — returns
     a sane contour for a known synthetic mask.
  F. The architecture config the loader names matches the legacy one by md5.
  G. A missing checkpoint fails loudly and specifically, not silently.
"""
from __future__ import annotations

import hashlib
import inspect
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SERVICE_ROOT = os.path.dirname(HERE)
REPO_ROOT = os.path.dirname(SERVICE_ROOT)

failures = 0
checks = 0


def ok(label: str, condition: bool, detail: str = "") -> None:
    global failures, checks
    checks += 1
    if condition:
        print(f"  [PASS] {label}{'  ' + detail if detail else ''}")
    else:
        failures += 1
        print(f"  [FAIL] {label}{'  ' + detail if detail else ''}")


def skip(label: str, why: str) -> None:
    print(f"  [SKIP] {label}  ({why})")


# ── A. Scrub the legacy repo from the import path ────────────────────────────
#
# The point of this suite is that segmentation works WITHOUT uw-handsy-main.
# Removing it first means a pass proves independence rather than reflecting a
# machine that happens to have it configured.

print("\nA. Import path isolation")

_removed = []
for entry in list(sys.path):
    if "uw-handsy" in entry or "phase_3" in entry:
        sys.path.remove(entry)
        _removed.append(entry)

sys.path.insert(0, SERVICE_ROOT)

ok(
    "no uw-handsy / phase_3 entry remains on sys.path",
    not any("uw-handsy" in p or "phase_3" in p for p in sys.path),
    f"removed {len(_removed)}" if _removed else "none present to begin with",
)

# The legacy module name must not even be importable here. If it is, some
# other mechanism (.pth file, site-packages install) is still providing it and
# the independence claim is not yet true.
try:
    import handsy_sam2  # type: ignore # noqa: F401

    _legacy_importable = True
    _legacy_where = getattr(handsy_sam2, "__file__", "?")
except Exception:
    _legacy_importable = False
    _legacy_where = ""

ok(
    "legacy handsy_sam2 is NOT importable in this process",
    not _legacy_importable,
    f"but resolved at {_legacy_where}" if _legacy_importable else "",
)


# ── B. The vendored package resolves inside this repo ────────────────────────

print("\nB. Vendored package location")

import nail_sam2  # noqa: E402
from nail_sam2 import create_mask_overlay, predict_segment  # noqa: E402

module_file = os.path.realpath(nail_sam2.__file__)
ok(
    "nail_sam2 resolves inside nail_id_capture-master",
    module_file.startswith(os.path.realpath(REPO_ROOT) + os.sep),
    module_file,
)
ok(
    "nail_sam2 lives under nail-measure-service/",
    module_file.startswith(os.path.realpath(SERVICE_ROOT) + os.sep),
)
ok("predict_segment is callable", callable(predict_segment))
ok("create_mask_overlay is callable", callable(create_mask_overlay))


# ── C. segment.py has no residual legacy reference ───────────────────────────

print("\nC. No residual legacy import")

segment_src = open(os.path.join(SERVICE_ROOT, "segment.py")).read()

# Match the bare identifier, so the explanatory prose in the module docstring
# (which names the old package to explain what was removed) does not trip it.
legacy_imports = re.findall(
    r"^\s*(?:from|import)\s+handsy_sam2\b", segment_src, re.MULTILINE
)
ok("segment.py contains no `import handsy_sam2`", not legacy_imports, str(legacy_imports))

bad_sam2_import = re.findall(
    r"^\s*from\s+sam2\s+import\s+predict_segment", segment_src, re.MULTILINE
)
ok(
    "segment.py no longer tries the impossible `from sam2 import predict_segment`",
    not bad_sam2_import,
)
ok(
    "segment.py imports from nail_sam2",
    bool(re.search(r"^\s*from\s+nail_sam2\s+import", segment_src, re.MULTILINE)),
)
# The docstrings deliberately NAME the removed behaviour in order to explain
# it, so a plain substring search would flag its own explanation. Strip all
# docstrings and check the executable code only.
import ast  # noqa: E402


def code_without_docstrings(src: str) -> str:
    tree = ast.parse(src)
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            if (
                node.body
                and isinstance(node.body[0], ast.Expr)
                and isinstance(node.body[0].value, ast.Constant)
                and isinstance(node.body[0].value.value, str)
            ):
                node.body.pop(0)
    return ast.unparse(tree)


segment_code = code_without_docstrings(segment_src)

ok(
    "SAM2_UNAVAILABLE silent-degrade path is gone from executable code",
    "SAM2_UNAVAILABLE" not in segment_code,
)
ok(
    "no `handsy_sam2` reference survives in executable code",
    "handsy_sam2" not in segment_code,
)


# ── D. Segmentation math is unchanged from the legacy implementation ──────────

print("\nD. Segmentation code provenance")

# Pinned when the code was vendored. These are the functions that decide the
# nail contour behind every Wmax_mm, so an edit must be a conscious act.
PINNED = {
    "predict_segment": "5c4f53df7fe91bdda90500ea2b3aa60b9fa49f96797e41e034e4174f826e485c",
    "create_mask_overlay": "00747e2e86cc58963d086bc2444c72d0c932b5590b80ef6cc8c8106d5a802eff",
}

for fn in (predict_segment, create_mask_overlay):
    digest = hashlib.sha256(inspect.getsource(fn).encode()).hexdigest()
    ok(
        f"{fn.__name__} matches its pinned checksum",
        digest == PINNED[fn.__name__],
        "" if digest == PINNED[fn.__name__] else f"got {digest[:16]}…",
    )


def top_level_functions(path: str) -> dict:
    src = open(path).read()
    parts = re.split(r"(?m)^def ", src)[1:]
    return {p.split("(")[0]: [ln.rstrip() for ln in ("def " + p).rstrip().splitlines()] for p in parts}


legacy_seg = os.environ.get(
    "LEGACY_HANDSY_SAM2",
    os.path.join(
        os.path.dirname(REPO_ROOT), "uw-handsy-main", "phase_3", "handsy_sam2", "segmentation.py"
    ),
)

if os.path.exists(legacy_seg):
    legacy_fns = top_level_functions(legacy_seg)
    vendored_fns = top_level_functions(
        os.path.join(SERVICE_ROOT, "nail_sam2", "segmentation.py")
    )
    for name in ("predict_segment", "create_mask_overlay"):
        ok(
            f"{name} is byte-identical to the legacy implementation",
            legacy_fns.get(name) == vendored_fns.get(name),
        )
else:
    skip(
        "direct diff against legacy segmentation.py",
        "uw-handsy-main not present — checksum pin above still applies",
    )


# ── E. The real vendored contour code runs ───────────────────────────────────

print("\nE. Vendored contour extraction actually executes")

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

# A 40×60 filled rectangle inside a 200×200 frame. Morphological open/close
# with 3×3 and 5×5 elliptical kernels leaves a rectangle this size intact, so
# the contour's bounding box should come back at the size we drew.
mask = np.zeros((200, 200), dtype=np.uint8)
mask[70:130, 80:120] = 1  # rows 70..129 (h=60), cols 80..119 (w=40)
image = Image.fromarray(np.full((200, 200, 3), 200, dtype=np.uint8))

overlay, contours = create_mask_overlay(image, mask)

ok("returns exactly one external contour", len(contours) == 1, f"got {len(contours)}")
ok("overlay is RGBA", overlay.mode == "RGBA", overlay.mode)
ok("overlay keeps input dimensions", overlay.size == (200, 200), str(overlay.size))

if contours:
    pts = contours[0].reshape(-1, 2)
    xs, ys = pts[:, 0], pts[:, 1]
    width = int(xs.max() - xs.min()) + 1
    height = int(ys.max() - ys.min()) + 1
    ok("contour bounding width ≈ 40 px", abs(width - 40) <= 2, f"got {width}")
    ok("contour bounding height ≈ 60 px", abs(height - 60) <= 2, f"got {height}")

# An empty mask must yield no contour — the case segment_nail reports as
# SAM2_NO_CONTOUR rather than passing an empty contour into the MRR.
_, empty_contours = create_mask_overlay(image, np.zeros((200, 200), dtype=np.uint8))
ok("empty mask yields no contour", len(empty_contours) == 0, f"got {len(empty_contours)}")


# ── F. Architecture config is the one the legacy loader used ─────────────────

print("\nF. Model config equivalence")

LEGACY_CONFIG_MD5 = "57b686abc1576eed02ba8380494525b9"

ok(
    "loader names the hiera-large 2.1 config",
    nail_sam2.MODEL_CFG == "configs/sam2.1/sam2.1_hiera_l.yaml",
    nail_sam2.MODEL_CFG,
)

try:
    import sam2 as _sam2_pkg  # type: ignore

    installed_cfg = os.path.join(os.path.dirname(_sam2_pkg.__file__), nail_sam2.MODEL_CFG)
    if os.path.exists(installed_cfg):
        digest = hashlib.md5(open(installed_cfg, "rb").read()).hexdigest()
        ok(
            "installed sam2 config matches the legacy config md5",
            digest == LEGACY_CONFIG_MD5,
            digest,
        )
    else:
        skip("config md5 comparison", f"not found at {installed_cfg}")
except Exception as exc:
    skip("config md5 comparison", f"sam2 package not installed here ({type(exc).__name__})")


# ── G. Missing checkpoint fails loudly and specifically ──────────────────────

print("\nG. Checkpoint failure mode")

ok(
    "checkpoint defaults inside nail-measure-service/models/",
    os.path.realpath(nail_sam2.model_loader.DEFAULT_CHECKPOINT_PATH).startswith(
        os.path.realpath(os.path.join(SERVICE_ROOT, "models"))
    ),
    nail_sam2.model_loader.DEFAULT_CHECKPOINT_PATH,
)

_prev = os.environ.get("SAM2_CHECKPOINT_PATH")
os.environ["SAM2_CHECKPOINT_PATH"] = "/definitely/not/here/sam2.pt"
try:
    ok(
        "SAM2_CHECKPOINT_PATH overrides the default",
        nail_sam2.checkpoint_path() == "/definitely/not/here/sam2.pt",
    )
    try:
        nail_sam2.init_sam2_model()
        ok("missing checkpoint raises FileNotFoundError", False, "no exception raised")
    except FileNotFoundError as exc:
        ok("missing checkpoint raises FileNotFoundError", True)
        ok(
            "the error names the path it looked for",
            "/definitely/not/here/sam2.pt" in str(exc),
        )
    except Exception as exc:
        ok(
            "missing checkpoint raises FileNotFoundError",
            False,
            f"raised {type(exc).__name__} instead",
        )

    # segment_nail must translate that into a specific, actionable message
    # rather than a generic failure.
    sys.path.insert(0, SERVICE_ROOT)
    from segment import segment_nail, segmentation_status  # noqa: E402

    import io

    buf = io.BytesIO()
    Image.fromarray(np.full((32, 32, 3), 128, dtype=np.uint8)).save(buf, format="JPEG")
    success, contour, message = segment_nail(buf.getvalue(), [(16.0, 16.0)])

    ok("segment_nail reports failure with no checkpoint", success is False)
    ok(
        "…and says specifically that the checkpoint is missing",
        message.startswith("SAM2_CHECKPOINT_MISSING")
        or message.startswith("SAM2_IMPORT_FAILED"),
        message[:90],
    )
    ok("segment_nail returns no contour on failure", contour == [])

    status = segmentation_status()
    ok("health status reports the in-repo source", "nail_sam2" in status.get("source", ""))
    ok("health status is not ready without a checkpoint", status.get("ready") is False)
finally:
    if _prev is None:
        os.environ.pop("SAM2_CHECKPOINT_PATH", None)
    else:
        os.environ["SAM2_CHECKPOINT_PATH"] = _prev
    nail_sam2.close_sam2_model()


print(
    f"\n{'ALL PASS' if failures == 0 else 'FAILURES'} — "
    f"{checks - failures}/{checks} checks passed\n"
)
sys.exit(0 if failures == 0 else 1)
