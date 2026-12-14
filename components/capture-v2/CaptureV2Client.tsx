'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import LiveCaptureView, { releaseCamera } from '@/components/capture-v2/LiveCaptureView';
import NativeProfileCapture from '@/components/capture-v2/NativeProfileCapture';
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
      'Remove the card from the paper',
      'Rotate your phone 180 degrees: camera side down, with the screen facing towards you',
      'The phone rests on its short edge about halfway down the paper, perpendicular to the table',
      'Try not to tilt or angle your nail. The goal is to capture the curve (it should look like the arch of a rainbow)',
    ],
    buttonLabel: 'Begin front profile shots',
  },
  'longitudinal': {
    image: '/side_profile_example.jpg',
    imageAlt: 'Example side-profile finger photo',
    title: 'Side-Profile Shots',
    steps: [
      'Same camera setup as your front profile photos. Just swing the phone around to the side of your finger to capture the apex (the highest point of your nail)',
      'Move the phone close enough to see the arch clearly while keeping the image sharp',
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

/** Shared empty default, so the skip list keeps the same identity between renders. */
const NO_SAVED: number[] = [];

export default function CaptureV2Client({
  token,
  shotIndexes = null,
  debug = false,
  nativeProfile = null,
  lite = false,
  alreadySaved = NO_SAVED,
}: {
  token: string;
  /**
   * Recapture links: the CAPTURE_SEQUENCE positions to take, in order.
   * null = a normal capture of every shot.
   */
  shotIndexes?: number[] | null;
  debug?: boolean;
  /**
   * Test switch (capture link with `native=1`): side and front-profile shots
   * use the phone's own camera app (tap-to-focus) instead of the live
   * preview. Top-down shots are unchanged.
   */
  nativeProfile?: 'front' | 'rear' | null;
  /**
   * Lite capture links (`lite=1`, Dec 14, 2026), for phones with little
   * memory: the camera frees each photo's memory straight away, and a
   * reopened link picks up where it left off. Off for every other link.
   */
  lite?: boolean;
  /** Lite links: CAPTURE_SEQUENCE positions already saved for this session. */
  alreadySaved?: number[];
}) {
  // The shots this link asks for. Positions in CAPTURE_SEQUENCE are kept
  // as-is, so each photo is stored exactly as it would be in a full capture.
  const fullPlan = useMemo(
    () => (shotIndexes && shotIndexes.length ? shotIndexes : CAPTURE_SEQUENCE.map((_, i) => i)),
    [shotIndexes]
  );
  // Lite links pick up where they left off: shots already saved are skipped.
  // Every other link takes the full plan, exactly as before.
  const savedSet = useMemo(() => new Set(lite ? alreadySaved : []), [lite, alreadySaved]);
  const resumedCount = fullPlan.filter((i) => savedSet.has(i)).length;
  const plan = useMemo(
    () => (savedSet.size ? fullPlan.filter((i) => !savedSet.has(i)) : fullPlan),
    [fullPlan, savedSet]
  );
  const [pos, setPos] = useState(0);
  const currentShotIndex = plan[pos] ?? fullPlan[0];
  const [step, setStep] = useState<'welcome' | 'intake' | 'capture' | 'review' | 'hand-switch' | 'section-intro' | 'complete'>('welcome');

  // Start-of-capture questions (full captures only; agreed Dec 10, 2026).
  const isFullCapture = !shotIndexes || shotIndexes.length === 0;
  const [sizingMethods, setSizingMethods] = useState<string[]>([]);
  const [sizingOther, setSizingOther] = useState('');
  const [likelyBefore, setLikelyBefore] = useState<number | null>(null);

  // Lite links: the starting answers are kept on the phone, so a reopened
  // link doesn't ask them twice. Other links never touch this.
  const intakeKey = `handsy-lite-intake-${token}`;
  const [haveSavedIntake, setHaveSavedIntake] = useState(false);
  useEffect(() => {
    if (!lite) return;
    try {
      const raw = window.localStorage.getItem(intakeKey);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (Array.isArray(saved.sizingMethods)) setSizingMethods(saved.sizingMethods);
      if (typeof saved.sizingOther === 'string') setSizingOther(saved.sizingOther);
      if (typeof saved.likelyBefore === 'number') setLikelyBefore(saved.likelyBefore);
      setHaveSavedIntake(true);
    } catch {
      // Storage unavailable: she just answers the questions again.
    }
  }, [lite, intakeKey]);

  function finishIntake() {
    if (lite) {
      try {
        window.localStorage.setItem(intakeKey, JSON.stringify({ sizingMethods, sizingOther, likelyBefore }));
      } catch {
        // Not fatal.
      }
    }
    setStep('section-intro');
  }

  // Phone's-own-camera shots: true while the photo is being checked.
  const [nativeReviewing, setNativeReviewing] = useState(false);

  // Section instructions reopened from the camera screen.
  const [showIntro, setShowIntro] = useState(false);

  // A photo just taken, waiting for the participant to keep it or retake it.
  const [review, setReview] = useState<{ file: File; preview: string; hMatrix: Matrix3x3 | null; spec: ShotSpec } | null>(null);

  // Lite links: the review preview is an object URL; let it go once the
  // photo is kept or retaken.
  useEffect(() => {
    const preview = review?.preview;
    return () => {
      if (lite && preview && preview.startsWith('blob:')) URL.revokeObjectURL(preview);
    };
  }, [review, lite]);

  // Lite links: if every shot was already saved, go straight to finishing.
  useEffect(() => {
    if (plan.length === 0 && (step === 'section-intro' || step === 'capture' || step === 'hand-switch')) {
      setStep('complete');
    }
  }, [plan.length, step]);

  // Turn the camera off once the session is finished.
  useEffect(() => {
    if (step === 'complete') releaseCamera();
  }, [step]);

  // Render state.
  const [outcomes, setOutcomes] = useState<Record<number, ShotOutcome>>(() =>
    Object.fromEntries(fullPlan.filter((i) => savedSet.has(i)).map((i) => [i, 'done' as ShotOutcome]))
  );

  // Logic state. Refs rather than state because the finish handler needs to
  // read the settled result of every upload synchronously, after awaiting.
  const outcomeRef = useRef<Map<number, ShotOutcome>>(
    new Map(fullPlan.filter((i) => savedSet.has(i)).map((i) => [i, 'done' as ShotOutcome]))
  );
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

  // Live camera: show the photo first; nothing uploads until "Use this photo".
  function handlePhotoTaken(
    file: File,
    preview: string,
    diagnostics: CaptureDiagnostics,
    spec: ShotSpec
  ) {
    setReview({ file, preview, hMatrix: diagnostics.cardHomography?.imageToCard ?? null, spec });
    setStep('review');
  }

  // Phone's own camera: that screen already had its own review, so keep it.
  function handleNativePhoto(
    file: File,
    _preview: string,
    diagnostics: CaptureDiagnostics,
    spec: ShotSpec
  ) {
    commitPhoto(file, diagnostics.cardHomography?.imageToCard ?? null, spec);
  }

  function commitPhoto(file: File, hMatrix: Matrix3x3 | null, spec: ShotSpec) {
    const index = currentShotIndex;

    // Fire and continue — the participant is never blocked on the network.
    startUpload(index, { file, hMatrix, spec });

    const nextPos = pos + 1;
    if (nextPos >= plan.length) {
      setStep('complete');
    } else {
      setPos(nextPos);
      setStep(
        isNewSection(plan, nextPos)
          ? 'section-intro'
          : CAPTURE_SEQUENCE[plan[nextPos]].hand !== CAPTURE_SEQUENCE[plan[pos]].hand
            ? 'hand-switch'
            : 'capture'
      );
    }
  }

  // No restart handler: once a session is submitted the completion screen is
  // terminal. Removed alongside the "Capture Again" button rather than left
  // dangling, so nothing can wire a restart back in by accident.

  const currentShot = CAPTURE_SEQUENCE[currentShotIndex];

  // Front and side shots are taken with the phone turned upside down. The
  // words and buttons are turned to match, so they read the right way up
  // for the person holding it (in the phone's-own-camera test mode too;
  // Apple's camera screen itself can't be changed).
  // With the phone's own camera (the default since Dec 10, 2026) the page
  // BEFORE the camera is upside down, so people turn the phone to read it and
  // it is already in position when the camera opens. Apple's "Use Photo"
  // screen only reads the normal way up, so our photo check after it is shown
  // the normal way up too. The in-page camera (`native=0`) stays flipped.
  const flipped = currentShot.shotType !== 'top-down' && (!nativeProfile || !nativeReviewing);

  if (step === 'welcome') {
    return (
      <div className="min-h-screen bg-black flex flex-col items-center justify-center px-6 py-10 text-white">
        <div className="w-full max-w-sm space-y-6 text-center">
          <h1 className="text-3xl font-bold text-gray-100">Welcome to HANDSY!</h1>
          <div className="space-y-3 text-base text-gray-400">
            <p>This session is for validation testing only.</p>
            <p>Neither this photo session nor the sizes you get back are the finished product.</p>
            <p>Every round of testing makes HANDSY better, and your capture is part of that.</p>
            <p>Thank you for helping us build it!</p>
            {resumedCount > 0 && (
              <p className="text-gray-200">
                Welcome back! {resumedCount} of {fullPlan.length} photos are already saved, so you&apos;ll pick up where you left off.
              </p>
            )}
          </div>
          <button
            onClick={() => setStep(isFullCapture && !(resumedCount > 0 && haveSavedIntake) ? 'intake' : 'section-intro')}
            className="w-full rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 px-6 py-3 text-white font-semibold"
          >
            Let&apos;s start
          </button>
        </div>
      </div>
    );
  }

  function renderIntro(onDone: () => void, doneLabel: string) {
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

          {nativeProfile && currentShot.shotType !== 'top-down' && (
            <div className="rounded-xl p-4 border border-amber-400/60 bg-amber-400/10">
              <p className="text-base text-amber-100">
                <strong>Take a good look at the photo before you start!</strong> Once your phone&apos;s camera opens,
                these instructions won&apos;t be on screen. You can come back to them any time
                with &quot;See instructions again&quot;.
              </p>
            </div>
          )}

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
            onClick={onDone}
            className="w-full rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 px-6 py-3 text-white font-semibold"
          >
            {doneLabel}
          </button>

        </div>
      </div>
    );
  }

  if (step === 'intake') {
    return (
      <div className="min-h-screen bg-black flex flex-col items-center justify-center px-6 py-10 text-white">
        <div className="w-full max-w-sm space-y-6">
          <h1 className="text-xl font-bold text-gray-100">A couple quick questions before we start</h1>

          <div className="space-y-3">
            <p className="text-base text-gray-100">How do you size press on clients today? <span className="text-gray-400">(check any)</span></p>
            {SIZING_METHODS.map(([value, label]) => (
              <label key={value} className="flex items-center gap-3 text-base text-gray-300">
                <input
                  type="checkbox"
                  checked={sizingMethods.includes(value)}
                  onChange={() =>
                    setSizingMethods((cur) => (cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value]))
                  }
                />
                {label}
              </label>
            ))}
            {sizingMethods.includes('other') && (
              <input
                value={sizingOther}
                onChange={(e) => setSizingOther(e.target.value)}
                maxLength={300}
                placeholder="Tell us how"
                className="w-full rounded-lg bg-gray-900 border border-gray-700 p-2 text-base text-gray-100"
              />
            )}
          </div>

          <div className="space-y-3">
            <p className="text-base text-gray-100">
              Based on what you know so far about HANDSY, how likely are you to use it with your clients when it launches?
            </p>
            <ScaleOneToTen value={likelyBefore} onChange={setLikelyBefore} />
          </div>

          <button
            onClick={finishIntake}
            disabled={likelyBefore === null}
            className="w-full rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 px-6 py-3 text-white font-semibold disabled:opacity-40"
          >
            Continue
          </button>
        </div>
      </div>
    );
  }

  if (step === 'section-intro') {
    return renderIntro(() => setStep('capture'), SECTION_INTROS[currentShot.shotType].buttonLabel);
  }

  const uploadedCount = Object.values(outcomes).filter((o) => o === 'done').length;

  return (
    <main style={{ padding: '2rem' }}>
      {(step === 'capture' || step === 'review' || step === 'hand-switch') && (
        <div style={flipped ? { transform: 'rotate(180deg)' } : undefined}>
          <p style={{ marginBottom: '0.1rem', fontSize: '0.95rem', color: '#9ca3af' }}>
            {SECTION_INTROS[currentShot.shotType].title.replace(/ Shots$/, '')}
          </p>
          <p style={{ marginBottom: '1rem', fontSize: '2rem', fontWeight: 800, lineHeight: 1.1, letterSpacing: '0.02em' }}>
            {currentShot.hand.toUpperCase()} {currentShot.finger.toUpperCase()}
          </p>
          {/* Phone's-own-camera shots: the example photo again, in place of
              the written reminder, so they see what to line up. */}
          {nativeProfile && currentShot.shotType !== 'top-down' && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={SECTION_INTROS[currentShot.shotType].image}
              alt={SECTION_INTROS[currentShot.shotType].imageAlt}
              className="w-full rounded-2xl object-contain"
              style={{ maxHeight: '35vh', marginBottom: '1rem' }}
            />
          )}
          <button
            onClick={() => setShowIntro(true)}
            className="mb-4 rounded-lg border border-gray-500 px-3 py-2 text-sm text-gray-200"
          >
            See instructions again
          </button>
          {nativeProfile && currentShot.shotType !== 'top-down' ? (
            <NativeProfileCapture
              key={currentShotIndex}
              camera={nativeProfile}
              onPhotoTaken={handleNativePhoto}
              onReviewChange={setNativeReviewing}
              shotSpec={currentShot}
              debug={debug}
            />
          ) : (
            <LiveCaptureView
              onPhotoTaken={handlePhotoTaken}
              shotSpec={currentShot}
              debug={debug}
              lite={lite}
            />
          )}
        </div>
      )}

      {/* The section instructions, reopened from the camera screen. Sits over
          the camera so it stays on. */}
      {showIntro && step === 'capture' && (
        <div
          className="fixed inset-0 z-50 overflow-y-auto bg-black"
          style={flipped ? { transform: 'rotate(180deg)' } : undefined}
        >
          {renderIntro(() => setShowIntro(false), SECTION_INTROS[currentShot.shotType].buttonLabel)}
        </div>
      )}

      {/* Between the left and right hand. Sits over the camera so it stays on. */}
      {step === 'hand-switch' && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black text-white px-6"
          style={flipped ? { transform: 'rotate(180deg)' } : undefined}
        >
          <div className="w-full max-w-sm space-y-6 text-center">
            <p className="text-gray-400 text-base">Left hand done!</p>
            <h2 className="text-2xl font-bold">Now your RIGHT hand. Ready?</h2>
            <button
              onClick={() => setStep('capture')}
              className="w-full rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 px-6 py-3 text-white font-semibold"
            >
              Start right hand
            </button>
          </div>
        </div>
      )}

      {/* The review screen sits ON TOP of the camera view rather than
          replacing it, so the camera stays connected to the same view and
          the next shot starts straight away (removing and re-adding the
          view made phones hang on the next finger). */}
      {step === 'review' && review && (
        <div
          className="fixed inset-0 z-50 overflow-y-auto bg-black text-white"
          style={{ padding: '2rem', ...(flipped ? { transform: 'rotate(180deg)' } : {}) }}
        >
        <div className="max-w-md mx-auto space-y-4">
          <p style={{ fontWeight: 600, fontSize: '1.1rem' }}>{currentShot.label}</p>
          <p style={{ fontSize: '1rem' }}>Check your photo before you continue:</p>
          <ul style={{ fontSize: '1rem', color: '#d1d5db', paddingLeft: '1.25rem', listStyle: 'disc' }}>
            <li>It&apos;s the correct finger</li>
            {review.spec.shotType === 'top-down' ? (
              <>
                <li>The white paper fills the whole photo, edge to edge, with minimal table or background showing around it</li>
              </>
            ) : (
              <li>The whole nail is in the photo</li>
            )}
            <li>The nail is clear and sharp, not blurry</li>
          </ul>
          {/* Side and front-profile shots are taken with the phone turned
              upside down, so they are shown turned back the right way up
              (display only, as in the founder's review grid). */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={review.preview}
            alt="The photo you just took"
            className="w-full rounded-xl"
            style={review.spec.shotType !== 'top-down' ? { transform: 'rotate(180deg)' } : undefined}
          />
          <div className="flex gap-3">
            <button
              onClick={() => { setReview(null); setStep('capture'); }}
              className="flex-1 rounded-xl border border-gray-400 px-4 py-3 text-sm"
            >
              Retake
            </button>
            <button
              onClick={() => { const r = review; setReview(null); commitPhoto(r.file, r.hMatrix, r.spec); }}
              className="flex-1 rounded-xl bg-blue-600 hover:bg-blue-500 px-4 py-3 text-sm font-medium text-white"
            >
              Use this photo
            </button>
          </div>
        </div>
        </div>
      )}

      {step === 'complete' && (
        <CompletionPanel
          token={token}
          plan={fullPlan}
          outcomes={outcomes}
          outcomeRef={outcomeRef}
          uploadsRef={uploadsRef}
          payloadsRef={payloadsRef}
          errorsRef={errorsRef}
          startUpload={startUpload}
          askExtra={isFullCapture}
          intake={isFullCapture ? { sizingMethods, sizingOther: sizingOther.trim() || null, likelyBefore } : null}
        />
      )}
    </main>
  );
}

