/**
 * Grouping and verdict logic for feedback-link status.
 *
 * Extracted from the reporting script so it can be tested. The first
 * version of that script asked "does this CLIENT have any submitted row?"
 * and answered "yes" because an unrelated single-style link had been
 * submitted weeks earlier — reporting a combined bundle as successful when
 * all three of its rows were still PENDING.
 *
 * A verdict about one link must be computed from that link's own rows and
 * nothing else. That is what this enforces.
 */

export type FeedbackRowLike = {
  token: string;
  bundleToken: string | null;
  shape: string;
  status: string;
  submittedAt: Date | null;
  fingerCount: number;
};

export type LinkGroup = {
  /** bundleToken for a combined link; the row's own token for a single-style one. */
  key: string;
  kind: "combined" | "single";
  rows: FeedbackRowLike[];
  submittedRows: number;
  pendingRows: number;
  /** Rows that are SUBMITTED and actually carry per-finger answers. */
  rowsWithAnswers: number;
  verdict: "not_submitted" | "partial" | "submitted_empty" | "submitted";
};

/**
 * Group rows into the links a founder actually sent.
 *
 * Combined rows group by bundleToken. Single-style rows are their own group
 * — they are separate links and must never be folded in with a bundle, which
 * is precisely the conflation that produced the false positive.
 */
export function groupFeedbackRows(rows: FeedbackRowLike[]): LinkGroup[] {
  const groups = new Map<string, LinkGroup>();

  for (const row of rows) {
    const combined = row.bundleToken !== null;
    const key = combined ? row.bundleToken! : row.token;

    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        kind: combined ? "combined" : "single",
        rows: [],
        submittedRows: 0,
        pendingRows: 0,
        rowsWithAnswers: 0,
        verdict: "not_submitted",
      };
      groups.set(key, group);
    }

    group.rows.push(row);
    if (row.status === "SUBMITTED") {
      group.submittedRows++;
      if (row.fingerCount > 0) group.rowsWithAnswers++;
    } else {
      group.pendingRows++;
    }
  }

  for (const group of groups.values()) {
    group.verdict = verdictFor(group);
  }

  return [...groups.values()];
}

/**
 * A link counts as submitted only when EVERY row in it is submitted.
 *
 * "submitted_empty" is called out separately rather than folded into
 * success: rows can be marked SUBMITTED with no per-finger answers (the
 * artist saw the style and reported nothing), and that is a materially
 * different outcome from feedback actually arriving.
 */
function verdictFor(group: LinkGroup): LinkGroup["verdict"] {
  if (group.submittedRows === 0) return "not_submitted";
  if (group.pendingRows > 0) return "partial";
  return group.rowsWithAnswers > 0 ? "submitted" : "submitted_empty";
}

export function verdictLine(group: LinkGroup): string {
  switch (group.verdict) {
    case "not_submitted":
      return `NOT SUBMITTED — all ${group.rows.length} row(s) still PENDING. Nothing was written by this link.`;
    case "partial":
      return `PARTIAL — ${group.submittedRows} of ${group.rows.length} row(s) submitted. A retry will fill in only the ${group.pendingRows} still pending; submitted rows are never overwritten.`;
    case "submitted_empty":
      return `SUBMITTED, NO ANSWERS — every row is marked submitted but none carries per-finger feedback.`;
    case "submitted":
      return `SUBMITTED — all ${group.rows.length} row(s) saved, ${group.rowsWithAnswers} carrying per-finger answers.`;
  }
}
