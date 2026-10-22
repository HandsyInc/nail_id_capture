'use client';

import { useCallback, useState } from 'react';
import { ChordCanvas, type ChordResult } from './ChordCanvas';
import { StageComplete } from './StageComplete';
import { UnusableControl } from './UnusableControl';
import type { UnusableMarks, RestoredMeasurements } from '@/lib/measure/unusable-server';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ImageMeta = {
  imageId:        string;
  hand:           string;
  finger:         string;
  sequenceNumber: number;
  url:            string;
};

type Props = {
  sessionId:  string;
  clientId:   string;
  clientName: string;
  images:     ImageMeta[];
  /** Unusable marks already recorded for this stage, keyed by imageId. */
  initialUnusable?: UnusableMarks;
  /** Measurements already accepted for this stage, keyed by imageId. */
  initialAccepted?: RestoredMeasurements;
};

type AcceptedMap = Record<string, ChordResult>; // keyed by imageId

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const FINGER_ORDER = ['THUMB', 'INDEX', 'MIDDLE', 'RING', 'PINKY'];
const HAND_ORDER   = ['LEFT', 'RIGHT'];

function sortedImages(images: ImageMeta[]): ImageMeta[] {
  return [...images].sort((a, b) => {
    const handDiff = HAND_ORDER.indexOf(a.hand) - HAND_ORDER.indexOf(b.hand);
    if (handDiff !== 0) return handDiff;
    return FINGER_ORDER.indexOf(a.finger) - FINGER_ORDER.indexOf(b.finger);
  });
}

/** Restored values are nullable by design — a field that was never stored
 * renders as an em dash rather than throwing on .toFixed(). */
function fmtMm(v: number | null | undefined, dp = 2): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(dp) : '\u2014';
}

function fingerLabel(img: ImageMeta) {
  return `${img.hand[0]}${img.finger.slice(0, 3)}`;   // e.g. "LIDX", "RMID"
}

// ---------------------------------------------------------------------------
// Status chip
// ---------------------------------------------------------------------------

function StatusChip({ accepted }: { accepted: boolean }) {
  return accepted ? (
    <span
      style={{
        fontSize:   '0.7rem',
        padding:    '0.1rem 0.45rem',
        borderRadius: '999px',
        background: 'rgba(52,211,153,0.15)',
        color:      '#34d399',
        fontWeight: 600,
      }}
    >
      ✓
    </span>
  ) : (
    <span
      style={{
        fontSize:   '0.7rem',
        padding:    '0.1rem 0.45rem',
        borderRadius: '999px',
        background: 'rgba(75,85,99,0.4)',
        color:      '#6b7280',
      }}
    >
      —
    </span>
  );
}

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