// Start- and end-of-capture questions (agreed Dec 10, 2026). The stored
// values are these short codes; the wording can change without breaking them.
const SIZING_METHODS: [string, string][] = [
  ['kit', 'I mail a sizing kit'],
  ['tape_coin', 'Clients measure with tape or a coin'],
  ['photos', 'Clients send photos'],
  ['virtual_tool', 'A virtual sizing tool or app'],
  ['in_person', 'I size them in person'],
  ['none_yet', "I don't make press ons for clients yet"],
  ['other', 'Other'],
];
const EASE_OPTIONS: [string, string][] = [
  ['very_easy', 'Very easy'],
  ['easy', 'Easy'],
  ['ok', 'OK'],
  ['difficult', 'Difficult'],
  ['very_difficult', 'Very difficult'],
];
const PREVENT_OPTIONS: [string, string][] = [
  ['too_long', 'It takes too long'],
  ['too_many_photos', 'Too many photos'],
  ['clients_cant', "My clients couldn't do it on their own"],
  ['instructions', 'The instructions were confusing'],
  ['camera_app', "The camera or app didn't work smoothly"],
  ['nothing', "Nothing, I'd use it as is"],
  ['other', 'Other'],
];

/** 1-10 buttons, two rows of five so they fit a phone. */
function ScaleOneToTen({ value, onChange }: { value: number | null; onChange: (n: number) => void }) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-5 gap-2">
        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => onChange(n)}
            className={`rounded-lg py-3 text-base font-semibold border ${value === n ? 'bg-blue-600 border-blue-500 text-white' : 'border-gray-600 text-gray-200'}`}
          >
            {n}
          </button>
        ))}
      </div>
      <div className="flex justify-between text-xs text-gray-400">
        <span>1 = not likely</span>
        <span>10 = definitely</span>
      </div>
    </div>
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
  askExtra,
  intake,
}: {
  token: string;
  plan: number[];
  outcomes: Record<number, ShotOutcome>;
  outcomeRef: React.MutableRefObject<Map<number, ShotOutcome>>;
  uploadsRef: React.MutableRefObject<Map<number, Promise<void>>>;
  payloadsRef: React.MutableRefObject<Map<number, PendingShot>>;
  errorsRef: React.MutableRefObject<Map<number, string>>;
  startUpload: (index: number, shot: PendingShot) => void;
  /** Full captures also ask how easy it was and what would stop them. */
  askExtra: boolean;
  /** Answers from the start-of-capture questions, sent with these. */
  intake: { sizingMethods: string[]; sizingOther: string | null; likelyBefore: number | null } | null;
}) {
  const [isFinishing, setIsFinishing] = useState(false);
  const [ease, setEase] = useState<string | null>(null);
  const [prevent, setPrevent] = useState<string[]>([]);
  const [preventOther, setPreventOther] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitted, setIsSubmitted] = useState(false);
  // "How do you like your press-ons to fit?" Asked once, before finishing.
  const [fitPreference, setFitPreference] = useState<string | null>(null);
  const [fitPreferenceNote, setFitPreferenceNote] = useState('');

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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fitPreference,
          fitPreferenceNote,
          ...(intake ?? {}),
          ...(askExtra ? { ease, prevent, preventOther: preventOther.trim() || null } : {}),
        }),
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

        <div className="bg-gray-800/50 rounded-xl p-4 border border-gray-700/50 space-y-3">
          <p className="text-sm font-medium text-gray-100">One quick question: how do you like your press-ons to fit?</p>
          {[
            ['snug', 'Snug: I size down when I\'m between sizes'],
            ['true', 'True to size'],
            ['roomy', 'Roomy: I size up when I\'m between sizes and then file'],
            ['other', 'Other'],
          ].map(([value, label]) => (
            <label key={value} className="flex items-center gap-3 text-sm text-gray-300">
              <input
                type="radio"
                name="fitPreference"
                value={value}
                checked={fitPreference === value}
                onChange={() => setFitPreference(value)}
                disabled={isFinishing}
              />
              {label}
            </label>
          ))}
          {fitPreference && (
            <textarea
              value={fitPreferenceNote}
              onChange={(e) => setFitPreferenceNote(e.target.value)}
              disabled={isFinishing}
              maxLength={500}
              rows={2}
              placeholder={fitPreference === 'other' ? 'Tell us how you like them to fit' : 'Anything to add? (optional)'}
              className="w-full rounded-lg bg-gray-900 border border-gray-700 p-2 text-sm text-gray-100"
            />
          )}
        </div>

        {askExtra && (
          <div className="bg-gray-800/50 rounded-xl p-4 border border-gray-700/50 space-y-3">
            <p className="text-sm font-medium text-gray-100">How easy or difficult was the capture process?</p>
            {EASE_OPTIONS.map(([value, label]) => (
              <label key={value} className="flex items-center gap-3 text-sm text-gray-300">
                <input type="radio" name="ease" checked={ease === value} onChange={() => setEase(value)} disabled={isFinishing} />
                {label}
              </label>
            ))}
          </div>
        )}

        {askExtra && (
          <div className="bg-gray-800/50 rounded-xl p-4 border border-gray-700/50 space-y-3">
            <p className="text-sm font-medium text-gray-100">
              What, if anything, would prevent you from using this capture process with your customers? <span className="text-gray-400 font-normal">(check any)</span>
            </p>
            {PREVENT_OPTIONS.map(([value, label]) => (
              <label key={value} className="flex items-center gap-3 text-sm text-gray-300">
                <input
                  type="checkbox"
                  checked={prevent.includes(value)}
                  onChange={() => setPrevent((cur) => (cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value]))}
                  disabled={isFinishing}
                />
                {label}
              </label>
            ))}
            {prevent.includes('other') && (
              <input
                value={preventOther}
                onChange={(e) => setPreventOther(e.target.value)}
                maxLength={300}
                placeholder="Tell us what"
                disabled={isFinishing}
                className="w-full rounded-lg bg-gray-900 border border-gray-700 p-2 text-sm text-gray-100"
              />
            )}
          </div>
        )}

        {submitError && (
          <p className="text-red-400 text-sm text-center">{submitError}</p>
        )}

        <button
          onClick={handleFinish}
          disabled={isFinishing || !fitPreference}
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
