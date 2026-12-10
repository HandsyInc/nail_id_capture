'use client';

import { useState, useTransition } from 'react';
import { submitFeedbackSurvey, type SurveyState } from '@/app/try-these/set/[bundleToken]/survey-action';

/** End-of-fit-feedback questions (agreed Dec 10, 2026). Shown once every style has feedback. */

const CONFIDENCE: [string, string][] = [
  ['all_ten', 'All ten nails fitting correctly the first time'],
  ['second_size', 'A second size offered when a nail falls between two sizes'],
  ['my_brands', 'HANDSY working with the nail tip brands, shapes and lengths I use most'],
  ['clients_alone', 'My clients being able to complete the photo capture independently'],
  ['fast_turnaround', 'Fast turnaround from photo capture to sizing recommendations'],
  ['proven_results', 'Proven results from other artists using HANDSY with real clients'],
  ['other', 'Other'],
];
const PRO_INTEREST: [string, string][] = [
  ['increased', 'Increased'],
  ['not_changed', 'Not changed'],
  ['decreased', 'Decreased'],
];
const SHARE: [string, string][] = [
  ['yes_name', 'Yes, with my name'],
  ['yes_anonymous', 'Yes, but anonymously'],
  ['no', 'No'],
];

const box: React.CSSProperties = { border: '1px solid #374151', borderRadius: 8, padding: '0.9rem 1rem', margin: '0.9rem 0' };
const q: React.CSSProperties = { fontWeight: 600, margin: '0 0 0.5rem' };
const opt: React.CSSProperties = { display: 'flex', gap: '0.6rem', alignItems: 'flex-start', margin: '0.35rem 0' };

export function FeedbackSurvey({ bundleToken, alreadyAnswered }: { bundleToken: string; alreadyAnswered: boolean }) {
  const [confidence, setConfidence] = useState<string[]>([]);
  const [confidenceOther, setConfidenceOther] = useState('');
  const [proInterest, setProInterest] = useState<string | null>(null);
  const [likelyAfter, setLikelyAfter] = useState<number | null>(null);
  const [share, setShare] = useState<string | null>(null);
  const [state, setState] = useState<SurveyState>({ status: alreadyAnswered ? 'saved' : 'idle' });
  const [isPending, startTransition] = useTransition();

  if (state.status === 'saved') {
    return (
      <section style={box}>
        <p style={{ margin: 0 }}>Thank you for answering our last few questions!</p>
      </section>
    );
  }

  function toggleConfidence(v: string) {
    setConfidence((cur) => (cur.includes(v) ? cur.filter((c) => c !== v) : cur.length >= 2 ? cur : [...cur, v]));
  }

  return (
    <section style={{ marginTop: '1.5rem' }}>
      <h2 style={{ fontSize: '1.15rem' }}>A few last questions</h2>

      <div style={box}>
        <p style={q}>What would you most need to see to feel confident using HANDSY at launch? <span style={{ fontWeight: 400, color: '#9ca3af' }}>(check up to two)</span></p>
        {CONFIDENCE.map(([v, label]) => (
          <label key={v} style={opt}>
            <input type="checkbox" checked={confidence.includes(v)} onChange={() => toggleConfidence(v)}
              disabled={!confidence.includes(v) && confidence.length >= 2} />
            <span>{label}</span>
          </label>
        ))}
        {confidence.includes('other') && (
          <input value={confidenceOther} onChange={(e) => setConfidenceOther(e.target.value)} maxLength={300}
            placeholder="Tell us what" style={{ width: '100%', padding: '0.5rem', marginTop: '0.4rem' }} />
        )}
      </div>

      <div style={box}>
        <p style={q}>Has taking part in this testing round increased, decreased or not changed your interest in becoming a HandsyFIT Pro member when it launches?</p>
        {PRO_INTEREST.map(([v, label]) => (
          <label key={v} style={opt}>
            <input type="radio" name="proInterest" checked={proInterest === v} onChange={() => setProInterest(v)} />
            <span>{label}</span>
          </label>
        ))}
      </div>

      <div style={box}>
        <p style={q}>Now that you&apos;ve seen your results, and knowing that HANDSY is still in testing and will keep improving before it launches, how likely are you to use it with your clients?</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '0.5rem' }}>
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
            <button key={n} type="button" onClick={() => setLikelyAfter(n)}
              style={{ padding: '0.7rem 0', borderRadius: 8, fontWeight: 600, fontSize: '1rem',
                border: `1px solid ${likelyAfter === n ? '#2563eb' : '#4b5563'}`,
                background: likelyAfter === n ? '#2563eb' : 'transparent', color: likelyAfter === n ? '#fff' : 'inherit' }}>
              {n}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', color: '#9ca3af', marginTop: '0.4rem' }}>
          <span>1 = not likely</span><span>10 = definitely</span>
        </div>
      </div>

      <div style={box}>
        <p style={q}>May we share your feedback publicly?</p>
        {SHARE.map(([v, label]) => (
          <label key={v} style={opt}>
            <input type="radio" name="share" checked={share === v} onChange={() => setShare(v)} />
            <span>{label}</span>
          </label>
        ))}
      </div>

      {state.status === 'error' && <p role="alert" style={{ color: '#f87171' }}>{state.message}</p>}

      <button type="button" disabled={isPending || likelyAfter === null}
        onClick={() => startTransition(async () => {
          setState(await submitFeedbackSurvey(bundleToken, { confidence, confidenceOther, proInterest, likelyAfter, share }));
        })}
        style={{ width: '100%', padding: '0.8rem', borderRadius: 10, border: 0, background: '#2563eb', color: '#fff', fontWeight: 600, fontSize: '1rem', opacity: isPending || likelyAfter === null ? 0.45 : 1 }}>
        {isPending ? 'Sending…' : 'Send my answers'}
      </button>
    </section>
  );
}
