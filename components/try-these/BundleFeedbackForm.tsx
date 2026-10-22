'use client';

import { useState, useTransition } from 'react';

import {
  CANDIDATE_LABEL,
  FIT_FAILURE_REASONS,
  type CandidateRef,
} from '@/lib/try-these-feedback';
import {
  submitBundledValidationFeedback,
  type BundleSubmitState,
} from '@/app/try-these/set/[bundleToken]/actions';

/**
 * Consolidated Try These feedback form.
 *
 * ── The flow this encodes ────────────────────────────────────────────────
 *
 * The artist tries HANDSY's two options for a finger and reports on each
 * one INDEPENDENTLY. Both blocks are always present — neither is hidden
 * behind a headline choice, because a headline choice is what forced a
 * single verdict onto a finger and lost the second option's result.
 *
 * Only when both offered options are marked "Did not fit" does the
 * known-good size follow-up appear. That size is corrective ground truth:
 * it carries no verdict and no failure reasons, because "did the size you
 * already know fits, fit?" is not a question worth asking.
 *
 * "Did not try this style" is a style-level control at the top of each
 * shape, not a per-finger option.
 *
 * ── The stuck "Sending…" bug ─────────────────────────────────────────────
 *
 * A previous version flipped a `submitting` flag on click with nothing to
 * turn it off. This calls the action inside useTransition, so `isPending`
 * is true only while the request is genuinely in flight, and the returned
 * state decides what the artist sees.
 */

const MAX_PHOTO_BYTES = 3.5 * 1024 * 1024;

export type BundleFinger = {
  handFinger: string;
  label: string;
  /** The offered options exactly as predicted, in order. */
  options: string[];
};

export type BundleShape = {
  rowToken: string;
  shape: string;
  submitted: boolean;
  fingers: BundleFinger[];
};

