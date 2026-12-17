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
  /** Ticked separately from the habit: someone can size up AND customise the cuticle. */
  customizesCuticle?: boolean;
  applicationMethod?: ApplicationMethod | null;
  applicationMethodOther?: string | null;
  /** Cohort 3+: which hand the wearer writes with ("right" | "left" | "both"). */
  writingHand?: string | null;
  /** Cohort 3+: "Do your nails curve down deeply at the sides?" */
  deepSides?: string | null;
};

// ---------------------------------------------------------------------------
// Sizing habit (per wearer) — added Oct 2026, Cohort 1
// ---------------------------------------------------------------------------

// Wording revised Oct 22 2026 (April Kim).
export const SIZING_HABITS = [
  { value: "exact", label: "Pick the size that fits my nail as it is" },
  { value: "size_up_file", label: "Size up and file the sidewalls down to fit" },
  { value: "size_down", label: "Size down, even if a little natural nail shows at the sides" },
  { value: "depends", label: "It depends on the brand or shape" },
  { value: "new_unsure", label: "I'm new to press-ons / not sure yet" },
  { value: "other", label: "Something else" },
] as const;

export const CUSTOMIZES_CUTICLE_LABEL = "I also file or customize the cuticle area";

/** Adhesive tabs are thicker and fill small gaps, so method colours a fit rating. */
export const APPLICATION_METHODS = [
  { value: "glue", label: "Air-dry nail glue" },
  { value: "tabs", label: "Adhesive tabs" },
  { value: "varies", label: "It varies depending on my lifestyle" },
  { value: "other", label: "Something else" },
] as const;

export type ApplicationMethod = (typeof APPLICATION_METHODS)[number]["value"];

export function applicationMethodLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  return APPLICATION_METHODS.find((m) => m.value === value)?.label ?? value;
}

export type SizingHabit = (typeof SIZING_HABITS)[number]["value"];

export function sizingHabitLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  return SIZING_HABITS.find((h) => h.value === value)?.label ?? value;
}

export function readSizingHabit(items: unknown): {
  habit: string | null;
  other: string | null;
  customizesCuticle: boolean;
  application: string | null;
  applicationOther: string | null;
} {
  const none = { habit: null, other: null, customizesCuticle: false, application: null, applicationOther: null };
  if (!items || typeof items !== "object") return none;
  const meta = (items as Record<string, unknown>)[STYLE_META_KEY] as StyleMeta | undefined;
  return {
    habit: meta?.sizingHabit ?? null,
    other: meta?.sizingHabitOther ?? null,
    customizesCuticle: meta?.customizesCuticle === true,
    application: meta?.applicationMethod ?? null,
    applicationOther: meta?.applicationMethodOther ?? null,
  };
}

// ---------------------------------------------------------------------------
// Fit rating — three levels (added Oct 2026). `fits` stays the boolean every
// existing reader uses: "close" (would wear it) counts as fitting.
// ---------------------------------------------------------------------------

