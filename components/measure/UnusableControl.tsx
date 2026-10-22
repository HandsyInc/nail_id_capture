'use client';

import { useState } from 'react';

import {
  UNUSABLE_REASONS,
  type UnusableReason,
  type UnusableStage,
} from '@/lib/measure/unusable';

/**
 * "Mark this image unusable" — the escape hatch from having to produce a
 * measurement for an image that cannot honestly be measured.
 *
 * Writes no measurement. It posts to /api/measure/unusable, which records
 * the reason beside (never inside) the stage's measurements, and lets the
 * founder move on to the remaining fingers.
 *
 * Collapsed to a single quiet link until used, because on a good capture it
 * should never be touched — and a prominent reject button next to an accept
 * button is how the wrong one gets pressed.
 */
export function UnusableControl({
  sessionId,
  captureImageId,
  stage,
  fingerLabel,
  marked,
  onChange,
}: {
  sessionId: string;
  captureImageId: string;
  stage: UnusableStage;
  fingerLabel: string;
  /** Current mark for this image, if any. */
  marked: { reason: UnusableReason; note: string | null } | null;
  onChange: (next: { reason: UnusableReason; note: string | null } | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<UnusableReason>('WRONG_FINGER');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function post(clear: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/measure/unusable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          captureImageId,
          sessionId,
          stage,
          reason,
          note: note.trim() || null,
          clear,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error ?? `Request failed (${res.status})`);
      }
      onChange(clear ? null : { reason, note: note.trim() || null });
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  if (marked) {
    const label =
      UNUSABLE_REASONS.find((r) => r.value === marked.reason)?.label ?? marked.reason;
    return (
      <div
        style={{
          marginTop: '0.75rem',
          padding: '0.6rem 0.8rem',
          border: '1px solid #b45309',
          background: '#2b1a02',
          borderRadius: 8,
          fontSize: '0.85rem',
          color: '#fbbf24',
        }}
      >
        <strong>Marked unusable</strong> — {label}
        {marked.note ? <span style={{ color: '#d1d5db' }}> · {marked.note}</span> : null}
        <div style={{ marginTop: '0.4rem', color: '#9ca3af', fontSize: '0.78rem' }}>
          No measurement was recorded. Request a replacement photo from the client page.
        </div>
        <button
          type="button"
          onClick={() => post(true)}
          disabled={busy}
          style={{
            marginTop: '0.5rem',
            padding: '0.3rem 0.6rem',
            background: 'transparent',
            color: '#fbbf24',
            border: '1px solid #b45309',
            borderRadius: 6,
            cursor: busy ? 'wait' : 'pointer',
            fontSize: '0.78rem',
          }}
        >
          {busy ? 'Undoing…' : 'Undo — this image is usable'}
        </button>
        {error ? (
          <div style={{ marginTop: '0.4rem', color: '#fca5a5', fontSize: '0.78rem' }}>{error}</div>
        ) : null}
      </div>
    );
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        style={{
          marginTop: '0.75rem',
          padding: 0,
          background: 'none',
          border: 'none',
          color: '#9ca3af',
          textDecoration: 'underline',
          cursor: 'pointer',
          fontSize: '0.8rem',
        }}
      >
        Can&apos;t measure this image?
      </button>
    );
  }

  return (
    <div
      style={{
        marginTop: '0.75rem',
        padding: '0.75rem',
        border: '1px solid #4b5563',
        borderRadius: 8,
        fontSize: '0.85rem',
      }}
    >
      <div style={{ marginBottom: '0.5rem', color: '#e5e7eb' }}>
        Mark <strong>{fingerLabel}</strong> unusable for this stage
      </div>

      <label style={{ display: 'block', marginBottom: '0.5rem' }}>
        <span style={{ display: 'block', color: '#9ca3af', fontSize: '0.78rem' }}>Reason</span>
        <select
          value={reason}
          onChange={(e) => setReason(e.target.value as UnusableReason)}
          className="handsy-field"
          style={{ width: '100%' }}
        >
          {UNUSABLE_REASONS.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </label>

      <label style={{ display: 'block', marginBottom: '0.6rem' }}>
        <span style={{ display: 'block', color: '#9ca3af', fontSize: '0.78rem' }}>
          Note (optional)
        </span>
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="e.g. photographed thumb instead of index"
          className="handsy-field"
          style={{ width: '100%' }}
        />
      </label>

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => post(false)}
          disabled={busy}
          style={{
            padding: '0.4rem 0.8rem',
            background: '#b45309',
            color: 'white',
            border: 'none',
            borderRadius: 6,
            cursor: busy ? 'wait' : 'pointer',
            fontWeight: 600,
          }}
        >
          {busy ? 'Saving…' : 'Mark unusable'}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          disabled={busy}
          style={{
            padding: '0.4rem 0.8rem',
            background: 'transparent',
            color: '#9ca3af',
            border: '1px solid #4b5563',
            borderRadius: 6,
            cursor: 'pointer',
          }}
        >
          Cancel
        </button>
      </div>

      {error ? (
        <div style={{ marginTop: '0.5rem', color: '#fca5a5', fontSize: '0.78rem' }}>{error}</div>
      ) : null}
    </div>
  );
}
