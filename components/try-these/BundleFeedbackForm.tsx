'use client';

import { useState, useTransition } from 'react';
import { FeedbackSurvey } from '@/components/try-these/FeedbackSurvey';

import {
  APPLICATION_METHODS,
  CANDIDATE_LABEL,
  CUSTOMIZES_CUTICLE_LABEL,
  FAILURE_REASON_GROUPS,
  FIT_FAILURE_REASONS,
  FIT_LEVELS,
  SIZING_HABITS,
  USUAL_SIZE_CHOICES,
  type CandidateRef,
  type FitLevel,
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

/**
 * Phone photos are often 3–6 MB each, so a single one could exceed the
 * request limit. Every photo is resized in the browser before sending
 * (longest side 1600 px, JPEG) — plenty of detail to see how a tip sits,
 * at roughly a tenth of the size. If a photo can't be decoded here (e.g. an
 * unsupported format), the original is sent and the size check still runs.
 */
const PHOTO_MAX_EDGE = 1600;
const PHOTO_QUALITY = 0.8;

async function shrinkPhoto(file: File): Promise<File> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, PHOTO_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', PHOTO_QUALITY),
    );
    if (!blob || blob.size >= file.size) return file;
    const name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
    return new File([blob], name, { type: 'image/jpeg' });
  } catch {
    return file;
  }
}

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

const styleName = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

/**
 * The wearer's sizes, read-only. Shown after feedback is sent and whenever
 * the link is reopened, so the fitting list never disappears (it used to
 * vanish once every style was submitted).
 */
