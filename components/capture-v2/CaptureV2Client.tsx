'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import LiveCaptureView from '@/components/capture-v2/LiveCaptureView';
import {
  CAPTURE_SEQUENCE,
  type ShotSpec,
  type ShotType,
} from '@/lib/capture-v2/shot-spec';
import type { Matrix3x3 } from '@/lib/capture-v2/card-homography';
import type { CaptureDiagnostics } from '@/components/capture-v2/LiveCaptureView';

/**
 * Participant capture flow.
 *
 * Token validation happens on the server before this component is ever
 * rendered (see app/capture-v2/page.tsx) — reaching this code means the
 * session exists, has not expired, and has not already been submitted.
 *
 * Upload model
 * ------------
 * Each shot is uploaded the moment it is taken:
 *   1. ask the server for a presigned R2 PUT URL for this index
 *   2. PUT the File the capture pipeline produced, byte for byte
 *   3. POST a few hundred bytes of metadata to commit the row
 *
 * This replaces the previous model, which held all 30 full-resolution
 * images in browser memory and uploaded them base64-encoded at the end.
 * That approach failed two ways on a real phone: ~100-300 MB of retained
 * heap risked a mid-session tab reload that lost everything, and each
 * base64 body exceeded Vercel's 4.5 MB request limit.
 *
 * The bytes are never touched here. The File handed over by
 * LiveCaptureView is the body of the PUT unchanged — no resize, no
 * re-encode, no crop. Once a shot is safely in R2 its File reference is
 * dropped so memory does not accumulate; only shots that failed are
 * retained, so a retry is still possible.
 */

type SectionIntro = {
  image: string;
  imageAlt: string;
  title: string;
  checklist?: string[];
  steps: string[];
  buttonLabel: string;
};

const SECTION_INTROS: Record<ShotType, SectionIntro> = {
  'top-down': {
    image: '/example.jpg',
    imageAlt: 'Example top-down finger photo',
    title: 'Top-Down Shots',
    checklist: [
      'A plain white sheet of standard printer paper (8.5 × 11)',
      'A dark credit, debit, or loyalty card (not white)',
    ],
    steps: [
      'Place white paper flat on the table',
      'Remove all rings',
      'Lay one finger flat on the paper beside the card, nail facing up',
      'Let your other fingers hang off the table edge',
      'Hold your phone straight above, not angled',
      'Keep the full finger and full card in the frame',
    ],
    buttonLabel: 'Begin top-down shots',
  },
  'transverse': {
    image: '/front_profile_example.jpg',
    imageAlt: 'Example front profile nail photo',
    title: 'Front Profile Shots',
    steps: [
      'No reference card is needed for these photos',
      'Rotate your phone 180° so the camera is level with the table',
      'Use your front-facing camera for these captures',
      'Place the phone about halfway on the paper. Keep it as perpendicular to the table as possible, resting it flat on its short edge.',
      'Try not to tilt or angle the nail — the goal is to capture the curve of your nail as accurately as possible.',
      'Avoid blurry images',
    ],
    buttonLabel: 'Begin front profile shots',
  },
  'longitudinal': {
    image: '/side_profile_example.jpg',
    imageAlt: 'Example side-profile finger photo',
    title: 'Side-Profile Shots',
    steps: [
      'No reference card is needed for these photos',
      'Use your front-facing camera — same as the front profile shots',
      'Keep the nail edge and fingertip in frame',
      'Move close enough to see the arch clearly while keeping the image sharp',
    ],
    buttonLabel: 'Begin side-profile shots',
  },
};

/** True when position `pos` in the plan starts a new kind of photo. */
function isNewSection(plan: number[], pos: number): boolean {
  if (pos === 0) return true;
  return CAPTURE_SEQUENCE[plan[pos]].shotType !== CAPTURE_SEQUENCE[plan[pos - 1]].shotType;
}

/** Everything needed to (re)upload one shot. Held only until it succeeds. */
type PendingShot = {
  file: File;
  hMatrix: Matrix3x3 | null;
  spec: ShotSpec;
};

