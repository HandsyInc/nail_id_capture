/**
 * canonicalKeys / LMM_FLAG propagation verification.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/canonical-keys.test.ts
 *
 * The frozen engine keys its LMM_FLAG data-quality dict by its OWN finger ids
 * (e.g. ALEXA_L_PINKY). The app injects the approved snapshot under different,
 * app-specific keys, so those lookups miss unless a canonicalKeys map carries
 * the flag across. run_engine.py has always accepted that map; until this
 * change nothing supplied it, so any run of one of the six embedded
 * participants silently skipped a check the frozen engine does apply.
 *
 * Four things must hold:
 *   A. Id construction matches the frozen engine's format exactly — including
 *      MIDDLE -> MID, the only non-literal mapping and the only one that can
 *      be got wrong without it looking wrong.
 *   B. The TS constants agree with run_engine.py's own dicts. Parsed from the
 *      Python source, so drift between the two fails here rather than quietly
 *      disabling the flag at runtime.
 *   C. An unmapped client yields undefined — the pre-existing behaviour, which
 *      must not change for ordinary participants.
 *   D. The wiring is real: runEngineForCurrentSnapshot actually passes
 *      canonicalKeys, and the mapping is never inferred from a client name.
 *
 * Pure — no database, no network, does not read or execute the frozen engine.
 */

import { readFileSync } from 'fs';
import path from 'path';

import {
  FINGER_SUFFIX,
  HAND_PREFIX,
  EMBEDDED_PARTICIPANT_BY_CLIENT_ID,
  canonicalKeysFor,
  embeddedParticipantName,
  engineCanonicalFingerId,
  isEmbeddedParticipant,
} from '@/lib/engine-embedded-participants';
import { HAND_FINGERS } from '@/lib/canonical-geometry';

let failures = 0;
let checks = 0;

function ok(label: string, condition: boolean, detail = ''): void {
  checks++;
  if (condition) console.log(`  [PASS] ${label}${detail ? `  ${detail}` : ''}`);
  else {
    failures++;
    console.error(`  [FAIL] ${label}${detail ? `  ${detail}` : ''}`);
  }
}

const REPO_ROOT = path.resolve(__dirname, '..');

// ── A. Id construction matches the frozen engine's format ────────────────────

console.log('\nA. Canonical finger id construction');

ok(
  'LEFT_PINKY -> ALEXA_L_PINKY',
  engineCanonicalFingerId('ALEXA', 'LEFT_PINKY') === 'ALEXA_L_PINKY',
  engineCanonicalFingerId('ALEXA', 'LEFT_PINKY'),
);
ok(
  'RIGHT_THUMB -> LILY_R_THUMB',
  engineCanonicalFingerId('LILY', 'RIGHT_THUMB') === 'LILY_R_THUMB',
  engineCanonicalFingerId('LILY', 'RIGHT_THUMB'),
);

// MIDDLE -> MID is the one mapping that is not a literal pass-through. Get it
// wrong and the id still LOOKS plausible (ALEXA_L_MIDDLE), so nothing would
// surface at runtime — the flag would simply never be found.
ok(
  'LEFT_MIDDLE -> ALEXA_L_MID (not L_MIDDLE)',
  engineCanonicalFingerId('ALEXA', 'LEFT_MIDDLE') === 'ALEXA_L_MID',
  engineCanonicalFingerId('ALEXA', 'LEFT_MIDDLE'),
);
ok(
  'RIGHT_MIDDLE -> ALEXA_R_MID',
  engineCanonicalFingerId('ALEXA', 'RIGHT_MIDDLE') === 'ALEXA_R_MID',
);

let threw = false;
try {
  engineCanonicalFingerId('ALEXA', 'NOT_A_FINGER');
} catch {
  threw = true;
}
ok('a malformed HAND_FINGER throws rather than building a bad id', threw);

// ── B. Parity with run_engine.py ─────────────────────────────────────────────

console.log('\nB. Parity with engine-runner/run_engine.py');

