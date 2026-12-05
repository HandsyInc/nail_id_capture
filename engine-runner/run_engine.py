"""
engine-runner — invokes the frozen HANDSY Engine Beta v1.0 unmodified.

This is NOT a measurement tool and does not touch SAM2, card calibration, or
W(z) pixel conversion. It takes an already founder-approved geometry snapshot
(trusted HGL / Human Geometry Card values) and runs it through the frozen
engine file exactly as-is:

  - The frozen .py file is never edited, copied, or written to.
  - It is loaded fresh via importlib at the path given on stdin.
  - The approved snapshot's ten fingers are injected into the loaded module's
    in-memory HUMAN dict under app-specific keys (never the frozen file's own
    LILY_*/CHELLE_*/... keys), so results are provably driven by the injected
    data, not a silent fallback to the embedded snapshot.
  - predict_finger_shape() is called unmodified, once per finger.

Input (JSON on stdin):
  {
    "participantKey": "HANDSY_<clientId>",
    "enginePath": "/absolute/path/to/engine_beta_v1_decision_spec.py",
    "shape": "Almond" | "Coffin" | "Stiletto",
    "fingerValues": {
      "LEFT_THUMB": {"L_mm": .., "Wmax_mm": .., "W25": .., "W50": .., "W75": .., "W100": .., "h_c": ..},
      ... one entry per finger that is NOT excluded ...
    },
    "excludedFingers": ["LEFT_MIDDLE", ...]   // fingers unavailable (e.g. injured); optional, may be []
  }
  fingerValues + excludedFingers together must cover all ten HAND_FINGER keys
  exactly once.

Output (JSON on stdout):
  {
    "engineIdentifier": "Engine Beta v1.0 - Frozen Prospective Pipeline",
    "engineFileSha256": "...",
    "enginePath": "...",
    "results": {
      "LEFT_THUMB": {recommendation, recommended_size, reason_code, detail,
                      natural_pathways, sculpted_pathways},
      "LEFT_MIDDLE": {"excluded": true, "reason": "finger unavailable"},
      ...
    }
  }
"""
import sys
import json
import hashlib
import importlib.util

ENGINE_IDENTIFIER = "Engine Beta v1.0 - Frozen Prospective Pipeline"

# Prisma HAND_FINGER key -> frozen engine's own finger-id suffix.
# MIDDLE -> MID is the only non-trivial mapping; the rest are literal.
HAND_PREFIX = {"LEFT": "L", "RIGHT": "R"}
FINGER_SUFFIX = {
    "THUMB": "THUMB",
    "INDEX": "INDEX",
    "MIDDLE": "MID",
    "RING": "RING",
    "PINKY": "PINKY",
}
REQUIRED_HAND_FINGERS = [
    f"{hand}_{finger}"
    for hand in ("LEFT", "RIGHT")
    for finger in ("THUMB", "INDEX", "MIDDLE", "RING", "PINKY")
]
REQUIRED_NUMERIC_FIELDS = ["L_mm", "Wmax_mm", "W25", "W50", "W75", "W100"]


def engine_finger_key(participant_key: str, hand_finger: str) -> str:
    hand, finger = hand_finger.split("_", 1)
    return f"{participant_key}_{HAND_PREFIX[hand]}_{FINGER_SUFFIX[finger]}"