type ShotOutcome = 'uploading' | 'done' | 'error';

/**
 * Uploads a single shot: sign, PUT, commit.
 *
 * The PUT body is the File itself — the browser streams it, so the full
 * resolution image never becomes a string and never passes through a
 * Vercel function.
 */
async function uploadShot(token: string, index: number, shot: PendingShot): Promise<void> {
  const contentType = shot.file.type || 'image/jpeg';

  const signRes = await fetch(`/api/capture/${token}/upload-url`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ index }),
  });

  if (!signRes.ok) {
    const body = await signRes.json().catch(() => ({}));
    throw new Error(body?.error ?? `Could not prepare upload for shot ${index + 1}`);
  }

  const { url, key } = (await signRes.json()) as { url: string; key: string };

  const putRes = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: shot.file,
  });

  if (!putRes.ok) {
    throw new Error(`Photo upload failed for shot ${index + 1} (${putRes.status})`);
  }

  const commitRes = await fetch(`/api/capture/${token}/image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      index,
      storageKey: key,
      fileSizeBytes: shot.file.size,
      mimeType: contentType,
      hMatrix: shot.hMatrix,
      spec: {
        shotType: shot.spec.shotType,
        hand: shot.spec.hand,
        finger: shot.spec.finger,
      },
    }),
  });

  if (!commitRes.ok) {
    const body = await commitRes.json().catch(() => ({}));
    throw new Error(body?.error ?? `Could not save shot ${index + 1}`);
  }
}

export default function CaptureV2Client({
  token,
  shotIndexes = null,
  debug = false,
}: {
  token: string;
  /**
   * Recapture links: the CAPTURE_SEQUENCE positions to take, in order.
   * null = a normal capture of every shot.
   */
  shotIndexes?: number[] | null;
  debug?: boolean;
}) {
  // The shots this link asks for. Positions in CAPTURE_SEQUENCE are kept
  // as-is, so each photo is stored exactly as it would be in a full capture.
  const plan = useMemo(
    () => (shotIndexes && shotIndexes.length ? shotIndexes : CAPTURE_SEQUENCE.map((_, i) => i)),
    [shotIndexes]
  );
  const [pos, setPos] = useState(0);
  const currentShotIndex = plan[pos];
  const [step, setStep] = useState<'capture' | 'section-intro' | 'complete'>('section-intro');

  // Render state.
  const [outcomes, setOutcomes] = useState<Record<number, ShotOutcome>>({});

  // Logic state. Refs rather than state because the finish handler needs to
  // read the settled result of every upload synchronously, after awaiting.
  const outcomeRef = useRef<Map<number, ShotOutcome>>(new Map());
  const uploadsRef = useRef<Map<number, Promise<void>>>(new Map());
  const payloadsRef = useRef<Map<number, PendingShot>>(new Map());
  const errorsRef = useRef<Map<number, string>>(new Map());

  const record = useCallback((index: number, outcome: ShotOutcome) => {
    outcomeRef.current.set(index, outcome);
    setOutcomes((current) => ({ ...current, [index]: outcome }));
  }, []);

  const startUpload = useCallback(
    (index: number, shot: PendingShot) => {
      payloadsRef.current.set(index, shot);
      errorsRef.current.delete(index);
      record(index, 'uploading');

      const promise = uploadShot(token, index, shot)
        .then(() => {
          record(index, 'done');
          // Byte references released as soon as they are safely in R2.
          payloadsRef.current.delete(index);
        })
        .catch((err: unknown) => {
          record(index, 'error');
          errorsRef.current.set(
            index,
            err instanceof Error ? err.message : 'Upload failed'
          );
        });

      uploadsRef.current.set(index, promise);
    },
    [record, token]
  );

  function handlePhotoTaken(
    file: File,
    _preview: string,
    diagnostics: CaptureDiagnostics,
    spec: ShotSpec
  ) {
    const hMatrix = diagnostics.cardHomography?.imageToCard ?? null;
    const index = currentShotIndex;

    // Fire and continue — the participant is never blocked on the network.
    startUpload(index, { file, hMatrix, spec });

    const nextPos = pos + 1;
    if (nextPos >= plan.length) {
      setStep('complete');
    } else {
      setPos(nextPos);
      setStep(isNewSection(plan, nextPos) ? 'section-intro' : 'capture');
    }
  }

  // No restart handler: once a session is submitted the completion screen is
  // terminal. Removed alongside the "Capture Again" button rather than left
  // dangling, so nothing can wire a restart back in by accident.

  const currentShot = CAPTURE_SEQUENCE[currentShotIndex];

  if (step === 'section-intro') {
    const intro = SECTION_INTROS[currentShot.shotType];

    return (
      <div className="min-h-screen bg-black flex flex-col items-center justify-center px-6 py-10 text-white">
        <div className="w-full max-w-sm space-y-5">

          <img
            src={intro.image}
            alt={intro.imageAlt}
            className="w-full rounded-2xl object-contain mx-auto"
            style={{ maxHeight: '40vh' }}
          />

          <h1 className="text-xl font-bold text-gray-100 text-center">{intro.title}</h1>

          {intro.checklist && (
            <div className="bg-gray-800/50 rounded-xl p-4 border border-gray-700/50 space-y-1">
              <p className="text-sm text-gray-400 mb-2">You&apos;ll need:</p>
              {intro.checklist.map((item) => (
                <p key={item} className="text-sm text-gray-300">• {item}</p>
              ))}
            </div>
          )}

          <div className="bg-gray-800/50 rounded-xl p-4 border border-gray-700/50 space-y-2">
            {intro.steps.map((s) => (
              <div key={s} className="flex items-start gap-2">
                <span className="text-blue-400 mt-0.5 shrink-0">•</span>
                <span className="text-sm text-gray-300">{s}</span>
              </div>
            ))}
          </div>

          <button
            onClick={() => setStep('capture')}
            className="w-full rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 px-6 py-3 text-white font-semibold"
          >
            {intro.buttonLabel}
          </button>

        </div>
      </div>
    );
  }

  const uploadedCount = Object.values(outcomes).filter((o) => o === 'done').length;

  return (
    <main style={{ padding: '2rem' }}>
      {step === 'capture' && (
        <>
          <p style={{ marginBottom: '0.25rem', fontWeight: 600 }}>
            {currentShot.label}
          </p>
          <p style={{ marginBottom: '1rem', color: '#6b7280', fontSize: '0.875rem' }}>
            Shot {pos + 1} of {plan.length} — {currentShot.instruction}
          </p>
          <p style={{ marginBottom: '1rem', color: '#6b7280', fontSize: '0.75rem' }}>
            Saved so far: {uploadedCount} of {plan.length}
          </p>
          <LiveCaptureView
            onPhotoTaken={handlePhotoTaken}
            shotSpec={currentShot}
            debug={debug}
          />
        </>
      )}

      {step === 'complete' && (
        <CompletionPanel
          token={token}
          plan={plan}
          outcomes={outcomes}
          outcomeRef={outcomeRef}
          uploadsRef={uploadsRef}
          payloadsRef={payloadsRef}
          errorsRef={errorsRef}
          startUpload={startUpload}
        />
      )}
    </main>
  );
}

function CompletionPanel({
  token,
  plan,
  outcomes,
  outcomeRef,
  uploadsRef,
  payloadsRef,
  errorsRef,
  startUpload,
}: {
  token: string;
  plan: number[];
  outcomes: Record<number, ShotOutcome>;
  outcomeRef: React.MutableRefObject<Map<number, ShotOutcome>>;
  uploadsRef: React.MutableRefObject<Map<number, Promise<void>>>;
  payloadsRef: React.MutableRefObject<Map<number, PendingShot>>;
  errorsRef: React.MutableRefObject<Map<number, string>>;
  startUpload: (index: number, shot: PendingShot) => void;
}) {
  const [isFinishing, setIsFinishing] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitted, setIsSubmitted] = useState(false);

  const total = plan.length;
  const uploaded = Object.values(outcomes).filter((o) => o === 'done').length;
  const inFlight = Object.values(outcomes).filter((o) => o === 'uploading').length;
  const failed = Object.values(outcomes).filter((o) => o === 'error').length;

  function failedIndexes(): number[] {
    return [...outcomeRef.current.entries()]
      .filter(([, outcome]) => outcome === 'error')
      .map(([index]) => index);
  }

  async function settleAll() {
    await Promise.all([...uploadsRef.current.values()]);
  }

  async function handleFinish() {
    if (isFinishing || isSubmitted) return;

    setIsFinishing(true);
    setSubmitError(null);

    try {
      // Wait for anything still in flight from the capture phase.
      await settleAll();

      // One automatic retry pass — most failures at this point are a
      // dropped connection between shots, not a real problem.
      if (failedIndexes().length > 0) {
        for (const index of failedIndexes()) {
          const payload = payloadsRef.current.get(index);
          if (payload) startUpload(index, payload);
        }
        await settleAll();
      }

      const stillFailed = failedIndexes();
      if (stillFailed.length > 0) {
        const firstReason = errorsRef.current.get(stillFailed[0]);
        throw new Error(
          `${stillFailed.length} photo${stillFailed.length === 1 ? '' : 's'} could not be uploaded (shot${
            stillFailed.length === 1 ? '' : 's'
          } ${stillFailed.map((i) => plan.indexOf(i) + 1).join(', ')}). ${firstReason ?? ''} Tap Try Again — your photos are still here.`
        );
      }

      const finalRes = await fetch(`/api/capture/${token}/submit`, {
        method: 'POST',
      });

      if (!finalRes.ok) {
        const body = await finalRes.json().catch(() => ({}));
        throw new Error(body?.error ?? 'Could not finish your capture');
      }

      setIsSubmitted(true);
    } catch (err: unknown) {
      setSubmitError(err instanceof Error ? err.message : 'Submission failed');
    } finally {
      setIsFinishing(false);
    }
  }

  if (isSubmitted) {
    return (
      <div className="min-h-screen bg-black flex flex-col items-center justify-center px-6 py-10 text-white">
        <div className="w-full max-w-sm space-y-5 text-center">
          <div className="text-5xl">✓</div>
          <h2 className="text-2xl font-bold text-gray-100">All done</h2>
          <p className="text-gray-400">
            Your photos have been submitted. You can close this screen now.
          </p>
          {/*
            No "Capture Again" here. The photos are already in R2 and the
            session is SUBMITTED; offering a restart alongside "you can close
            this screen" invites an accidental second pass over work that is
            already saved.
          */}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-black flex flex-col items-center justify-center px-6 py-10 text-white">
      <div className="w-full max-w-sm space-y-5">

        <div className="text-center space-y-1">
          <h2 className="text-xl font-bold text-gray-100">
            {isFinishing ? 'Finishing up…' : 'Ready to finish'}
          </h2>
          <p className="text-gray-400 text-sm">
            {uploaded} of {total} photos saved
            {inFlight > 0 ? ` · ${inFlight} still uploading` : ''}
            {failed > 0 ? ` · ${failed} needs another try` : ''}
          </p>
        </div>

        <div className="w-full bg-gray-800 rounded-full h-2">
          <div
            className="bg-blue-500 h-2 rounded-full transition-all duration-300"
            style={{ width: `${(uploaded / total) * 100}%` }}
          />
        </div>

        {submitError && (
          <p className="text-red-400 text-sm text-center">{submitError}</p>
        )}

        <button
          onClick={handleFinish}
          disabled={isFinishing}
          className="w-full rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 px-6 py-3 text-white font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isFinishing
            ? 'Finishing…'
            : submitError
              ? 'Try Again'
              : 'Finish and send'}
        </button>

      </div>
    </div>
  );
}
