/**
 * Short participant-facing wording for the Try These feedback form (Dec 17 2026).
 *
 * Display text ONLY. Every stored value (fits, close, no_fit, as_is, the 12 reason
 * codes, the where codes ...) is defined in lib/try-these-feedback.ts and is
 * unchanged. The long labels there stay as they are for the founder review pages,
 * the exports and the stored-data readers.
 */

/** The four buttons on a tip. "Don't have it" writes the existing notOwned answer. */
export const FIT_BUTTON_LABEL: Record<string, string> = {
  fits: "Fits well",
  close: "Close, I'd still wear it",
  no_fit: "Didn't fit",
};
export const NOT_OWNED_BUTTON = "Don't have it";

/** One line each, shown behind the "?" on a tip. */
export const FIT_SHORT_HINT: Record<string, string> = {
  fits: "Edge to edge, flush, follows your cuticle, no skin touched.",
  close: "Nearly there. Slightly off, but I'd still wear it.",
  no_fit: "Wrong size. I wouldn't wear it.",
};

export const WEAR_QUESTION = "Wear it exactly as it is?";
export const WEAR_SUBLINE = "No filing, reshaping or forcing the sides down.";
export const WEAR_BUTTON_LABEL: Record<string, string> = {
  as_is: "Yes, as it is",
  with_adjusting: "Only after filing or adjusting",
};

export const REASONS_QUESTION_CLOSE = "What wasn't quite right?";
export const REASONS_QUESTION_NO_FIT = "What went wrong?";
export const TAP_ALL = "Tap all that apply";
export const FIRST_REASONS_SHOWN = 5;

export const REASON_GROUP_TITLE: Record<string, string> = {
  width: "Width",
  c_curve: "C-curve (side to side)",
  apex: "Apex (cuticle to free edge)",
  stability: "Stability",
  cuticle: "Cuticle area",
  shape: "Shape",
  other: "Other",
};

export const WHERE_QUESTION = "Where?";
export const WHERE_CHIP_LABEL: Record<string, string> = {
  cuticle: "Near cuticle",
  middle: "Middle",
  tip: "Near free edge",
};

export const PREFERENCE_QUESTION_TWO = "Which fits better?";
export const PREFERENCE_QUESTION_MANY = "Which fits best?";
export const PREFERENCE_SAME = "About the same";
export const PREFERENCE_NONE = "None fit";

export const DIFFERENCE_QUESTION = "Where's the difference?";
export const DIFFERENCE_CHIP_LABEL: Record<string, string> = {
  cuticle: "Near cuticle",
  middle: "Middle",
  tip: "Near free edge",
  sides: "Along the sides",
  lift: "Lifts or gaps front to back",
  none: "No real difference",
};

export const KNOWN_GOOD_QUESTION = "None fit. Which size fits you?";
export const KNOWN_GOOD_HINT = "Pick two if both work.";
export const USUAL_QUESTION = "Your usual size here?";
export const USUAL_HINT = "The size you normally wear on this finger in this shape. Pick two if both work.";
export const NO_USUAL_SIZE = "No usual size";

export const SIZING_HABIT_LABEL: Record<string, string> = {
  exact: "The size that fits as it is",
  size_up_file: "Size up, then file the sides",
  size_down: "Size down, even if some nail shows",
  depends: "Depends on brand or shape",
  new_unsure: "New to press-ons / not sure",
  other: "Something else",
};
export const SIZING_HABIT_QUESTION = "How do you usually choose a size?";

export const APPLICATION_METHOD_LABEL: Record<string, string> = {
  glue: "Air-dry nail glue",
  tabs: "Adhesive tabs",
  varies: "It varies",
  other: "Something else",
};
export const APPLICATION_METHOD_QUESTION = "How do you apply them?";

export const ABOUT_TITLE = "About you";
export const ABOUT_SUBLINE = "Five quick taps. They help us read your answers.";

export const HOME_INTRO =
  "Try each tip on the finger shown and tell us how it sits. Do one style at a time, then send everything at the end. Tip letters are only labels. Your answers save on this phone as you go.";

export const CHECK_FIT_TITLE = "How to check fit";
export const CHECK_FIT_LINES = [
  "Bare, clean nails, nothing on them.",
  "Rest each tip on the nail with no glue. Don't file, reshape or force it.",
  "Check both sides: no skin pressed, no gap.",
];
export const FINGER_LINE_TRY = "Try every tip on this finger. More than one can fit.";
export const FINGER_LINE_NOTHING = "Nothing fits? Don't force it. Tap Didn't fit; that's useful.";
export const CLOSE_NOTE = "Close answers help us a lot.";
