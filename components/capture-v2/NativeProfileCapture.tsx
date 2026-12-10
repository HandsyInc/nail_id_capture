'use client';

/**
 * NativeProfileCapture — side-profile (longitudinal) and front-profile
 * (transverse / curl) shots taken with the PHONE'S OWN CAMERA APP.
 *
 * Why: a browser camera preview can't be told where to focus (no
 * tap-to-focus on iPhone at all), and on side and curl shots the phone has
 * to sit level with the finger, so a busy room behind it steals the focus.
 * `<input type="file" capture="environment">` opens the native camera on
 * top of this page, where tap-to-focus works; the photo comes straight back
 * to this same step. The page never navigates away.
 *
 * Sharpness check: after the photo comes back, the participant taps her
 * nail in it. The Laplacian score is measured in a box around that tap
 * only, so the background can't fool it. Thresholds were set on Cohort 1-2
 * side photos (validation/studies/wz_click_check_2026-12-05): the sharp
 * group scored 230-660, the blurry group under 50.
 *   >= SHARP_MIN  sharp
 *   >= SOFT_MIN   a little soft (allowed, retake suggested)
 *   <  SOFT_MIN   blurry (retake asked for; "use anyway" still allowed)
 *
 * Test-only: rendered only when the capture link carries `native=1`.
 * Bytes are handled exactly as LiveCaptureView's are: the native file goes
 * through normalizeImageForUpload and is handed to the same onPhotoTaken.
 */

import { useEffect, useRef, useState } from 'react';
import {
  normalizeImageForUpload,
  fileToDataUrl,
} from '@/lib/image-normalization';
import { extractExifFocal } from '@/lib/capture-v2/exif-focal';
import type { ShotSpec } from '@/lib/capture-v2/shot-spec';
import type { CaptureDiagnostics } from './LiveCaptureView';

const SHARP_MIN = 150;
const SOFT_MIN  = 60;
const REF_LONG_SIDE = 1920; // long side of the live-camera photos the thresholds were set on
const BOX_FRACTION = 0.06; // box side = 6% of the photo's long side, centred on the tap

type Props = {
  shotSpec: ShotSpec;
  /** Which camera the phone opens: 'front' matches today's side/curl protocol (`native=1`), 'rear' via `native=rear`. */
  camera?: 'front' | 'rear';
  onPhotoTaken: (file: File, preview: string, diagnostics: CaptureDiagnostics, spec: ShotSpec) => void;
  /** Tells the page whether a photo is being checked (page shown the normal way up) or not yet taken. */
  onReviewChange?: (reviewing: boolean) => void;
  debug?: boolean;
};

type Taken = {
  file: File;                 // normalized, ready to upload
  preview: string;            // data URL for display
  width: number;
  height: number;
  orientation: 'portrait' | 'landscape';
  exif: CaptureDiagnostics['exifFocal'];
  startedMs: number;
};

type Check = { score: number; x: number; y: number } | null;

/** Mean squared Laplacian (stride 2) in a square box around (x, y), natural pixels. */
async function sharpnessAt(previewUrl: string, x: number, y: number): Promise<number> {
  const img = new Image();
  img.src = previewUrl;
  await img.decode();
  const W = img.naturalWidth, H = img.naturalHeight;
  const half = Math.round((BOX_FRACTION * Math.max(W, H)) / 2);
  const x0 = Math.max(0, Math.round(x - half)), y0 = Math.max(0, Math.round(y - half));
  const sw = Math.min(W - x0, 2 * half), sh = Math.min(H - y0, 2 * half);
  // The thresholds were set on live-camera photos (about 1920 px on the long
  // side). The phone's own camera gives much bigger photos, where even a sharp
  // edge changes slowly from pixel to pixel and scored as "blurry". Measure at
  // the same scale as the photos the thresholds came from.
  const scale = Math.min(1, REF_LONG_SIDE / Math.max(W, H));
  const w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx || w < 10 || h < 10) return 0;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, x0, y0, sw, sh, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const g = (px: number, py: number) => {
    const i = (py * w + px) * 4;
    return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  };
  let sum = 0, n = 0;
  for (let py = 1; py < h - 1; py += 2) {
    for (let px = 1; px < w - 1; px += 2) {
      const lap = 4 * g(px, py) - g(px - 1, py) - g(px + 1, py) - g(px, py - 1) - g(px, py + 1);
      sum += lap * lap; n++;
    }
  }
  return n ? Math.round(sum / n) : 0;
}

/**
 * Side and front-profile shots are taken with the phone turned upside down.
 * The live-camera path stores those pixels upside down, and every founder
 * screen (review grid, measuring workspaces) turns them back for display.
 * The phone's own camera bakes its orientation into the photo instead, so it
 * arrives the right way up; turning it 180° here stores it exactly like a
 * live capture, so nothing downstream changes. Check on first test.
 */
async function rotate180(file: File): Promise<File> {
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d');
  if (!ctx) { bmp.close(); return file; }
  ctx.translate(c.width, c.height);
  ctx.rotate(Math.PI);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('rotate failed'))), 'image/jpeg', 0.98));
  return new File([blob], file.name, { type: 'image/jpeg', lastModified: file.lastModified });
}