def sha256_of(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def load_frozen_engine(engine_path: str):
    spec = importlib.util.spec_from_file_location("frozen_engine_beta_v1", engine_path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def compute_tied_candidates(engine, result: dict):
    """
    For a MEASUREMENT_TIE result, recover the two specific candidates the
    frozen engine's own predict_finger_shape() found tied (Section 10) but
    only ever encoded as an English sentence, not structured data.

    This is not a reimplementation: it replays the exact same filter (viable
    -> clear-or-viable pool -> per-construction min by curv_key) over the
    exact same natural_pathways/sculpted_pathways the frozen function itself
    already returned, calling the frozen module's own curv_key. Same pure
    inputs through the same frozen code path as the internal `by` dict the
    engine computed to decide the tie in the first place.
    """
    paths = result["natural_pathways"] + result["sculpted_pathways"]
    viable = [p for p in paths if p["viable"]]
    if not viable:
        return None
    clear = [p for p in viable if p["band"] == "CLEAR"]
    pool = clear if clear else viable

    by = {}
    for construction in ("Natural", "Sculpted"):
        candidates = [p for p in pool if p["construction"] == construction]
        if candidates:
            by[construction] = min(candidates, key=engine.curv_key)

    if len(by) != 2:
        return None

    return {
        "Natural": {"size": by["Natural"]["size"], "construction": "Natural"},
        "Sculpted": {"size": by["Sculpted"]["size"], "construction": "Sculpted"},
    }


def main():
    payload = json.load(sys.stdin)
    participant_key = payload["participantKey"]
    engine_path = payload["enginePath"]
    shape = payload["shape"]
    finger_values = payload["fingerValues"]
    excluded_fingers = set(payload.get("excludedFingers") or [])
    # Optional: HAND_FINGER -> the frozen file's OWN finger_id for this same
    # real person (e.g. "ALEXA_L_PINKY"), when the injected values are that
    # known participant's actual HGL data. Only meaningful for the 6 people
    # embedded in the frozen file; absent/no-op for anyone else.
    canonical_keys = payload.get("canonicalKeys") or {}

    unaccounted = [
        hf for hf in REQUIRED_HAND_FINGERS
        if hf not in finger_values and hf not in excluded_fingers
    ]
    if unaccounted:
        raise ValueError(f"Snapshot has fingers that are neither valued nor excluded: {unaccounted}")
    overlap = excluded_fingers & set(finger_values.keys())
    if overlap:
        raise ValueError(f"Fingers cannot be both excluded and valued: {sorted(overlap)}")
    for hf, vals in finger_values.items():
        for field in REQUIRED_NUMERIC_FIELDS:
            if vals.get(field) is None:
                raise ValueError(f"{hf}.{field} is required and missing/null")

    engine_sha256 = sha256_of(engine_path)
    engine = load_frozen_engine(engine_path)

    if shape not in engine.SHAPE_ARCHS:
        raise ValueError(f"Unknown shape {shape!r}; engine supports {list(engine.SHAPE_ARCHS)}")

    results = {}
    for hf in REQUIRED_HAND_FINGERS:
        if hf in excluded_fingers:
            results[hf] = {"excluded": True, "reason": "finger unavailable"}
            continue

        vals = finger_values[hf]
        fid = engine_finger_key(participant_key, hf)
        # Inject under our own key — never overwrites the frozen file's embedded
        # LILY_*/CHELLE_*/... entries, which live under different key names.
        engine.HUMAN[fid] = {
            "L_mm": vals["L_mm"],
            "Wmax_mm": vals["Wmax_mm"],
            "W25": vals["W25"],
            "W50": vals["W50"],
            "W75": vals["W75"],
            "W100": vals["W100"],
            "h_c": vals.get("h_c"),
        }
        # If these are a known embedded participant's own real values, carry
        # over the frozen file's own data-quality flag (LMM_FLAG is keyed by
        # its canonical finger_id, e.g. "ALEXA_L_PINKY" — our injected key
        # would otherwise silently skip that check, which is not what the
        # frozen engine does for this same real finger).
        canonical_id = canonical_keys.get(hf)
        if canonical_id and canonical_id in engine.LMM_FLAG:
            engine.LMM_FLAG[fid] = engine.LMM_FLAG[canonical_id]
        result = engine.predict_finger_shape(fid, shape)
        if result.get("reason_code") == "MEASUREMENT_TIE":
            result["tied_candidates"] = compute_tied_candidates(engine, result)
        results[hf] = result

    print(json.dumps({
        # The engine file may name itself (v1.1 does); v1.0 does not, so it keeps the original label.
        "engineIdentifier": getattr(engine, "ENGINE_IDENTIFIER", ENGINE_IDENTIFIER),
        "engineFileSha256": engine_sha256,
        "enginePath": engine_path,
        "results": results,
    }))


if __name__ == "__main__":
    main()