export function ChordWorkspace({ sessionId, clientId, clientName, images, initialUnusable = {}, initialAccepted = {} }: Props) {
  // Images the founder judged unmeasurable. No measurement is written for
  // these; they count toward stage completion so one bad photo does not
  // block the remaining nine fingers.
  const [unusable, setUnusable] = useState<UnusableMarks>(initialUnusable);
  // Measurements accepted in an EARLIER session, read back from the
  // GeometryPackage. Display only and never mutated: `accepted` still holds
  // anything measured in this sitting, and always wins.
  const [restored] = useState<RestoredMeasurements>(initialAccepted);
  const sorted   = sortedImages(images);
  const [activeId, setActiveId] = useState<string>(sorted[0]?.imageId ?? '');
  const [accepted, setAccepted] = useState<AcceptedMap>({});

  const activeImage = sorted.find((img) => img.imageId === activeId) ?? sorted[0];

  const handleAccepted = useCallback(
    (imageId: string, result: ChordResult) => {
      setAccepted((prev) => ({ ...prev, [imageId]: result }));
      // Advance to next unaccepted image
      const next = sorted.find(
        (img) => img.imageId !== imageId && !isAccepted(img.imageId),
      );
      if (next) setActiveId(next.imageId);
    },
    [sorted, accepted],
  );

  const isAccepted = (id?: string) => Boolean(id && (accepted[id] || restored[id]));
  const acceptedCount = new Set([
    ...Object.keys(accepted),
    ...Object.keys(restored),
  ]).size;
  const unusableCount = Object.keys(unusable).length;
  const total         = sorted.length;

  return (
    <div
      style={{
        display:   'flex',
        height:    '100vh',
        background: '#111827',
        color:      '#f9fafb',
        fontFamily: 'system-ui, sans-serif',
      }}
    >
      {/* ── Left nav ────────────────────────────────────────────────────── */}
      <aside
        style={{
          width:      '180px',
          flexShrink: 0,
          borderRight: '1px solid #1f2937',
          padding:    '1.25rem 0',
          overflowY:  'auto',
          display:    'flex',
          flexDirection: 'column',
          gap:        '0.25rem',
        }}
      >
        <div
          style={{
            padding:    '0 1rem 0.75rem',
            borderBottom: '1px solid #1f2937',
            fontSize:   '0.75rem',
            color:      '#6b7280',
          }}
        >
          {clientName}
          <br />
          <span style={{ color: '#34d399' }}>{acceptedCount}</span>
          <span style={{ color: '#4b5563' }}>/{total} accepted</span>
        </div>

        {sorted.map((img) => {
          const isActive = img.imageId === activeId;
          const isDone   = isAccepted(img.imageId);
          return (
            <button
              key={img.imageId}
              onClick={() => setActiveId(img.imageId)}
              style={{
                display:        'flex',
                alignItems:     'center',
                gap:            '0.5rem',
                padding:        '0.5rem 1rem',
                background:     isActive ? 'rgba(37,99,235,0.15)' : 'transparent',
                border:         'none',
                borderLeft:     isActive ? '2px solid #2563eb' : '2px solid transparent',
                color:          isActive ? '#93c5fd' : isDone ? '#34d399' : '#9ca3af',
                fontSize:       '0.8rem',
                fontWeight:     isActive ? 600 : 400,
                cursor:         'pointer',
                textAlign:      'left',
                width:          '100%',
              }}
            >
              <StatusChip accepted={isDone} />
              {fingerLabel(img)}
            </button>
          );
        })}
      </aside>

      {/* ── Main canvas area ─────────────────────────────────────────────── */}
      <main
        style={{
          flex:     1,
          padding:  '1.5rem 2rem',
          overflowY: 'auto',
          display:  'flex',
          flexDirection: 'column',
          gap:      '1rem',
        }}
      >
        {/* Header */}
        <div
          style={{
            display:     'flex',
            alignItems:  'baseline',
            gap:         '0.75rem',
            paddingBottom: '0.75rem',
            borderBottom: '1px solid #1f2937',
          }}
        >
          <h1 style={{ margin: 0, fontSize: '1rem', fontWeight: 600 }}>
            Chord Width — {activeImage?.hand} {activeImage?.finger}
          </h1>
          {isAccepted(activeImage?.imageId) && (
            <span style={{ color: '#34d399', fontSize: '0.8rem' }}>
              ✓ accepted · {fmtMm(accepted[activeImage.imageId]?.width_mm ?? restored[activeImage.imageId]?.width_mm)} mm
            </span>
          )}
        </div>

        {/* Instruction (shown when not yet measured) */}
        {!isAccepted(activeImage?.imageId) && (
          <p style={{ margin: 0, color: '#6b7280', fontSize: '0.8rem' }}>
            Click the center of the nail plate. SAM2 will segment and compute chord width.
          </p>
        )}

        {/* Canvas — keyed by imageId so state resets when switching fingers */}
        {activeImage && (
          <ChordCanvas
            key={activeImage.imageId}
            captureImageId={activeImage.imageId}
            sessionId={sessionId}
            imageUrl={activeImage.url}
            onAccepted={(result) => handleAccepted(activeImage.imageId, result)}
          />
        )}

        {/* Accepted summary table */}
        {acceptedCount > 0 && (
          <section style={{ marginTop: '1.5rem' }}>
            <h2 style={{ fontSize: '0.8rem', color: '#6b7280', margin: '0 0 0.5rem' }}>
              Accepted measurements
            </h2>
            <table
              style={{
                borderCollapse: 'collapse',
                fontSize:       '0.8rem',
                width:          '100%',
                maxWidth:       '480px',
              }}
            >
              <thead>
                <tr style={{ color: '#6b7280' }}>
                  <th style={thStyle}>Hand</th>
                  <th style={thStyle}>Finger</th>
                  <th style={thStyle}>Width mm</th>
                  <th style={thStyle}>Length mm</th>
                </tr>
              </thead>
              <tbody>
                {sorted
                  .filter((img) => isAccepted(img.imageId))
                  .map((img) => {
                    const r = accepted[img.imageId];
                    const s = restored[img.imageId];
                    return (
                      <tr key={img.imageId}>
                        <td style={tdStyle}>{img.hand}</td>
                        <td style={tdStyle}>{img.finger}</td>
                        <td style={{ ...tdStyle, color: '#34d399', fontWeight: 600 }}>
                          {fmtMm(r?.width_mm ?? s?.width_mm)}
                        </td>
                        <td style={tdStyle}>{fmtMm(r?.length_mm ?? s?.length_mm)}</td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </section>
        )}
        {activeImage && !isAccepted(activeImage.imageId) && (
          <UnusableControl
            sessionId={sessionId}
            captureImageId={activeImage.imageId}
            stage="chord"
            fingerLabel={`${activeImage.hand} ${activeImage.finger}`}
            marked={unusable[activeImage.imageId] ?? null}
            onChange={(next) =>
              setUnusable((prev) => {
                const copy = { ...prev };
                if (next) copy[activeImage.imageId] = next;
                else delete copy[activeImage.imageId];
                return copy;
              })
            }
          />
        )}

        <StageComplete
          stage="chord"
          sessionId={sessionId}
          clientId={clientId}
          completedCount={acceptedCount + unusableCount}
          totalCount={total}
        />
      </main>
    </div>
  );
}

const thStyle: React.CSSProperties = {
  textAlign:   'left',
  padding:     '0.3rem 0.75rem',
  fontWeight:  500,
  borderBottom: '1px solid #1f2937',
};

const tdStyle: React.CSSProperties = {
  padding:     '0.35rem 0.75rem',
  color:       '#d1d5db',
  borderBottom: '1px solid #1f2937',
};
