/**
 * Try These feedback vocabulary and record shape.
 *
 * ── What we are actually trying to learn ─────────────────────────────────
 *
 * The artist tries HANDSY's two recommendations for a finger and reports on
 * each one separately. If neither works, they tell us the size that DOES
 * fit. That known-good size is corrective ground truth — the answer HANDSY
 * should have given — not a third candidate to be evaluated.
 *
 * So it carries no fit verdict and no failure reasons. Asking "did your own
 * size fit?" is noise: it fits, that is why they reached for it. What we
 * need is the two attributed failures plus the correct answer, because that
 * triple is what a future calibration pass can learn from.
 *
 * ── Shape ────────────────────────────────────────────────────────────────
 *
 *   { evaluations[], knownGoodSize, notes, photoKey }
 *
 *   evaluations[]  — one per OFFERED option only (option_1 / option_2),
 *                    each with its own verdict and its own reasons.
 *   knownGoodSize  — set only when both offered options were marked as not
 *                    fitting. Never a candidate, never carries reasons.
 *
 * "Did not try this style" is a STYLE-level fact, not a per-finger one —
 * an artist skips a whole shape, not one nail of it. It is stored once per
 * feedback row under STYLE_META_KEY, a reserved key in the same items map.
 * Every consumer iterates HAND_FINGERS, so that key is inert to anything
 * that does not ask for it explicitly, and no schema change is needed.
 *
 * ── Backwards compatibility ──────────────────────────────────────────────
 *
 * Nothing already stored is migrated. `normalizeFingerFeedback` reads the
 * original single-answer records, and also tolerates the short-lived shape
 * that treated a known size as a candidate — lifting it into knownGoodSize
 * rather than discarding it.
 */

/**
 * Reserved, non-finger key inside ValidationFeedback.items holding
 * style-level facts. Deliberately not a HAND_FINGER, so every existing
 * HAND_FINGERS loop skips it.
 */
export const STYLE_META_KEY = "__style";

export type StyleMeta = {
  notTried: boolean;
  /**
   * How this wearer usually sizes for themselves (asked once per person,
   * stored on every style row of the bundle). Lets a "different from my
   * usual size" answer be read as habit rather than as an engine miss.
   */
  sizingHabit?: SizingHabit | null;
  sizingHabitOther?: string | null;
};

// ---------------------------------------------------------------------------
// Sizing habit (per wearer) — added Oct 2026, Cohort 1
// ---------------------------------------------------------------------------

export const SIZING_HABITS = [
  { value: "exact", label: "Pick the size that matches my nail as it is" },
  { value: "size_up_file", label: "Size up and file the sides down to fit" },
  { value: "size_down", label: "Size down, so the tip sits just inside my sidewalls" },
  { value: "depends", label: "It depends on the brand or shape" },
  { value: "other", label: "Something else" },
] as const;

export type SizingHabit = (typeof SIZING_HABITS)[number]["value"];

export function sizingHabitLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  return SIZING_HABITS.find((h) => h.value === value)?.label ?? value;
}

export function readSizingHabit(items: unknown): { habit: string | null; other: string | null } {
  if (!items || typeof items !== "object") return { habit: null, other: null };
  const meta = (items as Record<string, unknown>)[STYLE_META_KEY] as StyleMeta | undefined;
  return { habit: meta?.sizingHabit ?? null, other: meta?.sizingHabitOther ?? null };
}

// ---------------------------------------------------------------------------
// Fit rating — three levels (added Oct 2026). `fits` stays the boolean every
// existing reader uses: "close" (would wear it) counts as fitting.
// ---------------------------------------------------------------------------

export const FIT_LEVELS = [
  { value: "fits", label: "Fits well" },
  { value: "close", label: "Close, I'd wear it" },
  { value: "no_fit", label: "Did not fit" },
] as const;

export type FitLevel = (typeof FIT_LEVELS)[number]["value"];

export function fitLevelLabel(level: FitLevel): string {
  return FIT_LEVELS.find((l) => l.value === level)?.label ?? level;
}

// ---------------------------------------------------------------------------
// Failure vocabulary
// ---------------------------------------------------------------------------

