import data from "./data/close-call-alternates.json";

/**
 * Close-call second sizes (Oct 2026, Cohort 1).
 *
 * For a finger whose locked size would change if its measured width were off
 * by a realistic wobble (±deltaMm), the Try These page shows that neighbouring
 * size as Option 2 beside the locked size. Participants try both from their
 * own blank-tip stock, so it costs them nothing, and the result tells us
 * which side of the size boundary the finger really sits on.
 *
 * The LockedPrediction is never changed: Option 1 is always the locked size.
 * The alternates are computed offline by validation/close-call-alternates.js
 * (which runs the unmodified frozen engine locally) and stored here, keyed by
 * LockedPrediction id → HAND_FINGER → option label (e.g. "Natural 4").
 * An empty map means no second sizes are shown anywhere.
 */
type AlternatesFile = {
  generatedAt: string | null;
  deltaMm: number;
  byLockedPrediction: Record<string, Record<string, string>>;
};

const FILE = data as unknown as AlternatesFile;

export function closeCallAlternates(lockedPredictionId: string): Record<string, string> {
  return FILE.byLockedPrediction?.[lockedPredictionId] ?? {};
}