// Wording revised Oct 22 2026 (April Kim).
export const FIT_LEVELS = [
  {
    value: "fits",
    label: "Fits well",
    hint: "covers your nail edge to edge, sidewall to sidewall without touching or overlapping your skin, follows your cuticle line, and sits flush with no gaps or lifting",
  },
  {
    value: "close",
    label: "Close, I'd still wear it",
    hint: "nearly there. Something may be slightly off, but I can still wear it",
  },
  { value: "no_fit", label: "Didn't fit", hint: "incorrect size / I wouldn't wear this size" },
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
/**
 * Grouped Oct 22 2026 (April Kim) so every option is clear to testers who
 * don't know nail architecture. Stored values are unchanged where the meaning
 * is unchanged; `pinches_sides` is now labelled "Too curved" under C-curve;
 * `apex_too_flat` is new.
 */
/**
 * Revised Dec 16 2026 (founder direction, Cohort 3): neutral observations
 * added so a tester reports WHAT she sees rather than diagnosing the cause.
 *   "Too narrow" / "Too wide"      → kept exactly as they were
 *   "Too curved" (pinches_sides)   → retired from the form; it bundled two
 *                                    different observations, now asked
 *                                    separately as `side_pressure` and
 *                                    `hollow_centre`
 *   "Apex: Too flat" (apex_too_flat) → retired from the form; replaced by
 *                                    `lifts_cuticle` / `lifts_free_edge`
 *   added `rocks` (its own "Stability" group)
 * Retired codes still READ correctly (LEGACY_REASON_LABEL below).
 *
 * `where: true` marks a reason whose position along the nail is worth
 * knowing; the form then asks "Where along the nail?" (ISSUE_WHERE).
 */
export const FAILURE_REASON_GROUPS = [
  { key: "width", title: "Width", subtitle: "" },
  { key: "c_curve", title: "C-curve", subtitle: "the curve across your nail, side to side" },
  { key: "apex", title: "Apex", subtitle: "the curve along your nail, cuticle to free edge" },
  { key: "stability", title: "Stability", subtitle: "" },
  { key: "cuticle", title: "Cuticle area", subtitle: "" },
  { key: "shape", title: "Shape", subtitle: "" },
  { key: "other", title: "Other", subtitle: "" },
] as const;

export const FIT_FAILURE_REASONS = [
  { value: "too_narrow", group: "width", label: "Too narrow", hint: "some of my natural nail shows along the sides", where: true },
  { value: "too_wide", group: "width", label: "Too wide", hint: "the tip overlaps or presses onto the skin at the sides", where: true },
  {
    value: "side_pressure",
    group: "c_curve",
    label: "Presses or feels tight along the sides",
    hint: "the tip grips or pinches the sides of my nail",
    where: true,
  },
  {
    value: "hollow_centre",
    group: "c_curve",
    label: "Hollow under the centre",
    hint: "the sides touch, but there is a gap under the middle of the tip",
    where: true,
  },
  {
    value: "too_flat",
    group: "c_curve",
    label: "Too flat",
    hint: "the tip doesn't curve enough, so the sides lift or leave gaps",
    where: true,
  },
  { value: "lifts_cuticle", group: "apex", label: "Lifts at the cuticle", hint: "the cuticle end doesn't sit down on my nail", where: false },
  { value: "lifts_free_edge", group: "apex", label: "Lifts at the free edge", hint: "the free-edge end doesn't sit down on my nail", where: false },
  {
    value: "apex_too_high",
    group: "apex",
    label: "Arches too high",
    hint: "leaves too much gap between the nail tip and my natural nail",
    where: false,
  },
  {
    value: "rocks",
    group: "stability",
    label: "Rocks or feels unstable",
    hint: "it see-saws when I press on one end or one side",
    where: false,
  },
  {
    value: "cuticle_mismatch",
    group: "cuticle",
    label: "Cuticle shape doesn't match",
    hint: "the base is more rounded or more square than my cuticle line, leaving gaps or overlapping the skin",
    where: false,
  },
  {
    value: "tapers_too_early",
    group: "shape",
    label: "Tapers too soon",
    hint: "the tip gets narrower before my nail does, so my nail shows near the free edge",
    where: false,
  },
  { value: "other", group: "other", label: "Other", hint: "", where: false },
] as const;

/** Reasons that carry a "Where along the nail?" follow-up. */
export const REASONS_WITH_WHERE: string[] = FIT_FAILURE_REASONS.filter((r) => r.where).map(
  (r) => r.value,
);

/**
 * "Where along the nail?" for one reason on one tip (choose all that apply).
 * Values match the first three DIFFERENCE_WHERE values on purpose, so the
 * per-tip and the between-tips answers can be read on one scale.
 */
export const ISSUE_WHERE = [
  { value: "cuticle", label: "Near the cuticle" },
  { value: "middle", label: "Middle" },
  { value: "tip", label: "Near the free edge" },
] as const;

export function issueWhereLabel(value: string): string {
  return ISSUE_WHERE.find((w) => w.value === value)?.label ?? value;
}

/**
 * Cohort 3 (Dec 16 2026): asked for every tip rated "Fits well" or "Close".
 * Separates a tip that is right straight out of the box from one the wearer
 * could only make work by filing or adjusting it.
 */
export const WEAR_AS_IS_QUESTION =
  "Would you wear this tip exactly as it is, without filing, reshaping it or forcing the sides down?";

export const WEAR_AS_IS = [
  { value: "as_is", label: "Yes, exactly as it is" },
  { value: "with_adjusting", label: "Only after filing or adjusting it" },
] as const;

export type WearAsIs = (typeof WEAR_AS_IS)[number]["value"];

export function wearAsIsLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  return WEAR_AS_IS.find((w) => w.value === value)?.label ?? value;
}

export type FitFailureReason = (typeof FIT_FAILURE_REASONS)[number]["value"];