/**
 * Reasons an OFFERED option did not fit. Multi-select: a tip can be both
 * too narrow and taper too early, and forcing one loses the second.
 *
 * Changes from the original list, per founder direction:
 *   "too tight"          → "Too narrow"      (renamed; it is a width failure)
 *   "too curved"         → "Apex too high"   (renamed; names the geometry)
 *   "lifted at sidewall" → removed
 *   added "Cuticle mismatch", "Tapers too early"
 */
export const FIT_FAILURE_REASONS = [
  { value: "too_narrow", label: "Too narrow", hint: "" },
  { value: "too_wide", label: "Too wide", hint: "" },
  {
    value: "apex_too_high",
    label: "Apex too high",
    hint: "the tip arches higher than my nail, leaving a gap underneath the middle",
  },
  {
    value: "too_flat",
    label: "Too flat",
    hint: "the tip doesn't curve enough, leaving gaps at the sides",
  },
  // Added Oct 2026 (founder approved): the transverse opposite of "too flat".
  // Distinct from "apex too high", which is about height along the nail.
  {
    value: "pinches_sides",
    label: "Pinches the sides",
    hint: "the tip curls tighter than the nail and presses into the sidewalls",
  },
  { value: "cuticle_mismatch", label: "Cuticle mismatch", hint: "" },
  { value: "tapers_too_early", label: "Tapers too early", hint: "" },
  { value: "other", label: "Other", hint: "" },
] as const;

export type FitFailureReason = (typeof FIT_FAILURE_REASONS)[number]["value"];

export const FAILURE_REASON_LABEL: Record<string, string> = Object.fromEntries(
  FIT_FAILURE_REASONS.map((r) => [r.value, r.label]),
);

/**
 * Retired codes, kept for READING already-submitted feedback only. Never
 * offered in the form again.
 */
export const LEGACY_REASON_LABEL: Record<string, string> = {
  fits: "Fits",
  too_tight: "Too narrow (recorded as “too tight”)",
  too_curved: "Apex too high (recorded as “too curved”)",
  lifted_at_sidewall: "Lifted at sidewall (retired)",
};

