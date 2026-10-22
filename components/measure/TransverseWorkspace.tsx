'use client';

import { useCallback, useState } from 'react';
import { TransverseCanvas, type ICResult } from './TransverseCanvas';
import { StageComplete } from './StageComplete';
import { UnusableControl } from './UnusableControl';
import type { UnusableMarks, RestoredMeasurements } from '@/lib/measure/unusable-server';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type TransverseImageMeta = {
  imageId:        string;
  hand:           string;
  finger:         string;
  sequenceNumber: number;
  url:            string;
  /**
   * Chord width in mm from the accepted top-down measurement for this
   * hand + finger. Null when no top-down measurement exists yet.
   * Used by TransverseCanvas to compute mm-space IC values.
   */
  widthMm:        number | null;
};

type Props = {
  sessionId:  string;
  clientId:   string;
  clientName: string;
  images:     TransverseImageMeta[];
  /** Unusable marks already recorded for this stage, keyed by imageId. */
  initialUnusable?: UnusableMarks;
  /** Measurements already accepted for this stage, keyed by imageId. */
  initialAccepted?: RestoredMeasurements;
};

type AcceptedMap = Record<string, ICResult>;  // keyed by imageId

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

const FINGER_ORDER = ['THUMB', 'INDEX', 'MIDDLE', 'RING', 'PINKY'];
const HAND_ORDER   = ['LEFT',  'RIGHT'];

/** Restored values are nullable by design — a field that was never stored
 * renders as an em dash rather than throwing on .toFixed(). */
function fmtNum(v: number | null | undefined, dp = 2): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(dp) : '\u2014';
}

function sortedImages(images: TransverseImageMeta[]): TransverseImageMeta[] {
  return [...images].sort((a, b) => {
    const hd = HAND_ORDER.indexOf(a.hand)   - HAND_ORDER.indexOf(b.hand);
    if (hd !== 0) return hd;
    return FINGER_ORDER.indexOf(a.finger) - FINGER_ORDER.indexOf(b.finger);
  });
}

function shortLabel(img: TransverseImageMeta) {
  return `${img.hand[0]}${img.finger.slice(0, 3)}`;   // e.g. LIDX, RMID
}

function fullLabel(img: TransverseImageMeta) {
  return `${img.hand} ${img.finger}`;
}

// ---------------------------------------------------------------------------
// Status chip
// ---------------------------------------------------------------------------

function StatusChip({ accepted }: { accepted: boolean }) {
  return accepted ? (
    <span style={{ fontSize: '0.7rem', padding: '0.1rem 0.45rem', borderRadius: '999px', background: 'rgba(52,211,153,0.15)', color: '#34d399', fontWeight: 600 }}>✓</span>
  ) : (
    <span style={{ fontSize: '0.7rem', padding: '0.1rem 0.45rem', borderRadius: '999px', background: 'rgba(75,85,99,0.4)', color: '#6b7280' }}>—</span>
  );
}

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