const runnerSrc = readFileSync(
  path.join(REPO_ROOT, 'engine-runner', 'run_engine.py'),
  'utf8',
);

/** Pull a `NAME = { "K": "V", ... }` dict literal out of the Python source. */
function pythonDict(name: string): Record<string, string> {
  const match = runnerSrc.match(new RegExp(`${name}\\s*=\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`Could not find ${name} in run_engine.py`);
  const out: Record<string, string> = {};
  for (const [, k, v] of match[1].matchAll(/"([A-Z_]+)"\s*:\s*"([A-Z_]+)"/g)) {
    out[k] = v;
  }
  return out;
}

const pyHandPrefix = pythonDict('HAND_PREFIX');
const pyFingerSuffix = pythonDict('FINGER_SUFFIX');

ok(
  'HAND_PREFIX matches run_engine.py',
  JSON.stringify(pyHandPrefix) === JSON.stringify(HAND_PREFIX),
  `py=${JSON.stringify(pyHandPrefix)} ts=${JSON.stringify(HAND_PREFIX)}`,
);
ok(
  'FINGER_SUFFIX matches run_engine.py',
  JSON.stringify(pyFingerSuffix) === JSON.stringify(FINGER_SUFFIX),
  `py=${JSON.stringify(pyFingerSuffix)} ts=${JSON.stringify(FINGER_SUFFIX)}`,
);

// Reproduce run_engine.py's engine_finger_key() for every finger and confirm
// the TS builder agrees on all ten.
const mismatches = HAND_FINGERS.filter((hf) => {
  const [hand, finger] = hf.split('_', 2);
  const expected = `ALEXA_${pyHandPrefix[hand]}_${pyFingerSuffix[finger]}`;
  return engineCanonicalFingerId('ALEXA', hf) !== expected;
});
ok(
  'all ten fingers agree with the Python key builder',
  mismatches.length === 0,
  mismatches.join(', '),
);

// ── C. Unmapped clients are unaffected ───────────────────────────────────────

console.log('\nC. Unmapped clients keep the previous behaviour');

ok(
  'an unmapped client id yields undefined',
  canonicalKeysFor('cml0000000000notaclient') === undefined,
);
ok(
  'isEmbeddedParticipant is false for an unmapped client',
  isEmbeddedParticipant('cml0000000000notaclient') === false,
);
ok(
  'embeddedParticipantName is null for an unmapped client',
  embeddedParticipantName('cml0000000000notaclient') === null,
);

// The shipped map is empty by design: no client is claimed to be an embedded
// participant until a founder declares it. If this ever fails, someone added
// an entry — which is fine, but it should be a reviewed, deliberate diff.
ok(
  'the shipped mapping is empty until a founder declares an entry',
  Object.keys(EMBEDDED_PARTICIPANT_BY_CLIENT_ID).length === 0,
  `${Object.keys(EMBEDDED_PARTICIPANT_BY_CLIENT_ID).length} entries`,
);

// ── C2. A mapped client produces a complete, correct map ─────────────────────

console.log('\nC2. A declared embedded participant');

// Exercise the real lookup by temporarily declaring one, rather than testing a
// reimplementation of it.
const TEST_ID = 'cmrtestclientid000000000';
EMBEDDED_PARTICIPANT_BY_CLIENT_ID[TEST_ID] = 'ALEXA';
try {
  const keys = canonicalKeysFor(TEST_ID);
  ok('a mapped client yields a map', keys !== undefined);
  ok('the map covers all ten fingers', Object.keys(keys ?? {}).length === 10);
  ok(
    'every id is prefixed with the declared participant',
    Object.values(keys ?? {}).every((v) => v.startsWith('ALEXA_')),
  );
  ok(
    'every key is a valid HAND_FINGER',
    Object.keys(keys ?? {}).every((k) => HAND_FINGERS.includes(k)),
  );
  ok('LEFT_MIDDLE maps to ALEXA_L_MID', keys?.LEFT_MIDDLE === 'ALEXA_L_MID');
  ok('RIGHT_PINKY maps to ALEXA_R_PINKY', keys?.RIGHT_PINKY === 'ALEXA_R_PINKY');
  ok('ids are unique across the ten fingers', new Set(Object.values(keys ?? {})).size === 10);
  ok('isEmbeddedParticipant is true once declared', isEmbeddedParticipant(TEST_ID));
  ok('embeddedParticipantName returns the declared name', embeddedParticipantName(TEST_ID) === 'ALEXA');
} finally {
  delete EMBEDDED_PARTICIPANT_BY_CLIENT_ID[TEST_ID];
}

ok(
  'the temporary declaration was cleaned up',
  Object.keys(EMBEDDED_PARTICIPANT_BY_CLIENT_ID).length === 0,
);

// ── D. The wiring is real ────────────────────────────────────────────────────

console.log('\nD. Wiring into the engine invocation');

const actionsSrc = readFileSync(
  path.join(REPO_ROOT, 'app', 'clients', '[id]', 'geometry', 'actions.ts'),
  'utf8',
);

ok(
  'geometry/actions.ts imports canonicalKeysFor',
  /import\s*\{[^}]*canonicalKeysFor[^}]*\}\s*from\s*["']@\/lib\/engine-embedded-participants["']/.test(
    actionsSrc,
  ),
);
ok(
  'it computes canonicalKeys from the client id',
  /canonicalKeysFor\(\s*client\.id\s*\)/.test(actionsSrc),
);

// The call must actually receive the map. Matching the argument inside the
// runFrozenEngine(...) call specifically — not merely somewhere in the file —
// is the whole point: the bug was that the value existed as a parameter but
// was never passed.
const callMatch = actionsSrc.match(/runFrozenEngine\(([\s\S]*?)\);/);
ok('runFrozenEngine is called', callMatch !== null);
ok(
  'canonicalKeys is passed to runFrozenEngine',
  Boolean(callMatch && /\bcanonicalKeys\b/.test(callMatch[1])),
  callMatch ? callMatch[1].replace(/\s+/g, ' ').trim().slice(0, 100) : '',
);

// canonicalKeys is the 5th positional parameter — confirm nothing was dropped
// or reordered ahead of it.
if (callMatch) {
  const args = callMatch[1]
    .split(',')
    .map((a) => a.trim())
    .filter(Boolean);
  ok(
    'canonicalKeys is the 5th argument',
    args.length === 5 && /^canonicalKeys$/.test(args[4]),
    args.join(' | '),
  );
}

// The mapping must never be inferred from a name — that would reintroduce the
// exact silent-wrong-value failure this change closes.
const mappingSrc = readFileSync(
  path.join(REPO_ROOT, 'lib', 'engine-embedded-participants.ts'),
  'utf8',
);
const mappingCode = mappingSrc
  .replace(/\/\*\*[\s\S]*?\*\//g, '') // block comments
  .replace(/\/\/.*$/gm, ''); // line comments

ok(
  'the mapping module never reads a client name',
  !/\bclient\.name\b|\.name\b/.test(mappingCode),
);
ok(
  'the mapping module does not touch the database',
  !/prisma/i.test(mappingCode),
);

// run_engine.py must still treat an unflagged id as a no-op, so an
// over-complete map cannot invent a flag the frozen engine would not apply.
ok(
  'run_engine.py only applies a flag present in the frozen LMM_FLAG',
  /if\s+canonical_id\s+and\s+canonical_id\s+in\s+engine\.LMM_FLAG:/.test(runnerSrc),
);
ok(
  'run_engine.py still injects under app-specific keys, not the frozen ids',
  /engine\.HUMAN\[fid\]\s*=/.test(runnerSrc) &&
    /def engine_finger_key\(participant_key: str/.test(runnerSrc),
);

console.log(
  `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
);
process.exit(failures === 0 ? 0 : 1);