export function reasonLabel(value: string): string {
  return FAILURE_REASON_LABEL[value] ?? LEGACY_REASON_LABEL[value] ?? value;
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

/**
 * Only HANDSY's own offered options are candidates. A known-good size is
 * corrective ground truth and is deliberately NOT in this union.
 */
export type CandidateRef = "option_1" | "option_2";

export const CANDIDATE_REFS: CandidateRef[] = ["option_1", "option_2"];

export const CANDIDATE_LABEL: Record<CandidateRef, string> = {
  option_1: "Option 1",
  option_2: "Option 2",
};

export type CandidateEvaluation = {
  /** Which offered option this verdict belongs to. Never inferred. */
  candidate: CandidateRef;
  /**
   * The exact option/size string shown to the artist, captured at submit
   * time so the record still reads correctly if display changes later.
   */
  label: string;
  /** True for "fits" and "close". Kept for every existing reader. */
  fits: boolean;
  /**
   * Three-level rating (Oct 2026+). Absent on older records, where it is
   * derived from `fits`.
   */
  fitLevel?: FitLevel;
  /** Empty when it fitted well. Multi-select for "close" and "did not fit". */
  failureReasons: string[];
};

export type FingerFeedback = {
  evaluations: CandidateEvaluation[];
  /**
   * The size the artist normally wears that does fit. Only meaningful when
   * both offered options failed — it is the correction, not a candidate,
   * so it has no verdict and no reasons.
   */
  knownGoodSize: string | null;
  /**
   * Optional (Oct 2026+): the size(s) the wearer usually wears on this
   * finger, asked whether or not HANDSY's option fitted. One or two
   * entries, e.g. ["Natural 4", "Natural 4.5"]. Empty on older records.
   */
  usualSizes: string[];
  notes: string | null;
  photoKey: string | null;
};

/** Natural/Sculpted × size ladder, for the usual-size dropdowns. */
export const USUAL_SIZE_CHOICES: string[] = ["Natural", "Sculpted"].flatMap((c) =>
  ["00", "0", "1", "2", "3", "4", "4.5", "5", "5.5", "6", "6.5", "7", "8", "9"].map(
    (s) => `${c} ${s}`,
  ),
);

export function levelOf(e: CandidateEvaluation): FitLevel {
  return e.fitLevel ?? (e.fits ? "fits" : "no_fit");
}

/** True when every offered option the artist assessed failed. */
export function bothOptionsFailed(f: FingerFeedback): boolean {
  const offered = f.evaluations.filter((e) => CANDIDATE_REFS.includes(e.candidate));
  return offered.length > 0 && offered.every((e) => !e.fits);
}

// ---------------------------------------------------------------------------
// Reading — current and legacy records through one path
// ---------------------------------------------------------------------------

export function isStyleNotTried(items: unknown): boolean {
  if (!items || typeof items !== "object") return false;
  const meta = (items as Record<string, unknown>)[STYLE_META_KEY] as StyleMeta | undefined;
  return meta?.notTried === true;
}

/**
 * Lift any stored finger record into the current shape for display.
 *
 * Three inputs are handled:
 *   1. Current records — used as-is.
 *   2. The short-lived shape that treated a known size as a candidate — the
 *      known-size evaluation is lifted out into knownGoodSize rather than
 *      shown as a failed candidate.
 *   3. Original single-answer records — become one attributed evaluation,
 *      with the retired reason code preserved verbatim so nothing is
 *      invented and nothing is lost.
 */
export function normalizeFingerFeedback(raw: unknown): FingerFeedback | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;

  if (Array.isArray(r.evaluations)) {
    // Typed loosely on purpose: `candidate` is whatever was stored, which
    // for the short-lived intermediate shape could be "known_size".
    const all = (r.evaluations as Array<{ candidate: string; label?: string; fits?: boolean; fitLevel?: string; failureReasons?: string[] }>).filter(
      (e) => e && typeof e.candidate === "string",
    );

    // Shape (2): a known size recorded as a candidate is corrective ground
    // truth, so surface it as such rather than as a failed option.
    const legacyKnown = all.find((e) => e.candidate === "known_size");
    const offered: CandidateEvaluation[] = all
      .filter((e) => CANDIDATE_REFS.includes(e.candidate as CandidateRef))
      .map((e) => ({
        candidate: e.candidate as CandidateRef,
        label: typeof e.label === "string" ? e.label : e.candidate,
        fits: e.fits === true,
        ...(e.fitLevel === "fits" || e.fitLevel === "close" || e.fitLevel === "no_fit"
          ? { fitLevel: e.fitLevel as FitLevel }
          : {}),
        failureReasons: Array.isArray(e.failureReasons) ? e.failureReasons : [],
      }));

    return {
      evaluations: offered,
      knownGoodSize:
        (typeof r.knownGoodSize === "string" && r.knownGoodSize) ||
        (typeof r.knownSizeWorn === "string" && r.knownSizeWorn) ||
        legacyKnown?.label ||
        null,
      usualSizes: Array.isArray(r.usualSizes)
        ? (r.usualSizes as unknown[]).filter((v): v is string => typeof v === "string")
        : [],
      notes: typeof r.notes === "string" ? r.notes : null,
      photoKey: typeof r.photoKey === "string" ? r.photoKey : null,
    };
  }

  const legacy = raw as {
    selectedOption?: string;
    fitResult?: string;
    notes?: string | null;
    photoKey?: string | null;
  };
  if (typeof legacy.selectedOption !== "string") return null;

  const fitted = legacy.fitResult === "fits";
  return {
    evaluations: [
      {
        candidate: "option_1",
        label: legacy.selectedOption,
        fits: fitted,
        failureReasons: fitted || !legacy.fitResult ? [] : [legacy.fitResult],
      },
    ],
    knownGoodSize: null,
    usualSizes: [],
    notes: legacy.notes ?? null,
    photoKey: legacy.photoKey ?? null,
  };
}

/** One-line summary for the founder review table. */
export function summariseFinger(f: FingerFeedback): string {
  const fitted = f.evaluations.filter((e) => e.fits);
  if (fitted.length > 0)
    return fitted
      .map((e) => `${e.label} ${levelOf(e) === "close" ? "close" : "fit"}`)
      .join(", ");
  if (f.evaluations.length === 0) return "Not assessed";
  return f.knownGoodSize
    ? `Neither fit — wears ${f.knownGoodSize}`
    : "Neither fit — no known size given";
}