export function FittingList({
  shapes,
  resultLinkToken,
}: {
  shapes: BundleShape[];
  resultLinkToken: string | null;
}) {
  return (
    <section style={{ marginTop: '1.25rem' }}>
      <h2 style={{ fontSize: '1.15rem' }}>Your fitting list</h2>
      {shapes.map((shape) => (
        <div key={shape.rowToken} style={{ margin: '0.9rem 0' }}>
          <p style={{ fontWeight: 600, margin: '0 0 0.3rem' }}>{shape.shape}</p>
          <table style={{ width: '100%', fontSize: '0.9rem', borderCollapse: 'collapse' }}>
            <tbody>
              {shape.fingers.map((f) => (
                <tr key={f.handFinger} style={{ borderTop: '1px solid #374151' }}>
                  <td style={{ padding: '0.3rem 0.5rem 0.3rem 0', color: '#9ca3af' }}>{f.label}</td>
                  <td style={{ padding: '0.3rem 0' }}>{f.options.join('  ·  ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {resultLinkToken && (
        <p style={{ fontSize: '0.9rem' }}>
          Also available any time at <a href={`/r/${resultLinkToken}`}>this link</a>.
        </p>
      )}
    </section>
  );
}

export function BundleFeedbackForm({
  bundleToken,
  shapes,
  resultLinkToken,
  surveyDone = false,
}: {
  bundleToken: string;
  shapes: BundleShape[];
  resultLinkToken: string | null;
  /** End-of-feedback questions already answered for this link. */
  surveyDone?: boolean;
}) {
  const [isPending, startTransition] = useTransition();
  const [state, setState] = useState<BundleSubmitState>({ status: 'idle' });

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isPending || state.status === 'success') return; // no duplicate writes

    const form = e.currentTarget;
    const formData = new FormData(form);

    startTransition(async () => {
      // Shrink every attached photo first, then check the total. Fail before
      // sending, not after: a rejected POST would lose every answer.
      let total = 0;
      let count = 0;
      for (const [key, value] of Array.from(formData.entries())) {
        if (!(value instanceof File) || value.size === 0) continue;
        const small = await shrinkPhoto(value);
        formData.set(key, small);
        total += small.size;
        count++;
      }
      if (total > MAX_PHOTO_BYTES) {
        setState({
          status: 'error',
          message: `Your ${count} photo${count === 1 ? '' : 's'} total ${(total / 1048576).toFixed(1)} MB, which is too large to send at once (limit ${(MAX_PHOTO_BYTES / 1048576).toFixed(1)} MB). Remove a few and submit again — your written answers are still here.`,
        });
        return;
      }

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
        {state.openShapes.length > 0 && (
          <p style={{ color: '#fbbf24' }}>
            Still open: {state.openShapes.map(styleName).join(', ')}. Come back to this same link to add
            {state.openShapes.length === 1 ? ' it' : ' them'} once you&apos;ve tried
            {state.openShapes.length === 1 ? ' it' : ' them'}.
          </p>
        )}
        {state.openShapes.length === 0 && (
          <FeedbackSurvey bundleToken={bundleToken} alreadyAnswered={surveyDone} />
        )}
        <FittingList shapes={shapes} resultLinkToken={resultLinkToken} />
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

      <HaveReady shapes={shapes} />

      <RatingKey />

      {shapes.map((shape) => (
        <ShapeSection key={shape.rowToken} shape={shape} disabled={isPending} />
      ))}

      <SizingHabitQuestion disabled={isPending} />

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
  const [verdicts, setVerdicts] = useState<Record<CandidateRef, FitLevel | ''>>({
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
            This is the answer we should have given you — it tells us what to correct. If two
            sizes both work for you, pick both.
          </p>
          <SizePair name={`${prefix}.knownGoodSize`} disabled={disabled} />
        </div>
      )}

      {anyAssessed && !allFailed && (
        <>
          <p style={{ ...labelStyle, marginTop: '0.75rem' }}>
            Your usual size for this finger (optional)
          </p>
          <p style={hintStyle}>
            If you already wear this brand and shape, which size do you normally use on this
            finger? If two sizes both work for you, pick both. This tells us whether we matched
            the size you already trust, or found a different one that also works.
          </p>
          <SizePair name={`${prefix}.usualSize`} disabled={disabled} />
        </>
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
          <p style={hintStyle}>If a size didn&apos;t fit, one photo from the side helps us see why.</p>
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
  verdict: FitLevel | '';
  onVerdict: (v: FitLevel) => void;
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

      {FIT_LEVELS.map((lv) => (
        <label key={lv.value} style={optionStyle}>
          <input
            type="radio"
            name={`${key}.verdict`}
            value={lv.value}
            disabled={disabled}
            checked={verdict === lv.value}
            onChange={() => onVerdict(lv.value)}
          />{' '}
          {lv.label}
        </label>
      ))}

      {(verdict === 'no_fit' || verdict === 'close') && (
        <div style={{ marginTop: '0.4rem' }}>
          <p style={{ ...labelStyle, fontSize: '0.82rem' }}>
            {verdict === 'close'
              ? "What wasn't quite right? (optional, choose all that apply)"
              : 'What was wrong? (choose all that apply)'}
          </p>
          {FAILURE_REASON_GROUPS.map((g) => (
            <div key={g.key} style={{ marginTop: '0.45rem' }}>
              {g.key !== 'other' && (
                <p style={{ fontSize: '0.8rem', fontWeight: 600, margin: '0.2rem 0 0', color: '#d1d5db' }}>
                  {g.title}
                  {g.subtitle && (
                    <span style={{ fontWeight: 400, color: '#9ca3af' }}> ({g.subtitle})</span>
                  )}
                </p>
              )}
              {FIT_FAILURE_REASONS.filter((r) => r.group === g.key).map((r) => (
                <label key={r.value} style={optionStyle}>
                  <input
                    type="checkbox"
                    name={`${key}.reasons`}
                    value={r.value}
                    disabled={disabled}
                  />{' '}
                  <strong style={{ fontWeight: 500 }}>{r.label}</strong>
                  {r.hint && <span style={{ color: '#9ca3af' }}>: {r.hint}</span>}
                </label>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function RatingKey() {
  return (
    <section
      style={{
        border: '1px solid #374151',
        borderRadius: 8,
        padding: '0.9rem 1rem',
        margin: '1rem 0 0',
      }}
    >
      <p style={{ fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>
        How did each size sit on your nail?
      </p>
      <ul style={{ fontSize: '0.85rem', color: '#9ca3af', margin: '0.4rem 0', paddingLeft: '1.1rem' }}>
        {FIT_LEVELS.map((lv) => (
          <li key={lv.value}>
            <strong style={{ color: '#d1d5db' }}>{lv.label}:</strong> {lv.hint}
          </li>
        ))}
      </ul>
      <p style={{ fontSize: '0.8rem', color: '#9ca3af', margin: 0, fontStyle: 'italic' }}>
        &ldquo;Close&rdquo; answers are some of the most useful ones we get. They show us
        exactly where the line between two sizes is.
      </p>
    </section>
  );
}

/**
 * "Have these ready" — the exact tip lines this person's sizes use, worked
 * out from the options on their own link (e.g. "Natural 5" in Almond →
 * "Aprés Natural Almond Medium"). Cohort 1 is Aprés medium only.
 */
function HaveReady({ shapes }: { shapes: BundleShape[] }) {
  const lines: string[] = [];
  for (const sh of shapes) {
    if (sh.submitted) continue;
    for (const c of ['Natural', 'Sculpted']) {
      const used = sh.fingers.some((f) => f.options.some((o) => o.startsWith(`${c} `)));
      const line = `Aprés ${c} ${sh.shape} Medium`;
      if (used && !lines.includes(line)) lines.push(line);
    }
  }
  if (lines.length === 0) return null;
  return (
    <section
      style={{
        border: '1px solid #374151',
        borderRadius: 8,
        padding: '0.9rem 1rem',
        margin: '1rem 0 0',
      }}
    >
      <p style={{ fontWeight: 600, fontSize: '0.9rem', margin: 0 }}>Have these tips ready</p>
      <p style={{ fontSize: '0.85rem', color: '#9ca3af', margin: '0.2rem 0 0.4rem' }}>
        Your sizes below use these shapes and lengths:
      </p>
      <ul style={{ fontSize: '0.85rem', color: '#d1d5db', margin: 0, paddingLeft: '1.1rem' }}>
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </section>
  );
}

/** One or two sizes from the product ladder. Second appears on request. */
function SizePair({ name, disabled }: { name: string; disabled: boolean }) {
  const [second, setSecond] = useState(false);
  const select = (n: string, placeholder: string) => (
    <select
      name={n}
      defaultValue=""
      disabled={disabled}
      className="handsy-field"
      style={{ width: '100%', marginTop: '0.3rem' }}
    >
      <option value="">{placeholder}</option>
      {USUAL_SIZE_CHOICES.map((c) => (
        <option key={c} value={c}>
          {c}
        </option>
      ))}
    </select>
  );
  return (
    <div>
      {select(`${name}1`, 'Choose a size')}
      {second ? (
        select(`${name}2`, 'Choose a second size')
      ) : (
        <button
          type="button"
          onClick={() => setSecond(true)}
          disabled={disabled}
          style={{
            marginTop: '0.4rem',
            background: 'none',
            border: 'none',
            color: '#93c5fd',
            padding: 0,
            fontSize: '0.85rem',
            cursor: 'pointer',
          }}
        >
          + add a second size
        </button>
      )}
    </div>
  );
}

function SizingHabitQuestion({ disabled }: { disabled: boolean }) {
  const [choice, setChoice] = useState('');
  const [method, setMethod] = useState('');
  return (
    <section
      style={{
        marginTop: '2rem',
        border: '1px solid #374151',
        borderRadius: 8,
        padding: '1rem',
      }}
    >
      <h2 style={{ fontSize: '1.05rem', margin: '0 0 0.4rem' }}>
        Last questions about how you usually wear press-ons
      </h2>
      <p style={{ fontSize: '0.85rem', color: '#9ca3af', margin: '0 0 0.75rem' }}>
        Everyone has their own way of getting a set to fit. Knowing yours helps us read your
        answers above correctly. If you usually size up and file, a size that looks &ldquo;too
        small&rdquo; to you may still match your nail exactly. It isn&apos;t a wrong answer,
        it&apos;s just how you work.
      </p>
      <p style={labelStyle}>When you pick a size for yourself, you usually:</p>
      {SIZING_HABITS.map((h) => (
        <label key={h.value} style={optionStyle}>
          <input
            type="radio"
            name="__wearer.sizingHabit"
            value={h.value}
            disabled={disabled}
            checked={choice === h.value}
            onChange={() => setChoice(h.value)}
          />{' '}
          {h.label}
        </label>
      ))}
      {choice === 'other' && (
        <input
          type="text"
          name="__wearer.sizingHabitOther"
          className="handsy-field"
          placeholder="Tell us how you usually size"
          disabled={disabled}
          style={{ width: '100%', marginTop: '0.3rem' }}
        />
      )}
      <label style={{ ...optionStyle, marginTop: '0.4rem' }}>
        <input type="checkbox" name="__wearer.customizesCuticle" disabled={disabled} />{' '}
        {CUSTOMIZES_CUTICLE_LABEL}
      </label>

      <p style={{ ...labelStyle, marginTop: '1rem' }}>How do you usually apply them?</p>
      {APPLICATION_METHODS.map((m) => (
        <label key={m.value} style={optionStyle}>
          <input
            type="radio"
            name="__wearer.applicationMethod"
            value={m.value}
            disabled={disabled}
            checked={method === m.value}
            onChange={() => setMethod(m.value)}
          />{' '}
          {m.label}
        </label>
      ))}
      {method === 'other' && (
        <input
          type="text"
          name="__wearer.applicationMethodOther"
          className="handsy-field"
          placeholder="Tell us how you usually apply them"
          disabled={disabled}
          style={{ width: '100%', marginTop: '0.3rem' }}
        />
      )}
    </section>
  );
}

const hintStyle: React.CSSProperties = {
  fontSize: '0.78rem',
  color: '#9ca3af',
  margin: '0 0 0.25rem',
};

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
