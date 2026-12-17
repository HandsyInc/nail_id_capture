import { HAND_FINGERS } from "./canonical-geometry";
import type { EngineFingerResult } from "./engine-runner";

export const FIT_RESULTS = [
  { value: "fits", label: "Fits" },
  { value: "too_tight", label: "Too tight" },
  { value: "too_wide", label: "Too wide" },
  { value: "too_curved", label: "Too curved" },
  { value: "too_flat", label: "Too flat" },
  { value: "lifted_at_sidewall", label: "Lifted at sidewall" },
  { value: "other", label: "Other" },
] as const;

/**
 * Neutral, participant-facing transform of one LockedPrediction.results
 * finger entry. Never surfaces engine reason codes, scores, or "HANDSY
 * chose this" language — just what to physically try, or why there's
 * nothing to try yet.
 */
export type TryTheseFingerStatus =
  | { kind: "excluded" }
  | { kind: "needs_review" }
  | { kind: "options"; options: string[] };

export type TryTheseFinger = {
  handFinger: string;
  label: string; // "Left Thumb"
  status: TryTheseFingerStatus;
};

function fingerLabel(hf: string): string {
  const [hand, finger] = hf.split("_");
  const cap = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();
  return `${cap(hand)} ${cap(finger)}`;
}

/** results[hf] as stored — either the excluded marker or a full
 * predict_finger_shape() output (optionally carrying tied_candidates). */
type RawFingerResult =
  | { excluded: true; reason: string }
  | (EngineFingerResult & { excluded?: false });

export function buildTryTheseFinger(
  hf: string,
  raw: RawFingerResult | undefined,
  /** Optional close-call second size (lib/close-call-alternates.ts). Shown as
   * Option 2 only beside a single locked size; never replaces it. */
  alternate?: string,
  /** Optional Cohort 3 tip set (lib/cohort3-tip-sets.ts): replaces the
   * options shown for this finger, in order. */
  tipSet?: string[],
): TryTheseFinger {
  const label = fingerLabel(hf);

  if (!raw || (raw as any).excluded) {
    return { handFinger: hf, label, status: { kind: "excluded" } };
  }

  if (tipSet) {
    // A Cohort 3 tip set decides this finger outright. An empty set means the
    // finger is not on the form this round (it waits for the second capture).
    return tipSet.length > 0
      ? { handFinger: hf, label, status: { kind: "options", options: [...tipSet] } }
      : { handFinger: hf, label, status: { kind: "excluded" } };
  }

  const r = raw as EngineFingerResult;

  if (r.reason_code === "MEASUREMENT_TIE" && r.tied_candidates) {
    return {
      handFinger: hf,
      label,
      status: {
        kind: "options",
        options: [
          `${r.tied_candidates.Natural.construction} ${r.tied_candidates.Natural.size}`,
          `${r.tied_candidates.Sculpted.construction} ${r.tied_candidates.Sculpted.size}`,
        ],
      },
    };
  }

  if (r.recommendation === "ARTIST_CONFIRM" || !r.recommended_size) {
    // DATA_QUALITY_FLAG / NO_VIABLE_PATHWAY / any other hold with no size to
    // offer — nothing to physically try yet; needs a founder call, not a
    // participant trial. Never expose the reason_code/detail itself.
    return { handFinger: hf, label, status: { kind: "needs_review" } };
  }

  const locked = `${r.recommendation} ${r.recommended_size}`;
  return {
    handFinger: hf,
    label,
    status: {
      kind: "options",
      options: alternate && alternate !== locked ? [locked, alternate] : [locked],
    },
  };
}

export type TryTheseSheet = {
  participantLabel: string;
  shape: "Almond" | "Coffin" | "Stiletto";
  left: TryTheseFinger[];
  right: TryTheseFinger[];
  hasTie: boolean;
  hasExcluded: boolean;
  hasNeedsReview: boolean;
};

export function buildTryTheseSheet(
  participantLabel: string,
  shape: "Almond" | "Coffin" | "Stiletto",
  results: Record<string, RawFingerResult>,
  alternates: Record<string, string> = {},
  tipSets: Record<string, string[]> = {}
): TryTheseSheet {
  const fingers = HAND_FINGERS.map((hf) =>
    buildTryTheseFinger(hf, results[hf], alternates[hf], tipSets[hf]),
  );
  const left = fingers.filter((f) => f.handFinger.startsWith("LEFT_"));
  const right = fingers.filter((f) => f.handFinger.startsWith("RIGHT_"));

  return {
    participantLabel,
    shape,
    left,
    right,
    hasTie: fingers.some((f) => f.status.kind === "options" && f.status.options.length === 2),
    hasExcluded: fingers.some((f) => f.status.kind === "excluded"),
    hasNeedsReview: fingers.some((f) => f.status.kind === "needs_review"),
  };
}

/**
 * Participant-facing fit instructions shown on the durable result page.
 * Deliberately plain and physical — how to try the listed options and what
 * to look for. Contains no engine vocabulary (no reason codes, margins,
 * bands, or "HANDSY chose this"), and never references measurements, the
 * geometry snapshot, or any founder tooling.
 */
export const FIT_INSTRUCTIONS: { heading: string; body: string }[] = [
  {
    heading: "Start with bare, clean nails",
    body: "Try these on natural nails with no product on them. Anything already on the nail changes how a size sits.",
  },
  {
    heading: "Work one finger at a time",
    body: "Find the finger in the list below and try the option shown for it. The list is per finger — sizes are not the same across a hand, and the two hands are listed separately.",
  },
  {
    heading: "Check the sidewalls, not just the width",
    body: "Rest the size on the nail without glue. It should meet both sidewalls without pressing into the skin and without leaving a visible gap on either side.",
  },
  {
    heading: "Where a finger lists more than one tip",
    body: "Try each one on the same finger, one after the other, and rate each. It's fine if more than one fits: that tells us both sizes work for you.",
  },
  {
    heading: "If nothing on the list fits",
    body: "Don't force a size or file it down to fit. Note it and mention it in your feedback — that is useful information, not a failed fitting.",
  },
];

function fingerRow(f: TryTheseFinger): string {
  const short = f.label.split(" ")[1]; // "Left Thumb" -> "Thumb"
  switch (f.status.kind) {
    case "excluded":
      return `| ${short} | *Not included this round* |`;
    case "needs_review":
      return `| ${short} | *Check with your fitter* |`;
    case "options":
      return `| ${short} | ${f.status.options.join(" **or** ")} |`;
  }
}

export function renderTryTheseMarkdown(sheet: TryTheseSheet): string {
  const lines: string[] = [];
  lines.push(`# Try These — ${sheet.participantLabel}, ${sheet.shape}`);
  lines.push("");
  if (sheet.hasTie) {
    lines.push(
      "A few nails on this list have two options — a left/right pair to try side by side. Whichever sits better wins."
    );
    lines.push("");
  }
  lines.push("## Left Hand");
  lines.push("");
  lines.push("| Finger | Try |");
  lines.push("|---|---|");
  for (const f of sheet.left) lines.push(fingerRow(f));
  lines.push("");
  lines.push("## Right Hand");
  lines.push("");
  lines.push("| Finger | Try |");
  lines.push("|---|---|");
  for (const f of sheet.right) lines.push(fingerRow(f));
  if (sheet.hasExcluded || sheet.hasNeedsReview) {
    lines.push("");
    if (sheet.hasExcluded) lines.push("_Not included this round: a finger your fitter already set aside._");
    if (sheet.hasNeedsReview) lines.push("_Check with your fitter: a finger without a clear option yet._");
  }
  lines.push("");
  return lines.join("\n");
}
