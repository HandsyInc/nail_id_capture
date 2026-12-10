/**
 * Finger-slot check — a WARNING only. Reads widths, changes nothing.
 *
 * Catches photos filed under the wrong finger (Kiva, Tayssa, WY Tang and one
 * more in Cohort 2) before a snapshot is approved. Two rules on Wmax_mm:
 *   1. On each hand the thumb is the widest nail and the pinky the narrowest
 *      (checked when the hand has at least 3 measured fingers).
 *   2. The same finger on the two hands differs by no more than 15%
 *      (|L − R| / smaller of the two).
 * Tested Dec 6, 2026 on every saved capture: flags all four mix-ups (WY only by
 * rule 2), plus Kirsten's pinky (a bad outline, worth a retake) and one test
 * account. 15% chosen because 12% warned on 8 of 27 clean captures.
 *
 * Never blocks approval, never edits a value, never reaches the engine.
 */
import type { FingerValuesMap } from "@/lib/canonical-geometry";

const FINGERS = ["THUMB", "INDEX", "MIDDLE", "RING", "PINKY"] as const;
const HANDS = ["LEFT", "RIGHT"] as const;
export const SLOT_CHECK_LR_LIMIT = 0.15;

export type SlotWarning = { kind: "order" | "left_right"; message: string; fingers: string[] };

const label = (hf: string) => hf.toLowerCase().replace("_", " ");

export function slotCheck(values: FingerValuesMap): SlotWarning[] {
  const w = (hf: string): number | null => {
    const v = values[hf];
    if (!v || v.L_mm?.provenance === "EXCLUDED") return null;
    const x = v.Wmax_mm?.value;
    return typeof x === "number" && Number.isFinite(x) && x > 0 ? x : null;
  };
  const out: SlotWarning[] = [];

  for (const hand of HANDS) {
    const present = FINGERS.map((f) => ({ f, hf: `${hand}_${f}`, v: w(`${hand}_${f}`) })).filter((x) => x.v !== null) as
      { f: string; hf: string; v: number }[];
    if (present.length < 3) continue;
    const widest = present.reduce((a, b) => (b.v > a.v ? b : a));
    const narrowest = present.reduce((a, b) => (b.v < a.v ? b : a));
    const thumb = present.find((x) => x.f === "THUMB");
    const pinky = present.find((x) => x.f === "PINKY");
    if (thumb && widest.f !== "THUMB")
      out.push({ kind: "order", fingers: [thumb.hf, widest.hf],
        message: `${hand === "LEFT" ? "Left" : "Right"} hand: the thumb (${thumb.v.toFixed(2)} mm) isn't the widest nail; ${label(widest.hf)} is (${widest.v.toFixed(2)} mm). Photos may be in the wrong slots.` });
    if (pinky && narrowest.f !== "PINKY")
      out.push({ kind: "order", fingers: [pinky.hf, narrowest.hf],
        message: `${hand === "LEFT" ? "Left" : "Right"} hand: the pinky (${pinky.v.toFixed(2)} mm) isn't the narrowest nail; ${label(narrowest.hf)} is (${narrowest.v.toFixed(2)} mm). Photos may be in the wrong slots.` });
  }

  for (const f of FINGERS) {
    const a = w(`LEFT_${f}`), b = w(`RIGHT_${f}`);
    if (a === null || b === null) continue;
    const gap = Math.abs(a - b) / Math.min(a, b);
    if (gap > SLOT_CHECK_LR_LIMIT)
      out.push({ kind: "left_right", fingers: [`LEFT_${f}`, `RIGHT_${f}`],
        message: `${f.charAt(0) + f.slice(1).toLowerCase()}: left ${a.toFixed(2)} mm vs right ${b.toFixed(2)} mm (${Math.round(gap * 100)}% apart). A swapped photo, or an outline that missed the nail.` });
  }
  return out;
}