export function BundleFeedbackForm({
  bundleToken,
  shapes,
  resultLinkToken,
}: {
  bundleToken: string;
  shapes: BundleShape[];
  resultLinkToken: string | null;
}) {
  const [isPending, startTransition] = useTransition();
  const [state, setState] = useState<BundleSubmitState>({ status: 'idle' });

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isPending || state.status === 'success') return; // no duplicate writes

    const form = e.currentTarget;

    // Fail before sending, not after: a 3-shape bundle can carry 30 photo
    // inputs against a 4.5 MB body limit, and a rejected POST would lose
    // every answer on the page.
    let total = 0;
    let count = 0;
    for (const input of Array.from(form.querySelectorAll<HTMLInputElement>('input[type="file"]'))) {
      for (const file of Array.from(input.files ?? [])) {
        total += file.size;
        count++;
      }
    }
    if (total > MAX_PHOTO_BYTES) {
      setState({
        status: 'error',
        message: `Your ${count} photo${count === 1 ? '' : 's'} total ${(total / 1048576).toFixed(1)} MB, which is too large to send at once (limit ${(MAX_PHOTO_BYTES / 1048576).toFixed(1)} MB). Remove a few and submit again — your written answers are still here.`,
      });
      return;
    }

    const formData = new FormData(form);
    startTransition(async () => {
      const result = await submitBundledValidationFeedback(
        bundleToken,
        { status: 'idle' },
        formData,
      );
      setState(result);
      if (result.status === 'success') window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  if (state.status === 'success') {
    return (
      <div style={{ padding: '1rem 0' }}>
        <h2 style={{ fontSize: '1.4rem' }}>✅ Thank you — feedback sent</h2>
        <p style={{ color: '#9ca3af' }}>
          Saved for {state.savedShapes.length} style
          {state.savedShapes.length === 1 ? '' : 's'}
          {state.skippedShapes.length > 0 &&
            ` (${state.skippedShapes.length} had already been sent earlier and were left unchanged)`}
          .
        </p>
        {resultLinkToken && (
          <p>
            Your fitting list is still available any time at{' '}
            <a href={`/r/${resultLinkToken}`}>this link</a>.
          </p>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit}>
      {state.status === 'error' && (
        <p
          role="alert"
          style={{
            margin: '1rem 0',
            padding: '0.75rem 1rem',
            border: '1px solid #f87171',
            borderRadius: 8,
            color: '#fca5a5',
            fontSize: '0.9rem',
          }}
        >
          {state.message}
        </p>
      )}

      {shapes.map((shape) => (
        <ShapeSection key={shape.rowToken} shape={shape} disabled={isPending} />
      ))}

      <button
        type="submit"
        disabled={isPending}
        style={{
          marginTop: '1.5rem',
          width: '100%',
          padding: '0.9rem',
          background: '#111827',
          color: 'white',
          border: 'none',
          borderRadius: 8,
          fontWeight: 600,
          fontSize: '1rem',
          opacity: isPending ? 0.6 : 1,
          cursor: isPending ? 'wait' : 'pointer',
        }}
      >
        {isPending ? 'Sending…' : 'Submit all feedback'}
      </button>

      <p style={{ fontSize: '0.78rem', color: '#6b7280', marginTop: '0.75rem' }}>
        One send covers every style above. Anything you didn&apos;t try can be left blank.
      </p>
    </form>
  );
}

// ---------------------------------------------------------------------------

function ShapeSection({ shape, disabled }: { shape: BundleShape; disabled: boolean }) {
  const [notTried, setNotTried] = useState(false);

  return (
    <section style={{ marginTop: '2rem' }}>
      <h2
        style={{
          fontSize: '1.15rem',
          borderBottom: '2px solid #374151',
          paddingBottom: '0.35rem',
        }}
      >
        {shape.shape}
        {shape.submitted && (
          <span style={{ color: '#34d399', fontSize: '0.8rem', fontWeight: 400 }}>
            {'  '}✅ already sent
          </span>
        )}
      </h2>

      {shape.submitted ? (
        <p style={{ fontSize: '0.9rem', color: '#9ca3af' }}>
          You&apos;ve already sent feedback for this style — it won&apos;t be changed.
        </p>
      ) : shape.fingers.length === 0 ? (
        <p style={{ fontSize: '0.9rem', color: '#9ca3af' }}>Nothing to try for this style.</p>
      ) : (
        <>
          {/* Style-level, not per finger: an artist skips a whole shape. */}
          <label
            style={{
              display: 'block',
              padding: '0.5rem 0',
              fontSize: '0.95rem',
              color: '#d1d5db',
            }}
          >
            <input
              type="checkbox"
              name={`${shape.rowToken}.styleNotTried`}
              checked={notTried}
              disabled={disabled}
              onChange={(e) => setNotTried(e.target.checked)}
            />{' '}
            I didn&apos;t try this style at all
          </label>

          {notTried ? (
            <p style={{ fontSize: '0.85rem', color: '#9ca3af' }}>
              Noted — we&apos;ll record that this style wasn&apos;t tried and won&apos;t ask
              about its fingers.
            </p>
          ) : (
            shape.fingers.map((finger) => (
              <FingerBlock
                key={finger.handFinger}
                rowToken={shape.rowToken}
                finger={finger}
                disabled={disabled}
              />
            ))
          )}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------

function FingerBlock({
  rowToken,
  finger,
  disabled,
}: {
  rowToken: string;
  finger: BundleFinger;
  disabled: boolean;
}) {
  const prefix = `${rowToken}.${finger.handFinger}`;

  // Verdict per offered option, held here so the known-size follow-up can
  // depend on BOTH having failed.
  const [verdicts, setVerdicts] = useState<Record<CandidateRef, 'fits' | 'no_fit' | ''>>({
    option_1: '',
    option_2: '',
  });

  const offered: { ref: CandidateRef; label: string }[] = finger.options
    .slice(0, 2)
    .map((label, i) => ({ ref: (i === 0 ? 'option_1' : 'option_2') as CandidateRef, label }));

  const assessed = offered.filter((o) => verdicts[o.ref] !== '');
  const anyAssessed = assessed.length > 0;
  // The correction is only asked for when every option they assessed failed
  // AND they assessed all of the ones offered.
  const allFailed =
    assessed.length === offered.length &&
    offered.length > 0 &&
    offered.every((o) => verdicts[o.ref] === 'no_fit');

  return (
    <section
      style={{
        border: '1px solid #374151',
        borderRadius: 8,
        padding: '1rem',
        marginTop: '1rem',
      }}
    >
      <h3 style={{ fontSize: '1.02rem', marginBottom: '0.5rem' }}>{finger.label}</h3>

      {offered.map((o) => (
        <CandidateBlock
          key={o.ref}
          prefix={prefix}
          candidate={o.ref}
          label={o.label}
          verdict={verdicts[o.ref]}
          onVerdict={(v) => setVerdicts((prev) => ({ ...prev, [o.ref]: v }))}
          disabled={disabled}
        />
      ))}

      {allFailed && (
        <div
          style={{
            marginTop: '0.85rem',
            padding: '0.85rem',
            border: '1px solid #b45309',
            background: '#1c1207',
            borderRadius: 6,
          }}
        >
          <p style={{ fontWeight: 600, fontSize: '0.92rem', margin: 0 }}>
            Neither recommendation worked. What size do you normally wear that fits?
          </p>
          <p style={{ fontSize: '0.78rem', color: '#d6a860', margin: '0.2rem 0 0.5rem' }}>
            This is the answer we should have given you — it tells us what to correct.
          </p>
          <input
            type="text"
            name={`${prefix}.knownGoodSize`}
            className="handsy-field"
            placeholder="e.g. Natural - 4"
            disabled={disabled}
            style={{ width: '100%' }}
          />
        </div>
      )}

      {anyAssessed && (
        <>
          <p style={{ ...labelStyle, marginTop: '0.75rem' }}>Notes (optional)</p>
          <textarea
            name={`${prefix}.notes`}
            rows={2}
            className="handsy-field"
            placeholder="Anything you noticed — fit, comfort, shape…"
            disabled={disabled}
            style={{ width: '100%' }}
          />

          <p style={{ ...labelStyle, marginTop: '0.75rem' }}>Photo (optional)</p>
          <input
            type="file"
            name={`${prefix}.photo`}
            accept="image/*"
            capture="environment"
            className="handsy-field"
            disabled={disabled}
            style={{ width: '100%' }}
          />
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------

function CandidateBlock({
  prefix,
  candidate,
  label,
  verdict,
  onVerdict,
  disabled,
}: {
  prefix: string;
  candidate: CandidateRef;
  label: string;
  verdict: 'fits' | 'no_fit' | '';
  onVerdict: (v: 'fits' | 'no_fit') => void;
  disabled: boolean;
}) {
  const key = `${prefix}.${candidate}`;

  return (
    <div
      style={{
        marginTop: '0.75rem',
        padding: '0.75rem',
        border: '1px dashed #4b5563',
        borderRadius: 6,
      }}
    >
      {/* The exact string the artist saw, captured with the verdict. */}
      <input type="hidden" name={`${key}.label`} value={label} />

      <p style={{ ...labelStyle, marginBottom: '0.35rem' }}>
        {CANDIDATE_LABEL[candidate]} — {label}
      </p>

      {(['fits', 'no_fit'] as const).map((v) => (
        <label key={v} style={optionStyle}>
          <input
            type="radio"
            name={`${key}.verdict`}
            value={v}
            disabled={disabled}
            checked={verdict === v}
            onChange={() => onVerdict(v)}
          />{' '}
          {/* Copy only — the stored value stays 'fits' / 'no_fit'. */}
          {v === 'fits' ? 'Fit' : 'Did not fit'}
        </label>
      ))}

      {verdict === 'no_fit' && (
        <div style={{ marginTop: '0.4rem' }}>
          <p style={{ ...labelStyle, fontSize: '0.82rem' }}>
            What was wrong? (choose all that apply)
          </p>
          {FIT_FAILURE_REASONS.map((r) => (
            <label key={r.value} style={optionStyle}>
              <input
                type="checkbox"
                name={`${key}.reasons`}
                value={r.value}
                disabled={disabled}
              />{' '}
              {r.label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

const labelStyle: React.CSSProperties = {
  fontWeight: 600,
  fontSize: '0.9rem',
  marginBottom: '0.25rem',
};

const optionStyle: React.CSSProperties = {
  display: 'block',
  padding: '0.3rem 0',
  fontSize: '0.95rem',
};