export default function NativeProfileCapture({ shotSpec, onPhotoTaken, onReviewChange, camera = 'front', debug = false }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [taken, setTaken] = useState<Taken | null>(null);
  const [check, setCheck] = useState<Check>(null);
  useEffect(() => { onReviewChange?.(taken !== null); }, [taken, onReviewChange]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const what = shotSpec.shotType === 'longitudinal' ? 'side of your nail' : 'end of your nail';

  function openCamera() {
    setError(null);
    if (inputRef.current) {
      inputRef.current.value = '';   // so choosing the same file again still fires
      inputRef.current.click();
    }
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = e.target.files?.[0];
    if (!raw) return;
    setBusy(true);
    setCheck(null);
    const startedMs = performance.now();
    try {
      let exif: CaptureDiagnostics['exifFocal'] = null;
      try { exif = extractExifFocal(await raw.arrayBuffer()); } catch { /* best effort */ }
      const normalized = await normalizeImageForUpload(raw);
      const stored = shotSpec.shotType === 'top-down' ? normalized.file : await rotate180(normalized.file);
      const preview = await fileToDataUrl(normalized.file);   // shown the right way up
      setTaken({
        file: stored, preview, width: normalized.width, height: normalized.height,
        orientation: normalized.orientation, exif, startedMs,
      });
    } catch (err: any) {
      setError(err?.message ?? 'Could not read that photo. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function onTapPhoto(e: React.MouseEvent<HTMLImageElement>) {
    if (!taken) return;
    const r = e.currentTarget.getBoundingClientRect();
    // Front/side shots: the whole page is turned 180° for the upside-down
    // phone, so a tap on screen maps to the opposite corner of the photo.
    const fx = (e.clientX - r.left) / r.width;
    const fy = (e.clientY - r.top) / r.height;
    const turned = false; // our pages are no longer turned in this mode (Dec 10, 2026)
    const x = (turned ? 1 - fx : fx) * taken.width;
    const y = (turned ? 1 - fy : fy) * taken.height;
    setBusy(true);
    try {
      const score = await sharpnessAt(taken.preview, x, y);
      setCheck({ score, x, y });
    } finally {
      setBusy(false);
    }
  }

  function usePhoto() {
    if (!taken) return;
    const diagnostics: CaptureDiagnostics = {
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
      requestedConstraints: {},
      actualSettings: {},
      capturedBlobSize: taken.file.size,
      capturedBlobType: taken.file.type,
      normalizedSize: taken.file.size,
      normalizedWidth: taken.width,
      normalizedHeight: taken.height,
      normalizedOrientation: taken.orientation,
      capturedAtMs: Date.now(),
      captureLatencyMs: Math.round(performance.now() - taken.startedMs),
      cardHomography: null,
      homographyResidualPx: null,
      exifFocal: taken.exif,
      homographyFocal: null,
      homographyScalePxPerMm: null,
      naiveCardEdgeScalePxPerMm: null,
      nailSagitta: null,
      multiArcResult: null,
      shotSpec,
    };
    if (debug) {
      // eslint-disable-next-line no-console
      console.info('[NativeProfileCapture] sharpness', check, shotSpec);
    }
    const t = taken;
    setTaken(null);
    setCheck(null);
    onPhotoTaken(t.file, t.preview, diagnostics, shotSpec);
  }

  const verdict =
    !check ? null
    : check.score >= SHARP_MIN ? 'sharp'
    : check.score >= SOFT_MIN ? 'soft'
    : 'blurry';

  return (
    <div className="space-y-4 text-white">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture={camera === "rear" ? "environment" : "user"}
        onChange={onFile}
        className="hidden"
      />

      {!taken && (
        <div className="rounded-2xl border border-white/15 bg-white/5 p-5 space-y-3">
          <p className="text-sm text-white/85">Your phone&apos;s camera will open.</p>
          <ol className="text-sm text-white/75 list-decimal pl-5 space-y-1">
            <li>Line up the {what} as shown.</li>
            <li><strong>Tap your nail on the screen</strong> so the camera focuses on it.</li>
            <li>Take the photo, then tap <strong>Use Photo</strong>.</li>
          </ol>
          <button
            onClick={openCamera}
            disabled={busy}
            className="w-full rounded-xl bg-blue-600 hover:bg-blue-500 disabled:bg-blue-600/40 px-6 py-3 font-medium"
          >
            {busy ? 'Loading photo…' : 'Open camera'}
          </button>
          {error && <p className="text-sm text-red-300">{error}</p>}
        </div>
      )}

      {taken && (
        <div className="space-y-3">
          {/* The automatic sharpness check was dropped (Dec 10, 2026): a smooth,
              shiny nail has little texture, so sharp photos scored as soft.
              The person checks the photo themselves, as on the other screens.
              The tap-to-measure score still works on debug links only. */}
          <p style={{ fontSize: '1rem' }}>Check your photo before you continue:</p>
          <ul style={{ fontSize: '1rem', color: '#d1d5db', paddingLeft: '1.25rem', listStyle: 'disc' }}>
            <li>It&apos;s the correct finger</li>
            <li>The whole nail is in the photo</li>
            <li>The nail is clear and sharp, not blurry</li>
          </ul>
          <div className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={taken.preview}
              alt="Your photo"
              onClick={debug ? onTapPhoto : undefined}
              className="w-full rounded-xl select-none"
            />
          </div>
          {debug && check && (
            <p className="text-sm text-white/50">score {check.score} ({verdict})</p>
          )}

          <div className="flex gap-3">
            <button onClick={openCamera} disabled={busy}
              className="flex-1 rounded-xl border border-white/25 px-4 py-3 text-sm">
              Retake
            </button>
            <button onClick={usePhoto} disabled={busy}
              className="flex-1 rounded-xl px-4 py-3 text-sm font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-40">
              Use this photo
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