export function TransverseWorkspace({ sessionId, clientId, clientName, images, initialUnusable = {}, initialAccepted = {} }: Props) {
  // Images the founder judged unmeasurable. No measurement is written for
  // these; they count toward stage completion so one bad photo does not
  // block the remaining nine fingers.
  const [unusable, setUnusable] = useState<UnusableMarks>(initialUnusable);
  // Accepted in an EARLIER session, read back for display. Never mutated;
  // `accepted` holds this sitting's work and always wins.
  const [restored] = useState<RestoredMeasurements>(initialAccepted);
  const sorted  = sortedImages(images);
  const [activeId, setActiveId] = useState(sorted[0]?.imageId ?? '');
  const [accepted, setAccepted] = useState<AcceptedMap>({});

  const activeImage = sorted.find(img => img.imageId === activeId) ?? sorted[0];

  const handleAccepted = useCallback(
    (imageId: string, result: ICResult) => {
      setAccepted(prev => ({ ...prev, [imageId]: result }));
      const next = sorted.find(img => img.imageId !== imageId && !isAccepted(img.imageId));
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
    <div style={{ display: 'flex', height: '100vh', background: '#111827', color: '#f9fafb', fontFamily: 'system-ui, sans-serif' }}>

      {/* ── Left nav ────────────────────────────────────────────────────── */}
      <aside style={{ width: '180px', flexShrink: 0, borderRight: '1px solid #1f2937', padding: '1.25rem 0', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
        <div style={{ padding: '0 1rem 0.75rem', borderBottom: '1px solid #1f2937', fontSize: '0.75rem', color: '#6b7280' }}>
          {clientName}<br />
          <span style={{ color: '#34d399' }}>{acceptedCount}</span>
          <span style={{ color: '#4b5563' }}>/{total} accepted</span>
        </div>

        {sorted.map(img => {
          const isActive = img.imageId === activeId;
          const isDone   = isAccepted(img.imageId);
          return (
            <button
              key={img.imageId}
              onClick={() => setActiveId(img.imageId)}
              style={{
                display: 'flex', alignItems: 'center', gap: '0.5rem',
                padding: '0.5rem 1rem',
                background:  isActive ? 'rgba(99,102,241,0.15)' : 'transparent',
                border:      'none',
                borderLeft:  isActive ? '2px solid #6366f1' : '2px solid transparent',
                color:       isActive ? '#a5b4fc' : isDone ? '#34d399' : '#9ca3af',
                fontSize:    '0.8rem', fontWeight: isActive ? 600 : 400,
                cursor: 'pointer', textAlign: 'left', width: '100%',
              }}
            >
              <StatusChip accepted={isDone} />
              <span>{shortLabel(img)}</span>
              {img.widthMm !== null && (
                <span style={{ marginLeft: 'auto', fontSize: '0.65rem', color: '#4b5563' }}>
                  W{img.widthMm.toFixed(1)}
                </span>
              )}
            </button>
          );
        })}
      </aside>

      {/* ── Main area ───────────────────────────────────────────────────── */}
      <main style={{ flex: 1, padding: '1.5rem 2rem', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '1rem' }}>

        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.75rem', paddingBottom: '0.75rem', borderBottom: '1px solid #1f2937' }}>
          <h1 style={{ margin: 0, fontSize: '1rem', fontWeight: 600 }}>
            Transverse IC — {activeImage ? fullLabel(activeImage) : ''}
          </h1>
          {activeImage && isAccepted(activeImage.imageId) && (() => {
            const r = accepted[activeImage.imageId];
            const s = restored[activeImage.imageId];
            const icMmVal = r ? r.icMm : (s?.icMm ?? null);
            return (
              <span style={{ color: '#34d399', fontSize: '0.8rem' }}>
                {icMmVal !== null ? `✓ accepted · IC ${icMmVal.toFixed(2)} mm` : r ? `✓ accepted · ${fmtNum(r?.icPx, 1)} px` : '✓ accepted'}
              </span>
            );
          })()}
          {activeImage && activeImage.widthMm !== null && (
            <span style={{ marginLeft: 'auto', fontSize: '0.75rem', color: '#4b5563' }}>
              top-down width: {activeImage.widthMm.toFixed(2)} mm
            </span>
          )}
          {activeImage && activeImage.widthMm === null && (
            <span style={{ marginLeft: 'auto', fontSize: '0.75rem', color: '#f59e0b' }}>
              ⚠ no top-down width yet
            </span>
          )}
        </div>

        {/* Instruction */}
        {activeImage && !isAccepted(activeImage.imageId) && (
          <p style={{ margin: 0, color: '#6b7280', fontSize: '0.8rem' }}>
            Click <strong style={{ color: '#60a5fa' }}>P1</strong> (left edge) → <strong style={{ color: '#60a5fa' }}>P2</strong> (right edge) → <strong style={{ color: '#34d399' }}>apex</strong> (highest point of curve).
          </p>
        )}

        {/* Canvas */}
        {activeImage && (
          <TransverseCanvas
            key={activeImage.imageId}
            captureImageId={activeImage.imageId}
            sessionId={sessionId}
            imageUrl={activeImage.url}
            fingerLabel={fullLabel(activeImage)}
            widthMm={activeImage.widthMm}
            onAccepted={result => handleAccepted(activeImage.imageId, result)}
          />
        )}

        {/* Summary table */}
        {acceptedCount > 0 && (
          <section style={{ marginTop: '1.5rem' }}>
            <h2 style={{ fontSize: '0.8rem', color: '#6b7280', margin: '0 0 0.5rem' }}>
              Accepted IC measurements
            </h2>
            <table style={{ borderCollapse: 'collapse', fontSize: '0.8rem', width: '100%', maxWidth: '600px' }}>
              <thead>
                <tr style={{ color: '#6b7280' }}>
                  <th style={thS}>Hand</th>
                  <th style={thS}>Finger</th>
                  <th style={thS}>IC mm</th>
                  <th style={thS}>W mm</th>
                  <th style={thS}>h mm</th>
                  <th style={thS}>IC px</th>
                  <th style={thS}>Score</th>
                </tr>
              </thead>
              <tbody>
                {sorted.filter(img => isAccepted(img.imageId)).map(img => {
                  const r = accepted[img.imageId];
                  const s = restored[img.imageId];
                  return (
                    <tr key={img.imageId}>
                      <td style={tdS}>{img.hand}</td>
                      <td style={tdS}>{img.finger}</td>
                      <td style={{ ...tdS, color: '#34d399', fontWeight: 600 }}>
                        {fmtNum(r?.icMm ?? s?.icMm)}
                      </td>
                      <td style={tdS}>{fmtNum(r?.chordWidthMm ?? s?.chordWidthMm)}</td>
                      <td style={tdS}>{fmtNum(r?.sagittaMm ?? s?.sagittaMm)}</td>
                      {/* icPx is derived at measure time and never persisted, so a
                          restored row has none. Guarded, not derived — renders "—". */}
                      <td style={{ ...tdS, color: '#a78bfa' }}>{fmtNum(r?.icPx, 1)}</td>
                      <td style={{ ...tdS, color: '#6b7280' }}>{fmtNum(r?.arcScore ?? s?.arcScore, 3)}</td>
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
            stage="transverse"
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
          stage="transverse"
          sessionId={sessionId}
          clientId={clientId}
          completedCount={acceptedCount + unusableCount}
          totalCount={total}
        />
      </main>
    </div>
  );
}

const thS: React.CSSProperties = { textAlign: 'left', padding: '0.3rem 0.75rem', fontWeight: 500, borderBottom: '1px solid #1f2937' };
const tdS: React.CSSProperties = { padding: '0.35rem 0.75rem', color: '#d1d5db', borderBottom: '1px solid #1f2937' };
