'use client';

import { useState } from 'react';

import { imageStatus, type ImageMeasurementState } from './WzCanvas';

type ImageMeta = {
  imageId: string;
  hand: string;
  finger: string;
  sequenceNumber: number;
  url: string;
};

type Props = {
  sessionId: string;
  images: ImageMeta[];
  measurements: Record<string, ImageMeasurementState>;
  naturalSizes?: Record<string, { w: number; h: number }>;
  /** Called after a successful save so the workspace can clear its dirty flag. */
  onSaved?: (savedCount: number) => void;
};

function fmt(n: number | undefined, decimals = 1): string {
  return n != null ? n.toFixed(decimals) : '—';
}

export function SessionSummary({
  sessionId,
  images,
  measurements,
  naturalSizes,
  onSaved,
}: Props) {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedCount, setSavedCount] = useState<number | null>(null);

  const completed = images.filter(
    (img) => imageStatus(measurements[img.imageId] ?? { step: 0 }) === 'complete',
  );

  /**
   * Persist every completed image to the session's GeometryPackage.
   *
   * Until this existed the founder's twelve clicks per finger lived only in
   * React state — a refresh lost the lot, and the JSON download was the only
   * way out. These values are saved as REFERENCE_ONLY pixel geometry: the
   * server writes them to widthData.wzMeasurements, a sibling of
   * chordMeasurements that the canonical snapshot prefill never reads.
   * Nothing here populates W25–W100 or L_mm.
   */
  async function handleSave() {
    if (saving || completed.length === 0) return;
    setSaving(true);
    setSaveError(null);

    try {
      const res = await fetch('/api/measure/wz/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          images: completed.map((img) => {
            const m = measurements[img.imageId];
            return {
              captureImageId: img.imageId,
              hand: img.hand,
              finger: img.finger,
              sequenceNumber: img.sequenceNumber,
              landmarks: {
                A: m.pointA,
                B: m.pointB,
                z0: m.sidewalls.z0,
                z25: m.sidewalls.z25,
                z50: m.sidewalls.z50,
                z75: m.sidewalls.z75,
                z100: m.sidewalls.z100,
              },
              pixels: {
                L_px: m.result?.L_px ?? null,
                W0_px: m.result?.W0_px ?? null,
                W25_px: m.result?.W25_px ?? null,
                W50_px: m.result?.W50_px ?? null,
                W75_px: m.result?.W75_px ?? null,
                W100_px: m.result?.W100_px ?? null,
                Wmax_px: m.result?.Wmax_px ?? null,
                Wmax_position_pct: m.result?.Wmax_position_pct ?? null,
                retention_pct: m.result?.retention_pct ?? null,
              },
              naturalSize: naturalSizes?.[img.imageId] ?? null,
              stepsCompleted: m.step,
            };
          }),
        }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error ?? `Save failed (${res.status})`);
      }

      const body = (await res.json()) as { saved: number };
      setSavedCount(body.saved);
      onSaved?.(body.saved);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  /** Tab-separated, one row per finger — paste straight into a sheet. */
  async function handleCopy() {
    const header = ['hand', 'finger', 'L_px', 'W0_px', 'W25_px', 'W50_px', 'W75_px', 'W100_px', 'Wmax_px', 'Wmax_pos_pct', 'retention_pct'];
    const rows = completed.map((img) => {
      const r = measurements[img.imageId]?.result;
      return [
        img.hand,
        img.finger,
        r?.L_px?.toFixed(2) ?? '',
        r?.W0_px?.toFixed(2) ?? '',
        r?.W25_px?.toFixed(2) ?? '',
        r?.W50_px?.toFixed(2) ?? '',
        r?.W75_px?.toFixed(2) ?? '',
        r?.W100_px?.toFixed(2) ?? '',
        r?.Wmax_px?.toFixed(2) ?? '',
        String(r?.Wmax_position_pct ?? ''),
        r?.retention_pct?.toFixed(2) ?? '',
      ].join('\t');
    });
    try {
      await navigator.clipboard.writeText([header.join('\t'), ...rows].join('\n'));
      setSaveError(null);
      setSavedCount(null);
    } catch {
      setSaveError('Clipboard unavailable — use Export JSON instead.');
    }
  }

  function handleExport() {
    const exportData = {
      sessionId,
      exportedAt: new Date().toISOString(),
      images: completed.map((img) => {
        const m = measurements[img.imageId];
        return {
          imageId: img.imageId,
          hand: img.hand,
          finger: img.finger,
          sequenceNumber: img.sequenceNumber,
          status: 'complete',
          landmarks: {
            A:    m.pointA,
            B:    m.pointB,
            z0:   m.sidewalls.z0,
            z25:  m.sidewalls.z25,
            z50:  m.sidewalls.z50,
            z75:  m.sidewalls.z75,
            z100: m.sidewalls.z100,
          },
          measurements: m.result,
        };
      }),
    };

    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = `wz-session-${sessionId.slice(0, 8)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (completed.length === 0) {
    return (
      <div className="text-gray-500 text-sm text-center py-4">
        No measurements complete yet.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <span className="text-sm text-gray-400">
          {completed.length} of {images.length} complete
        </span>
        <div className="flex items-center gap-2">
          <button
            onClick={handleSave}
            disabled={saving}
            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm rounded-lg font-medium"
          >
            {saving ? 'Saving…' : 'Save to session'}
          </button>
          <button
            onClick={handleCopy}
            className="px-3 py-1.5 border border-gray-700 hover:border-gray-500 text-gray-200 text-sm rounded-lg font-medium"
          >
            Copy table
          </button>
          <button
            onClick={handleExport}
            className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white text-sm rounded-lg font-medium"
          >
            Export JSON
          </button>
        </div>
      </div>

      {savedCount !== null && (
        <div className="text-xs text-emerald-400">
          Saved {savedCount} finger{savedCount === 1 ? '' : 's'} to this session.
          These are reference-only pixel values — they do not fill W25–W100 or
          L_mm, which stay founder-confirmed.
        </div>
      )}
      {saveError && <div className="text-xs text-red-400">{saveError}</div>}

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-gray-400 text-xs uppercase border-b border-gray-700">
              <th className="text-left py-2 pr-3">Hand</th>
              <th className="text-left py-2 pr-3">Finger</th>
              <th className="text-right py-2 pr-3">L px</th>
              <th className="text-right py-2 pr-3">W0</th>
              <th className="text-right py-2 pr-3">W25</th>
              <th className="text-right py-2 pr-3">W50</th>
              <th className="text-right py-2 pr-3">W75</th>
              <th className="text-right py-2 pr-3">W100</th>
              <th className="text-right py-2 pr-3">Wmax</th>
              <th className="text-right py-2 pr-3">Wmax pos</th>
              <th className="text-right py-2">Ret %</th>
            </tr>
          </thead>
          <tbody>
            {completed.map((img) => {
              const r = measurements[img.imageId]?.result;
              return (
                <tr key={img.imageId} className="border-b border-gray-800 hover:bg-gray-800/40">
                  <td className="py-2 pr-3 text-gray-300 capitalize">{img.hand.toLowerCase()}</td>
                  <td className="py-2 pr-3 text-gray-300 capitalize">{img.finger.toLowerCase()}</td>
                  <td className="py-2 pr-3 text-right font-mono text-gray-200">{fmt(r?.L_px)}</td>
                  <td className="py-2 pr-3 text-right font-mono text-gray-200">{fmt(r?.W0_px)}</td>
                  <td className="py-2 pr-3 text-right font-mono text-gray-200">{fmt(r?.W25_px)}</td>
                  <td className="py-2 pr-3 text-right font-mono text-gray-200">{fmt(r?.W50_px)}</td>
                  <td className="py-2 pr-3 text-right font-mono text-gray-200">{fmt(r?.W75_px)}</td>
                  <td className="py-2 pr-3 text-right font-mono text-gray-200">{fmt(r?.W100_px)}</td>
                  <td className="py-2 pr-3 text-right font-mono text-blue-300 font-semibold">{fmt(r?.Wmax_px)}</td>
                  <td className="py-2 pr-3 text-right font-mono text-gray-300">{r?.Wmax_position_pct ?? '—'}%</td>
                  <td className="py-2 text-right font-mono text-green-400 font-semibold">{fmt(r?.retention_pct)}%</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
