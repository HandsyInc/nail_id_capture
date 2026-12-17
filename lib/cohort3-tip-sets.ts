import data from "./data/cohort3-tip-sets.json";

/**
 * Cohort 3 tip sets (Dec 15, 2026).
 *
 * For each Cohort 3 capture session, the tips each tester is asked to try,
 * per shape and finger, in the order shown (Tip A, Tip B, ...). Built
 * offline from the send lists by validation/cohort3/send_lists/tip_sets.py:
 * where Engine v1.1 and the overlay agree, the agreed size and its planned
 * backup; where they disagree, both, in a random order; plus planned test
 * tips. Which tip is which (v1.1, overlay, backup) is kept only in the
 * validation folder and is never sent to the page.
 *
 * The LockedPrediction is never changed. Sessions not listed here keep the
 * usual locked-size options.
 */
type TipSetsFile = {
  generatedAt: string | null;
  bySession: Record<string, Record<string, Record<string, string[]>>>;
};

const FILE = data as unknown as TipSetsFile;

export function cohort3TipSet(
  captureSessionId: string | null | undefined,
  shape: string,
): Record<string, string[]> {
  if (!captureSessionId) return {};
  return FILE.bySession?.[captureSessionId]?.[shape.toUpperCase()] ?? {};
}
