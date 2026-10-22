/**
 * Stuck-submit and option-attribution regression checks.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/feedback-submit-state.test.ts
 *
 * Two failures this locks down:
 *
 *   A. The button that never came back. The first version set a `submitting`
 *      flag on click, and the server action neither returned anything nor
 *      revalidated, so success and failure looked identical — a permanent
 *      "Sending…" over data that had in fact been written.
 *
 *   B. Unattributed failures. The original record kept one verdict per
 *      finger, so "neither option fit" lost which option failed and why. A
 *      failure reason with no size attached is not evidence.
 *
 * Sections C and D exercise the real normaliser against real record shapes,
 * so legacy feedback is provably still readable.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  CANDIDATE_REFS,
  FIT_FAILURE_REASONS,
  STYLE_META_KEY,
  bothOptionsFailed,
  isStyleNotTried,
  normalizeFingerFeedback,
  reasonLabel,
  summariseFinger,
} from '@/lib/try-these-feedback';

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

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), 'utf8');

const ACTION = 'app/try-these/set/[bundleToken]/actions.ts';
const FORM = 'components/try-these/BundleFeedbackForm.tsx';

// ---------------------------------------------------------------------------
console.log('\nA. Submit can never hang on "Sending…"');
// ---------------------------------------------------------------------------

{
  const action = read(ACTION);
  const form = read(FORM);

  ok(
    'action returns a result instead of throwing on expected failures',
    action.includes('BundleSubmitState') &&
      action.includes('status: "error"') &&
      action.includes('status: "success"'),
  );
  ok(
    'unexpected errors are caught and returned, not left unhandled',
    /catch \(error\)[\s\S]*status: "error"/.test(action),
  );
  ok('success path revalidates the page', action.includes('revalidatePath(`/try-these/set/'));

  ok(
    'pending state comes from useTransition, not a manual flag',
    form.includes('useTransition') && form.includes('isPending'),
  );
  ok(
    '"Sending…" is bound to isPending only',
    /isPending \? 'Sending…' : 'Submit all feedback'/.test(form),
  );
  ok(
    'no manual submitting flag that could get stuck',
    !form.includes('setSubmitting(true)'),
  );
  ok('success screen renders only on a success result', form.includes("state.status === 'success'"));
  ok('error message renders on an error result', form.includes("state.status === 'error'"));
  ok(
    'button re-enables after failure (disabled tracks isPending)',
    form.includes('disabled={isPending}'),
  );
  ok(
    'duplicate submits are blocked while in flight and after success',
    form.includes("if (isPending || state.status === 'success') return;"),
  );

  // Server-side idempotence — the guarantee that matters if the client
  // guard is ever bypassed by a double POST.
  ok(
    'already-submitted rows are skipped server-side',
    action.includes('if (row.status === "SUBMITTED")'),
  );
  ok(
    'a fully submitted bundle is refused',
    action.includes('rows.every((r) => r.status === "SUBMITTED")'),
  );
}

// ---------------------------------------------------------------------------
console.log('\nB. Failure reasons are attributed to a named candidate');
// ---------------------------------------------------------------------------

{
  const action = read(ACTION);
  const form = read(FORM);

  ok(
    'verdicts are read per candidate from the field name',
    action.includes('`${prefix}.${candidate}.verdict`'),
  );
  ok(
    'reasons are read per candidate',
    action.includes('`${prefix}.${candidate}.reasons`'),
  );
  ok(
    'reasons are multi-select (getAll, not get)',
    action.includes('.getAll(`${prefix}.${candidate}.reasons`)'),
  );
  ok(
    'the candidate comes from the field name, never a headline answer',
    action.includes('evaluations.push({') && action.includes('candidate,'),
  );
  ok(
    'the exact option label is captured at submit time',
    action.includes('`${prefix}.${candidate}.label`') && form.includes('type="hidden"'),
  );
  ok(
    'both offered options are always assessable, not gated behind a choice',
    form.includes('offered.map((o) =>') && form.includes('CandidateBlock'),
  );
  ok(
    // Oct 22 2026: reasons are stored for "close" and "no_fit", never for "fits".
    'reasons are only stored when the tip did not fit well',
    action.includes('fitLevel !== "fits"'),
  );
  ok('unknown reason codes are rejected', action.includes('VALID_REASONS.has'));

  // The correction: known-good size is NOT a candidate.
  ok(
    'known_size is not a candidate ref',
    !(CANDIDATE_REFS as readonly string[]).includes('known_size') &&
      CANDIDATE_REFS.length === 2,
  );
  ok(
    'the known-size field is only revealed when both options failed',
    form.includes('allFailed &&') && form.includes('Neither recommendation worked'),
  );
  ok(
    'the server refuses a known size unless both options failed',
    action.includes('const bothFailed =') && action.includes('bothFailed ? sizePair(formData, `${prefix}.knownGoodSize`)'),
  );
  ok(
    'the known size carries no verdict and no reasons',
    !action.includes('knownGoodSize.verdict') && !action.includes('knownGoodSize.reasons'),
  );
  ok(
    'the prompt names it as the correction, not a third option',
    form.includes('What size do you normally wear that fits?'),
  );
}

// ---------------------------------------------------------------------------
console.log('\nB2. "Did not try this style" is style-level');
// ---------------------------------------------------------------------------

{
  const action = read(ACTION);
  const form = read(FORM);

  ok(
    'the control is rendered once per shape, not per finger',
    form.includes('.styleNotTried') && form.includes("I didn&apos;t try this style at all"),
  );
  ok(
    'it lives in the shape section, not the finger block',
    form.indexOf('.styleNotTried') < form.indexOf('function FingerBlock'),
  );
  ok(
    'the server stores it once per row under the reserved key',
    action.includes('[STYLE_META_KEY]: {\n          notTried: styleNotTried,'),
  );
  ok(
    'a skipped style records no per-finger answers',
    action.includes('if (!styleNotTried) {'),
  );
  ok(
    'the reserved key is not a HAND_FINGER, so finger loops ignore it',
    STYLE_META_KEY.startsWith('__'),
  );
  ok(
    'isStyleNotTried reads it back',
    isStyleNotTried({ [STYLE_META_KEY]: { notTried: true } }) === true &&
      isStyleNotTried({ [STYLE_META_KEY]: { notTried: false } }) === false &&
      isStyleNotTried({}) === false,
  );
}

// ---------------------------------------------------------------------------
console.log('\nC. Vocabulary matches the founder direction');
// ---------------------------------------------------------------------------

{
  const values = FIT_FAILURE_REASONS.map((r) => r.value);
  const labels = FIT_FAILURE_REASONS.map((r) => r.label);

  ok('Too narrow replaces "too tight"', labels.includes('Too narrow') && !values.includes('too_tight' as never));
  // Oct 22 2026 (April Kim): apex_too_high is labelled "Arches too high" under Apex; "Too curved" now names the C-curve reason (pinches_sides).
  ok('Arches too high (apex_too_high) replaces "too curved"', labels.includes('Arches too high') && values.includes('apex_too_high' as never) && !values.includes('too_curved' as never));
  ok('Lifted at sidewall is gone', !values.includes('lifted_at_sidewall' as never));
  ok('Cuticle mismatch added', values.includes('cuticle_mismatch' as never));
  ok('Tapers too early added', values.includes('tapers_too_early' as never));
  ok('Too wide and Too flat retained', values.includes('too_wide' as never) && values.includes('too_flat' as never));
  ok('"fits" is not a failure reason', !values.includes('fits' as never));

}

// ---------------------------------------------------------------------------
console.log('\nD. Normaliser: new records and legacy records both read');
// ---------------------------------------------------------------------------

{
  // Current shape — both options tried, neither fitted, different reasons,
  // and the artist told us the size that actually works.
  const modern = normalizeFingerFeedback({
    evaluations: [
      { candidate: 'option_1', label: 'Natural M', fits: false, failureReasons: ['too_narrow'] },
      {
        candidate: 'option_2',
        label: 'Sculpted L',
        fits: false,
        failureReasons: ['tapers_too_early', 'cuticle_mismatch'],
      },
    ],
    knownGoodSize: 'Natural 4',
    notes: 'both lifted by day two',
    photoKey: 'try-these-feedback/try_x/LEFT_THUMB.jpg',
  });

  ok('modern record parses', modern !== null);
  ok('both offered options preserved', modern!.evaluations.length === 2);
  ok(
    'each failure keeps its own option and reasons',
    modern!.evaluations[0].label === 'Natural M' &&
      modern!.evaluations[0].failureReasons[0] === 'too_narrow' &&
      modern!.evaluations[1].label === 'Sculpted L' &&
      modern!.evaluations[1].failureReasons.length === 2,
  );
  ok('bothOptionsFailed detects the total miss', bothOptionsFailed(modern!) === true);
  ok(
    'the known-good size is corrective ground truth, not a candidate',
    modern!.knownGoodSize === 'Natural 4' &&
      modern!.evaluations.every((e) => e.candidate !== ('known_size' as never)),
  );
  ok(
    'summary pairs the miss with the correction',
    summariseFinger(modern!) === 'Neither fit — wears Natural 4',
    summariseFinger(modern!),
  );

  // A total miss with no correction offered is reported honestly.
  const missNoSize = normalizeFingerFeedback({
    evaluations: [
      { candidate: 'option_1', label: 'Natural M', fits: false, failureReasons: ['too_wide'] },
      { candidate: 'option_2', label: 'Natural L', fits: false, failureReasons: ['too_wide'] },
    ],
    knownGoodSize: null,
    notes: null,
    photoKey: null,
  });
  ok(
    'a miss without a known size says so',
    summariseFinger(missNoSize!) === 'Neither fit — no known size given',
  );

  // One option fitting is not a miss, so no correction is expected.
  const oneFitted = normalizeFingerFeedback({
    evaluations: [
      { candidate: 'option_1', label: 'Natural M', fits: true, failureReasons: [] },
      { candidate: 'option_2', label: 'Natural L', fits: false, failureReasons: ['too_wide'] },
    ],
    knownGoodSize: null,
    notes: null,
    photoKey: null,
  });
  ok('a partial hit is not a total miss', bothOptionsFailed(oneFitted!) === false);
  ok('summary names the option that fitted', summariseFinger(oneFitted!) === 'Natural M fit');

  // Tolerance for the short-lived shape that treated a known size as a
  // candidate: it must surface as the correction, never as a failed option.
  const intermediate = normalizeFingerFeedback({
    participation: 'known_size',
    knownSizeWorn: 'Natural 4',
    evaluations: [
      { candidate: 'known_size', label: 'known size', fits: true, failureReasons: [] },
    ],
    notes: null,
    photoKey: null,
  });
  ok(
    'an intermediate known-size candidate is lifted out of the evaluations',
    intermediate!.evaluations.length === 0 && intermediate!.knownGoodSize === 'Natural 4',
  );

  // LEGACY record — must still read, unmodified.
  const legacyFit = normalizeFingerFeedback({
    selectedOption: 'Natural M',
    fitResult: 'fits',
    notes: 'good',
    photoKey: null,
  });
  ok('legacy fitted record parses', legacyFit !== null);
  ok('legacy fit becomes one attributed evaluation', legacyFit!.evaluations.length === 1);
  ok('legacy option label preserved', legacyFit!.evaluations[0].label === 'Natural M');
  ok('legacy fit reads as fitted', legacyFit!.evaluations[0].fits === true);

  const legacyMiss = normalizeFingerFeedback({
    selectedOption: 'Sculpted S',
    fitResult: 'too_tight',
    notes: null,
    photoKey: null,
  });
  ok('legacy failure parses', legacyMiss !== null);
  ok(
    'retired code is preserved verbatim, not rewritten',
    legacyMiss!.evaluations[0].failureReasons[0] === 'too_tight',
  );
  ok(
    'retired code still displays meaningfully',
    reasonLabel('too_tight').includes('Too narrow'),
  );
  ok('retired lifted_at_sidewall still displays', reasonLabel('lifted_at_sidewall').length > 0);
  ok('unknown code falls back to itself', reasonLabel('zzz_unknown') === 'zzz_unknown');

  ok('empty input returns null', normalizeFingerFeedback(null) === null);
  ok('garbage input returns null', normalizeFingerFeedback({ nonsense: 1 }) === null);
}

// ---------------------------------------------------------------------------
console.log('\nE. Founder review and single-style links');
// ---------------------------------------------------------------------------

{
  const review = read('app/clients/[id]/feedback/page.tsx');
  ok('review normalises every record', review.includes('normalizeFingerFeedback'));
  ok('review shows the candidate worn', review.includes('Size / option worn'));
  ok('review shows fit per candidate', review.includes('fitLevelLabel(levelOf(ev))'));
  ok('review shows all reasons', review.includes('ev.failureReasons.map'));
  ok('review still shows notes and photo', review.includes('FeedbackPhoto') && review.includes('feedback.notes'));
  ok('review still shows shape and finger', review.includes('engineShapeLabel') && review.includes('handFinger.replace'));

  const locked = read('app/clients/[id]/locked-predictions/page.tsx');
  ok(
    'single-style controls are behind a collapsed section',
    locked.includes('Single-style feedback (optional)') && locked.includes('<details'),
  );
  ok('combined link remains the primary action', locked.includes('generateCombinedFeedbackLink'));
  ok('single-style action still wired', locked.includes('generateValidationFeedbackLink'));

  const single = read('app/try-these/[token]/actions.ts');
  ok('single-style submit path untouched', single.includes('submitValidationFeedback'));
  ok(
    'single-style photo key format unchanged',
    single.includes('`try-these-feedback/${token}/${hf}.jpg`'),
  );
}

console.log(
  `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
);
process.exit(failures === 0 ? 0 : 1);
