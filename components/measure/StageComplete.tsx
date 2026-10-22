'use client';

import Link from 'next/link';

import {
  STAGE_LABEL,
  TOTAL_FINGERS,
  nextStepAfter,
  type MeasurementStage,
} from '@/lib/measure/readiness';

/**
 * End-of-stage completion banner.
 *
 * Every measurement workspace previously just stopped after the last save:
 * no completion state, no handoff, and — for transverse and longitudinal —
 * no way to have arrived except by typing the URL. This renders once all
 * fingers are accepted and offers exactly one primary action.
 *
 * Purely presentational. It reads counts the workspace already tracks and
 * writes nothing.
 */
export function StageComplete({
  stage,
  sessionId,
  clientId,
  completedCount,
  totalCount = TOTAL_FINGERS,
  note,
}: {
  stage: MeasurementStage;
  sessionId: string;
  clientId: string;
  completedCount: number;
  totalCount?: number;
  /** Optional extra line, e.g. an unsaved-changes warning from W(z). */
  note?: string;
}) {
  if (completedCount < totalCount) return null;

  const next = nextStepAfter(stage, sessionId, clientId);

  return (
    <div
      style={{
        marginTop: '1rem',
        padding: '1rem 1.25rem',
        border: '1px solid #065f46',
        background: '#022c22',
        borderRadius: 10,
        display: 'flex',
        alignItems: 'center',
        gap: '1rem',
        flexWrap: 'wrap',
      }}
    >
      <div style={{ minWidth: 0, flex: '1 1 260px' }}>
        <div style={{ color: '#34d399', fontWeight: 700, fontSize: '0.95rem' }}>
          ✓ {STAGE_LABEL[stage]} complete — {completedCount}/{totalCount} fingers
        </div>
        <div style={{ color: '#9ca3af', fontSize: '0.8rem', marginTop: '0.2rem' }}>
          {next.detail}
        </div>
        {note && (
          <div style={{ color: '#fbbf24', fontSize: '0.8rem', marginTop: '0.3rem' }}>
            {note}
          </div>
        )}
      </div>

      <Link
        href={next.href}
        style={{
          display: 'inline-block',
          padding: '0.6rem 1.1rem',
          background: '#059669',
          color: 'white',
          borderRadius: 8,
          textDecoration: 'none',
          fontWeight: 600,
          fontSize: '0.875rem',
          whiteSpace: 'nowrap',
        }}
      >
        {next.label}
      </Link>
    </div>
  );
}
