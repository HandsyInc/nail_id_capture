/**
 * Links a pilot Client to a participant already embedded in the frozen engine.
 *
 * ── Why this file exists ─────────────────────────────────────────────────
 *
 * The frozen engine ships with six participants baked into its own `HUMAN`
 * dict, and — critically — a separate `LMM_FLAG` dict of data-quality flags
 * keyed by those participants' own finger ids (e.g. `ALEXA_L_PINKY`).
 *
 * When the app runs the engine it injects the approved snapshot under
 * app-specific keys (`HANDSY_<clientId>_L_PINKY`) so results are provably
 * driven by the injected data rather than a silent fallback to the embedded
 * snapshot. That is the right default — but it means `LMM_FLAG` lookups miss,
 * because the flag is keyed by the frozen file's id, not ours.
 *
 * For a genuinely new participant that is correct: they have no flag. For one
 * of the six embedded people it is NOT correct — the frozen engine applies a
 * check to that real finger that our injected run would silently skip, and the
 * two can disagree. `run_engine.py` has always accepted a `canonicalKeys` map
 * to carry the flag across; nothing ever supplied it.
 *
 * ── Why a hand-maintained constant and not name matching ─────────────────
 *
 * Matching on `Client.name` would reintroduce exactly the failure mode this
 * fixes: a quiet, unreviewable guess that changes engine output. "Alexa",
 * "Alexa T", "alexa (retest)" and a genuinely different Alexa are
 * indistinguishable to a string match, and getting it wrong in either
 * direction corrupts a locked prediction.
 *
 * So the link is declared explicitly, by client id, in version control. It
 * shows up in a diff, it is reviewable, and an unmapped client simply gets no
 * canonical keys — the previous behaviour, unchanged.
 *
 * Engine runs are local-only for beta (see lib/engine-runner.ts), so a
 * compiled-in constant is sufficient; there is no case where a non-founder
 * needs to edit this at runtime.
 *
 * ── How to add an entry ──────────────────────────────────────────────────
 *
 * 1. Confirm the person really is one of the frozen engine's own participants.
 *    The authoritative list is `engine.PARTS` in the frozen file — do not
 *    infer it from a name that merely looks familiar.
 * 2. Find the pilot Client id (the cuid in the /clients/<id> URL).
 * 3. Add one line below. Leave a comment saying how the identity was
 *    confirmed.
 *
 *     "cmr8a7jt90001ka8zh3f43lbg": "ALEXA",  // confirmed via …
 *
 * Getting this WRONG is worse than leaving it empty: a wrong mapping applies
 * another person's data-quality flag to this person's fingers. When in doubt,
 * leave the client out.
 */

import { HAND_FINGERS } from "./canonical-geometry";

/**
 * Prisma HAND_FINGER key -> the frozen engine's own id components.
 *
 * These MUST stay identical to `HAND_PREFIX` / `FINGER_SUFFIX` in
 * engine-runner/run_engine.py — the ids they build have to match the frozen
 * file's `LMM_FLAG` keys exactly or the lookup silently misses, which is the
 * bug this whole module exists to close. `scripts/canonical-keys.test.ts`
 * parses run_engine.py and asserts the two agree, so drift fails a test
 * rather than quietly disabling the flag.
 *
 * MIDDLE -> MID is the only non-trivial mapping; the rest are literal.
 */
export const HAND_PREFIX: Record<string, string> = {
  LEFT: "L",
  RIGHT: "R",
};

export const FINGER_SUFFIX: Record<string, string> = {
  THUMB: "THUMB",
  INDEX: "INDEX",
  MIDDLE: "MID",
  RING: "RING",
  PINKY: "PINKY",
};

/**
 * Client id -> the frozen engine's participant name (its `PARTS` entry).
 *
 * Deliberately empty. Populate only for clients confirmed to BE one of the
 * frozen engine's embedded participants. Every other client needs no entry
 * and is unaffected.
 */
export const EMBEDDED_PARTICIPANT_BY_CLIENT_ID: Record<string, string> = {
  // "<client cuid>": "ALEXA",
};

/**
 * Builds the frozen engine's own finger id for one HAND_FINGER.
 *
 *   ("ALEXA", "LEFT_PINKY") -> "ALEXA_L_PINKY"
 *
 * Exported for the parity test; callers normally want canonicalKeysFor().
 */
export function engineCanonicalFingerId(part: string, handFinger: string): string {
  const [hand, finger] = handFinger.split("_", 2);
  const prefix = HAND_PREFIX[hand];
  const suffix = FINGER_SUFFIX[finger];
  if (!prefix || !suffix) {
    throw new Error(`Not a HAND_FINGER key: ${handFinger}`);
  }
  return `${part}_${prefix}_${suffix}`;
}

/**
 * The HAND_FINGER -> frozen-engine-finger-id map for one client, or undefined
 * when this client is not one of the embedded participants.
 *
 * `undefined` is the common case and is passed straight through to
 * run_engine.py, which treats it as a no-op — identical to the behaviour
 * before this module existed.
 *
 * All ten fingers are mapped regardless of exclusion: run_engine.py only
 * consults the map for fingers it is actually running, and only when the id
 * is present in the frozen file's own LMM_FLAG. An id that is not flagged is
 * ignored, so an over-complete map cannot introduce a flag that the frozen
 * engine would not itself apply.
 */
export function canonicalKeysFor(clientId: string): Record<string, string> | undefined {
  const part = EMBEDDED_PARTICIPANT_BY_CLIENT_ID[clientId];
  if (!part) return undefined;

  const out: Record<string, string> = {};
  for (const hf of HAND_FINGERS) {
    out[hf] = engineCanonicalFingerId(part, hf);
  }
  return out;
}

/** True when this client is declared as one of the frozen engine's own
 * participants — surfaced in the locked-predictions UI so a founder can see
 * that LMM_FLAG propagation is in force for this run. */
export function isEmbeddedParticipant(clientId: string): boolean {
  return Boolean(EMBEDDED_PARTICIPANT_BY_CLIENT_ID[clientId]);
}

/** The declared engine participant name for this client, or null. */
export function embeddedParticipantName(clientId: string): string | null {
  return EMBEDDED_PARTICIPANT_BY_CLIENT_ID[clientId] ?? null;
}