export const FAILURE_REASON_LABEL: Record<string, string> = Object.fromEntries(
  FIT_FAILURE_REASONS.map((r) => {
    const g = FAILURE_REASON_GROUPS.find((x) => x.key === r.group);
    return [r.value, g && g.key !== "other" ? `${g.title}: ${r.label}` : r.label];
  }),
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
  // Asked until Dec 16 2026; labels kept as they were shown to the wearer.
  pinches_sides: "C-curve: Too curved (asked until Dec 2026)",
  apex_too_flat: "Apex: Too flat (asked until Dec 2026)",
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
export type CandidateRef = "option_1" | "option_2" | "option_3" | "option_4";

export const CANDIDATE_REFS: CandidateRef[] = ["option_1", "option_2", "option_3", "option_4"];

export const CANDIDATE_LABEL: Record<CandidateRef, string> = {
  option_1: "Option 1",
  option_2: "Option 2",
  option_3: "Option 3",
  option_4: "Option 4",
};

/**
 * What the wearer sees (Cohort 3+): neutral letters, so nothing hints at
 * which tip is HANDSY's first choice. Founder views keep CANDIDATE_LABEL.
 */
export const PARTICIPANT_TIP_LABEL: Record<CandidateRef, string> = {
  option_1: "Tip A",
  option_2: "Tip B",
  option_3: "Tip C",
  option_4: "Tip D",
};

/** "Where do you notice a difference?" (choose all that apply). */
export const DIFFERENCE_WHERE: { value: string; label: string }[] = [
  { value: "cuticle", label: "Near the cuticle" },
  { value: "middle", label: "Middle of the nail" },
  { value: "tip", label: "Near the free edge (tip)" },
  { value: "sides", label: "Along the sides" },
  { value: "lift", label: "Lifts or gaps front to back" },
  { value: "none", label: "No real difference" },
];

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
  /**
   * Cohort 3 (Dec 16 2026+): would she wear it exactly as it is, or only
   * after filing or adjusting it? Asked for "fits" and "close" only.
   * Absent on older records and when not answered.
   */
  wearAsIs?: WearAsIs;
  /**
   * Cohort 3 (Dec 16 2026+): optional observations on a tip rated "fits"
   * (same vocabulary as failureReasons). Kept apart so `failureReasons`
   * stays empty for a tip that fitted well, as every existing reader expects.
   */
  observations?: string[];
  /**
   * Cohort 3 (Dec 16 2026+): where along the nail each ticked reason or
   * observation was noticed, e.g. { too_narrow: ["cuticle", "middle"] }.
   * Only reasons in REASONS_WITH_WHERE appear here.
   */
  reasonWhere?: Record<string, string[]>;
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
  /** Cohort 3+: tips the wearer marked "I don't have this size". */
  notOwned?: CandidateRef[];
  /** Cohort 3+: which tip fits better: a CandidateRef, "same" or "neither". */
  preference?: string | null;
  /** Cohort 3+: where the wearer noticed a difference between the tips. */
  differenceWhere?: string[];
  differenceNote?: string | null;
  /** Cohort 3+: the wearer said she has no usual size for this finger. */
  noUsualSize?: boolean;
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
/** Stored `reasonWhere`, kept only where it is a map of string lists. */
function readReasonWhere(raw: unknown): { reasonWhere: Record<string, string[]> } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, string[]> = {};
  for (const [reason, places] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(places)) continue;
    const kept = places.filter((v): v is string => typeof v === "string");
    if (kept.length > 0) out[reason] = kept;
  }
  return Object.keys(out).length > 0 ? { reasonWhere: out } : null;
}

export function normalizeFingerFeedback(raw: unknown): FingerFeedback | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;

  if (Array.isArray(r.evaluations)) {
    // Typed loosely on purpose: `candidate` is whatever was stored, which
    // for the short-lived intermediate shape could be "known_size".
    const all = (r.evaluations as Array<{
      candidate: string;
      label?: string;
      fits?: boolean;
      fitLevel?: string;
      failureReasons?: string[];
      wearAsIs?: string;
      observations?: unknown;
      reasonWhere?: unknown;
    }>).filter((e) => e && typeof e.candidate === "string");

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
        ...(WEAR_AS_IS.some((w) => w.value === e.wearAsIs) ? { wearAsIs: e.wearAsIs as WearAsIs } : {}),
        ...(Array.isArray(e.observations) && e.observations.length > 0
          ? { observations: (e.observations as unknown[]).filter((v): v is string => typeof v === "string") }
          : {}),
        ...(readReasonWhere(e.reasonWhere) ?? {}),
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
      notOwned: Array.isArray(r.notOwned)
        ? (r.notOwned as unknown[]).filter((v): v is CandidateRef =>
            CANDIDATE_REFS.includes(v as CandidateRef),
          )
        : [],
      preference: typeof r.preference === "string" ? r.preference : null,
      differenceWhere: Array.isArray(r.differenceWhere)
        ? (r.differenceWhere as unknown[]).filter((v): v is string => typeof v === "string")
        : [],
      differenceNote: typeof r.differenceNote === "string" ? r.differenceNote : null,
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
