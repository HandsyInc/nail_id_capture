// Pilot v0 — blind fit-feedback contract (shared by the public form + submit route).
// Contract C. No engine fields appear anywhere in this flow.

export const FIT_FINGERS = [
  { key: "L_THUMB", hand: "LEFT", finger: "THUMB", label: "L Thumb" },
  { key: "L_INDEX", hand: "LEFT", finger: "INDEX", label: "L Index" },
  { key: "L_MID", hand: "LEFT", finger: "MIDDLE", label: "L Middle" },
  { key: "L_RING", hand: "LEFT", finger: "RING", label: "L Ring" },
  { key: "L_PINKY", hand: "LEFT", finger: "PINKY", label: "L Pinky" },
  { key: "R_THUMB", hand: "RIGHT", finger: "THUMB", label: "R Thumb" },
  { key: "R_INDEX", hand: "RIGHT", finger: "INDEX", label: "R Index" },
  { key: "R_MID", hand: "RIGHT", finger: "MIDDLE", label: "R Middle" },
  { key: "R_RING", hand: "RIGHT", finger: "RING", label: "R Ring" },
  { key: "R_PINKY", hand: "RIGHT", finger: "PINKY", label: "R Pinky" },
] as const;

export const FIT_FINGER_KEYS = FIT_FINGERS.map((f) => f.key) as readonly string[];

export const SHAPES = ["Almond", "Coffin", "Stiletto"] as const;
export const CONSTRUCTIONS = ["Natural", "Sculpted"] as const;

// Product size ladder (shared across architectures in the PGL).
export const SIZES = ["00", "0", "1", "2", "3", "4", "4.5", "5", "5.5", "6", "6.5", "7", "8", "9"] as const;

export const SEATING = ["flush", "proud_high", "rocking", "offset", "other"] as const;
export const COVERAGE = ["full", "sidewall_exposure", "short_of_free_edge", "over_free_edge"] as const;
export const PINCH = ["none", "pinching_too_narrow", "flattening_too_wide"] as const;
export const GAPLIFT = ["none", "proximal_gap", "lateral_gap", "distal_lift"] as const;
export const PREFERENCE = ["Natural", "Sculpted", "Tie", "Neither"] as const;

export const SHAPE_CODE: Record<string, string> = { Almond: "Alm", Coffin: "Cof", Stiletto: "Sti" };

/** Derive the PGL architecture id, e.g. Natural + Coffin -> "N-Cof-M". */
export function pglArchitectureId(construction: string, shape: string): string {
  const c = construction === "Natural" ? "N" : "S";
  return `${c}-${SHAPE_CODE[shape] ?? "?"}-M`;
}

const SIZE_SET = new Set<string>(SIZES as readonly string[]);

function validObs(o: any, vocab: readonly string[], where: string, errs: string[]) {
  if (!o || typeof o !== "object") { errs.push(`${where}: missing observation`); return; }
  if (!vocab.includes(o.status)) errs.push(`${where}: status "${o.status}" not in [${vocab.join("|")}]`);
}

function validConstruction(c: any, where: string, errs: string[]) {
  if (!c || typeof c !== "object") { errs.push(`${where}: missing construction block`); return; }
  const tested: any[] = Array.isArray(c.sizes_tested) ? c.sizes_tested : [];
  const wear: any[] = Array.isArray(c.wearable_sizes) ? c.wearable_sizes : [];
  for (const s of tested) if (!SIZE_SET.has(String(s))) errs.push(`${where}: sizes_tested "${s}" not a valid size`);
  for (const s of wear) if (!SIZE_SET.has(String(s))) errs.push(`${where}: wearable_sizes "${s}" not a valid size`);
  if (c.best_size !== null && c.best_size !== undefined && !SIZE_SET.has(String(c.best_size)))
    errs.push(`${where}: best_size "${c.best_size}" not a valid size or null`);
  // best must be within wearable (a best size implies it was wearable)
  if (c.best_size && !wear.map(String).includes(String(c.best_size)))
    errs.push(`${where}: best_size ${c.best_size} not present in wearable_sizes`);
  const obs = c.observations || {};
  validObs(obs.seating, SEATING, `${where}.seating`, errs);
  validObs(obs.coverage, COVERAGE, `${where}.coverage`, errs);
  validObs(obs.pinching_flattening, PINCH, `${where}.pinching_flattening`, errs);
  validObs(obs.gap_lift, GAPLIFT, `${where}.gap_lift`, errs);
}

/** Validate the ten-finger items object. Returns a list of errors ([] = valid). */
export function validateItems(items: any): string[] {
  const errs: string[] = [];
  if (!items || typeof items !== "object") { errs.push("items missing"); return errs; }
  for (const f of FIT_FINGERS) {
    const it = items[f.key];
    if (!it || typeof it !== "object") { errs.push(`${f.key}: missing`); continue; }
    validConstruction(it.natural, `${f.key}.natural`, errs);
    validConstruction(it.sculpted, `${f.key}.sculpted`, errs);
    if (!(PREFERENCE as readonly string[]).includes(it.overall_preference))
      errs.push(`${f.key}.overall_preference "${it.overall_preference}" not in [${PREFERENCE.join("|")}]`);
  }
  const extra = Object.keys(items).filter((k) => !FIT_FINGER_KEYS.includes(k));
  if (extra.length) errs.push(`unexpected finger keys: ${extra.join(", ")}`);
  return errs;
}
