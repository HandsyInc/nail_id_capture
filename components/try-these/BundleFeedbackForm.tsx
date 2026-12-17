'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { FeedbackSurvey } from '@/components/try-these/FeedbackSurvey';

import {
  APPLICATION_METHODS,
  CANDIDATE_REFS,
  DIFFERENCE_WHERE,
  PARTICIPANT_TIP_LABEL,
  CUSTOMIZES_CUTICLE_LABEL,
  FAILURE_REASON_GROUPS,
  FIT_FAILURE_REASONS,
  FIT_LEVELS,
  ISSUE_WHERE,
  SIZING_HABITS,
  USUAL_SIZE_CHOICES,
  WEAR_AS_IS,
  type CandidateRef,
  type FitLevel,
} from '@/lib/try-these-feedback';
import * as L from '@/lib/try-these-participant-labels';
import {
  submitBundledValidationFeedback,
  type BundleSubmitState,
} from '@/app/try-these/set/[bundleToken]/actions';

/**
 * Consolidated Try These feedback form: one finger at a time (Dec 17 2026).
 *
 * WHAT CHANGED vs the single long page: only how it is shown. Every input keeps
 * its field name and stored value, every finger stays on the page (hidden unless
 * it is the one being answered), and the same single submit sends the same
 * FormData to the same server action. So save-and-resume, the stored answer
 * structure, scoring and the founder review pages are untouched.
 *
 * Screens: Home (a card per style) -> one finger at a time -> About you ->
 * Review and send. Progress is worked out from the answers on the page.
 *
 * The one required answer ("wear it exactly as it is?", for a tip rated Fits well
 * or Close) used to rely on the browser's `required`, which cannot point at a
 * hidden field. The form now checks it itself and jumps to the tip.
 *
 * The "stuck Sending..." fix is kept: the action runs inside useTransition, so
 * isPending is true only while the request is in flight.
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

// ---------------------------------------------------------------------------
// Answers in progress (Dec 16 2026)
//
// A tester has up to ~80 tips to rate, across more than one sitting, on a
// phone that reloads background tabs. Until now every unsent answer lived only
// in the open page. Answers are now kept in this browser's own storage as she
// goes and put back when she reopens the same link on the same device. Nothing
// is sent anywhere until she presses Submit, and what is saved to the database
// is unchanged.
//
// Safety: the saved answers are only put back onto the same tips (the tip
// labels on the page must match exactly). If storage is unavailable the form
// works as before and says so. Photos are not kept.

const DRAFT_KEY_PREFIX = 'handsy-try-these-draft:v1:';

/** Every answer currently on the page, as name/value pairs (no photos, no tip labels). */
function draftEntries(form: HTMLFormElement): [string, string][] {
  const out: [string, string][] = [];
  new FormData(form).forEach((value, key) => {
    if (typeof value !== 'string' || value === '' || key.endsWith('.label')) return;
    out.push([key, value]);
  });
  return out;
}

/** The tips this page is showing, in order. A saved draft is only reused on an identical set. */
function tipSignature(form: HTMLFormElement): string {
  const parts: string[] = [];
  for (const el of Array.from(form.elements)) {
    const input = el as HTMLInputElement;
    if (input.type === 'hidden' && input.name.endsWith('.label')) parts.push(`${input.name}=${input.value}`);
  }
  return parts.join('|');
}

const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Put saved answers back by pressing the same controls she pressed. Done in
 * passes, because follow-up questions only exist once the answer before them
 * is in (the wear-as-is question appears after "Fits well", and so on).
 */
async function replayDraft(form: HTMLFormElement, entries: [string, string][]): Promise<number> {
  let applied = 0;
  for (let pass = 0; pass < 8; pass++) {
    let changed = 0;
    const byName = new Map<string, Element[]>();
    for (const el of Array.from(form.elements)) {
      const n = (el as HTMLInputElement).name;
      if (!n) continue;
      const list = byName.get(n);
      if (list) list.push(el);
      else byName.set(n, [el]);
    }
    for (const [name, value] of entries) {
      const els = byName.get(name);
      if (!els) {
        // A second usual / known-good size lives behind "add a second size".
        const m = name.match(/^(.*(?:usualSize|knownGoodSize))2$/);
        const first = m ? byName.get(`${m[1]}1`)?.[0] : undefined;
        const btn = first?.parentElement?.querySelector('button[type="button"]') as HTMLButtonElement | null;
        if (btn && !btn.disabled) {
          btn.click();
          changed++;
        }
        continue;
      }
      const first = els[0] as HTMLInputElement;
      if (first.tagName === 'INPUT' && (first.type === 'radio' || first.type === 'checkbox')) {
        const target = (els as HTMLInputElement[]).find((e) => e.value === value);
        if (target && !target.checked && !target.disabled) {
          target.click();
          changed++;
        }
      } else if (first.tagName === 'INPUT' && first.type === 'file') {
        continue;
      } else {
        const field = first as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
        if (field.value !== value) {
          field.value = value;
          if (field.value === value) changed++;
        }
      }
    }
    applied += changed;
    if (changed === 0) break;
    await nextTick();
  }
  return applied;
}

// ---------------------------------------------------------------------------
// Progress, worked out from the answers currently on the page.
//
// A tip is "rated" when it has a fit answer or is marked "Don't have it". A
// finger is "done" when every tip on it is rated and every required "wear it as
// it is?" is answered. This only drives the progress display and the Send
// button: it adds no rule to the stored data. `answered` mirrors the server's
// own test for whether a style has anything to save.

type FingerStatus = {
  touched: boolean;
  done: boolean;
  wearMissing: CandidateRef[];
  rated: number;
  total: number;
};
type ShapeStatus = {
  answered: boolean;
  notTried: boolean;
  doneCount: number;
  total: number;
  fingers: Record<string, FingerStatus>;
};
type StatusMap = Record<string, ShapeStatus>;

function computeStatus(form: HTMLFormElement, shapes: BundleShape[]): StatusMap {
  const vals = new Map<string, string>();
  new FormData(form).forEach((v, k) => {
    if (typeof v === 'string' && v !== '') vals.set(k, v);
  });
  const out: StatusMap = {};
  for (const s of shapes) {
    if (s.submitted || s.fingers.length === 0) continue;
    const notTried = vals.get(`${s.rowToken}.styleNotTried`) === 'on';
    const fingers: Record<string, FingerStatus> = {};
    let doneCount = 0;
    let answered = false;
    for (const f of s.fingers) {
      const p = `${s.rowToken}.${f.handFinger}`;
      const refs = CANDIDATE_REFS.slice(0, f.options.length);
      let rated = 0;
      const wearMissing: CandidateRef[] = [];
      for (const c of refs) {
        const v = vals.get(`${p}.${c}.verdict`);
        if (v === 'fits' || v === 'close' || v === 'no_fit') {
          rated++;
          if (v !== 'no_fit' && !vals.get(`${p}.${c}.wearAsIs`)) wearMissing.push(c);
        } else if (vals.get(`${p}.${c}.notOwned`) === 'on') {
          rated++;
        }
      }
      const touched =
        rated > 0 ||
        vals.has(`${p}.preference`) ||
        vals.has(`${p}.usualSize1`) ||
        vals.has(`${p}.usualSize2`) ||
        vals.get(`${p}.noUsualSize`) === 'on';
      const done = refs.length > 0 && rated === refs.length && wearMissing.length === 0;
      if (done) doneCount++;
      if (touched) answered = true;
      fingers[f.handFinger] = { touched, done, wearMissing, rated, total: refs.length };
    }
    out[s.rowToken] = { answered, notTried, doneCount, total: s.fingers.length, fingers };
  }
  return out;
}

/** The first tip, in page order, that is rated Fits well / Close with no "wear it as it is?" answer. */
function findMissingWear(
  status: StatusMap,
  shapes: BundleShape[],
): { rowToken: string; hf: string; cand: CandidateRef; s: number; f: number } | null {
  for (let s = 0; s < shapes.length; s++) {
    const st = status[shapes[s].rowToken];
    if (!st || st.notTried || !st.answered) continue; // not being sent
    for (let f = 0; f < shapes[s].fingers.length; f++) {
      const fs = st.fingers[shapes[s].fingers[f].handFinger];
      if (fs && fs.wearMissing.length > 0) {
        return { rowToken: shapes[s].rowToken, hf: shapes[s].fingers[f].handFinger, cand: fs.wearMissing[0], s, f };
      }
    }
  }
  return null;
}

/** Tell the form's own listeners (progress, draft saving) that something changed. */
function pokeForm(el: Element | null) {
  setTimeout(() => el?.closest('form')?.dispatchEvent(new Event('change', { bubbles: true })), 0);
}

type View =
  | { k: 'home' }
  | { k: 'finger'; s: number; f: number }
  | { k: 'about' }
  | { k: 'review' };

const VIEW_KEY_PREFIX = 'handsy-try-these-view:v1:';

const FORM_CSS = `
.hf-root{font-size:1rem;line-height:1.4}
.hf-root button{font:inherit}
.hf-card{border:1px solid #374151;border-radius:12px;padding:14px;margin:12px 0}
.hf-card.done{border-color:#14532d;background:rgba(21,128,61,.12)}
.hf-card.warn{border-color:#92400e;background:rgba(180,83,9,.12)}
.hf-dim{color:#9ca3af;font-size:.86rem}
.hf-q{font-weight:600;font-size:.95rem;margin:12px 0 6px}
.hf-sub{font-weight:400;color:#9ca3af;font-size:.82rem}
.hf-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.hf-stack{display:grid;grid-template-columns:1fr;gap:8px}
.hf-chips{display:flex;flex-wrap:wrap;gap:8px}
.hf-opt{position:relative;display:block}
.hf-opt input{position:absolute;opacity:0;width:1px;height:1px;pointer-events:none}
.hf-opt span{display:flex;align-items:center;justify-content:center;text-align:center;min-height:50px;padding:10px 8px;border:1px solid #374151;border-radius:12px;background:#111827;color:#e5e7eb;font-weight:600;font-size:.95rem;cursor:pointer;-webkit-tap-highlight-color:transparent}
.hf-opt input:checked + span{background:#4f46e5;border-color:#818cf8;color:#fff}
.hf-opt.good input:checked + span{background:#15803d;border-color:#4ade80}
.hf-opt.grey input:checked + span{background:#374151;border-color:#9ca3af}
.hf-opt input:disabled + span{opacity:.55;cursor:default}
.hf-opt input:focus-visible + span{outline:2px solid #93c5fd}
.hf-chip span{min-height:42px;border-radius:999px;padding:8px 14px;font-weight:500;font-size:.9rem}
.hf-btn{display:block;width:100%;min-height:52px;padding:12px;border:1px solid #374151;border-radius:12px;background:#111827;color:#fff;font-weight:600;font-size:1rem;cursor:pointer}
.hf-btn.primary{background:#4f46e5;border-color:#818cf8}
.hf-btn.go{background:#15803d;border-color:#4ade80}
.hf-btn.ghost{background:transparent;color:#cbd5e1}
.hf-btn:disabled{opacity:.5;cursor:default}
.hf-link{background:none;border:none;color:#93c5fd;padding:10px 0;font-size:.92rem;cursor:pointer}
.hf-bar{height:8px;border-radius:99px;background:#243049;overflow:hidden;margin:8px 0}
.hf-bar i{display:block;height:100%;background:#6366f1}
.hf-bar.ok i{background:#22c55e}
.hf-fingername{font-size:1.9rem;font-weight:800;line-height:1.15;margin:4px 0 8px;color:#fff}
.hf-try{font-size:1rem;font-weight:600;color:#e5e7eb;margin:0 0 6px}
.hf-top{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px}
.hf-back{background:none;border:none;color:#93c5fd;font-size:1rem;padding:8px 4px;cursor:pointer}
.hf-dots{display:flex;gap:4px;margin:4px 0 10px}
.hf-dot{flex:1;height:16px;border:none;border-radius:6px;background:#374151;padding:0;cursor:pointer}
.hf-dot.d{background:#22c55e}
.hf-dot.w{background:#f59e0b}
.hf-dot.cur{box-shadow:0 0 0 2px #818cf8}
.hf-tip{border:1px solid #374151;border-radius:12px;padding:12px;margin:12px 0}
.hf-tip.done{border-color:#14532d}
.hf-tip.flag{border-color:#f87171;box-shadow:0 0 0 2px rgba(248,113,113,.4)}
.hf-tipname{margin:0 0 8px;font-size:1rem}
.hf-sum{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:4px 10px;width:100%;text-align:left;background:none;border:none;color:inherit;padding:2px 0;cursor:pointer}
.hf-ok{color:#4ade80;font-size:.88rem}
.hf-edit{color:#93c5fd;font-size:.85rem}
.hf-help{background:none;border:1px solid #4b5563;color:#9ca3af;border-radius:99px;width:28px;height:28px;font-size:.85rem;cursor:pointer;float:right}
.hf-hints{font-size:.84rem;color:#9ca3af;margin:6px 0 8px;padding-left:1.1rem}
.hf-where{margin:6px 0 2px;padding:8px 10px;border-left:3px solid #4f46e5}
.hf-err{color:#fca5a5;font-size:.88rem;margin:6px 0 0}
.hf-details>summary{cursor:pointer;color:#93c5fd;font-size:.92rem;padding:10px 0;list-style:none}
.hf-details>summary::-webkit-details-marker{display:none}
.hf-fgrid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.hf-f{display:block;text-align:left;padding:10px;border-radius:10px;border:1px solid #14532d;background:rgba(21,128,61,.14);color:inherit;font-size:.9rem;cursor:pointer}
.hf-f.blank{border-color:#92400e;background:rgba(180,83,9,.16)}
`;

export function BundleFeedbackForm({
  bundleToken,
  clientName,
  shapes,
  resultLinkToken,
  surveyDone = false,
}: {
  bundleToken: string;
  clientName: string;
  shapes: BundleShape[];
  resultLinkToken: string | null;
  /** End-of-feedback questions already answered for this link. */
  surveyDone?: boolean;
}) {
  const [isPending, startTransition] = useTransition();
  const [state, setState] = useState<BundleSubmitState>({ status: 'idle' });

  // Answers in progress: see the note above draftEntries().
  const formRef = useRef<HTMLFormElement>(null);
  const pendingRef = useRef(false);
  const sentRef = useRef(false);
  const viewReadyRef = useRef(false);
  const firstViewRef = useRef(true);
  const [canSave, setCanSave] = useState<boolean | null>(null);
  const [restored, setRestored] = useState(false);
  const [status, setStatus] = useState<StatusMap>({});
  const [view, setView] = useState<View>({ k: 'home' });
  const [notTriedMap, setNotTriedMap] = useState<Record<string, boolean>>({});
  const [flag, setFlag] = useState<{ rowToken: string; hf: string; cand: CandidateRef } | null>(null);
  const [restoreSeq, setRestoreSeq] = useState(0);
  const [confirmAnyway, setConfirmAnyway] = useState(false);
  const [homeNote, setHomeNote] = useState('');
  const sentSummary = useRef<{ shape: string; fingers: number; notTried: boolean }[]>([]);
  pendingRef.current = isPending;

  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const key = DRAFT_KEY_PREFIX + bundleToken;
    let alive = true;
    let restoring = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let storageOk = false;
    try {
      window.localStorage.setItem(`${key}:probe`, '1');
      window.localStorage.removeItem(`${key}:probe`);
      storageOk = true;
    } catch {
      storageOk = false;
    }
    setCanSave(storageOk);

    const refresh = () => {
      try {
        if (alive) setStatus(computeStatus(form, shapes));
      } catch {
        /* the progress display is a convenience; never let it break the form */
      }
    };
    const save = () => {
      timer = null;
      // While sending, the controls are switched off and would read as empty.
      if (!storageOk || restoring || sentRef.current || pendingRef.current || !form.isConnected) return;
      try {
        const entries = draftEntries(form);
        if (entries.length === 0) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), tips: tipSignature(form), entries }));
      } catch {
        /* storage full or blocked: the form still works, just without saving */
      }
    };
    const onEdit = () => {
      // Putting saved answers back presses hundreds of controls; count once at the end, not after each.
      if (restoring) return;
      refresh();
      // Some controls switch off or on after React re-renders; count again once that has settled.
      setTimeout(refresh, 80);
      setFlag(null);
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, 300);
    };
    const flush = () => {
      if (timer) {
        clearTimeout(timer);
        save();
      }
    };

    (async () => {
      if (storageOk) {
        try {
          const raw = window.localStorage.getItem(key);
          if (raw) {
            const draft = JSON.parse(raw) as { tips?: string; entries?: [string, string][] };
            if (draft && draft.tips === tipSignature(form) && Array.isArray(draft.entries) && draft.entries.length > 0) {
              restoring = true;
              const n = await replayDraft(form, draft.entries);
              restoring = false;
              if (alive && n > 0) {
                setRestored(true);
                setRestoreSeq((x) => x + 1);
              }
            } else {
              // Saved against different tips: never put answers back onto another tip.
              window.localStorage.removeItem(key);
            }
          }
        } catch {
          restoring = false;
        }
      }
      refresh();
      // Come back to the screen she was on, if it still makes sense.
      if (alive) {
        try {
          const rawView = storageOk ? window.localStorage.getItem(VIEW_KEY_PREFIX + bundleToken) : null;
          const v = rawView ? (JSON.parse(rawView) as View) : null;
          if (v && v.k === 'finger' && shapes[v.s] && shapes[v.s].fingers[v.f] && !shapes[v.s].submitted) setView(v);
          else if (v && (v.k === 'about' || v.k === 'review')) setView(v);
        } catch {
          /* start at Home */
        }
        viewReadyRef.current = true;
      }
    })();

    form.addEventListener('input', onEdit);
    form.addEventListener('change', onEdit);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', flush);
    return () => {
      flush();
      alive = false;
      form.removeEventListener('input', onEdit);
      form.removeEventListener('change', onEdit);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', flush);
    };
    // The tips on a link never change while it is open, so this runs once per link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bundleToken]);

  // Remember which screen she was on, and start each screen at the top.
  useEffect(() => {
    if (firstViewRef.current) {
      firstViewRef.current = false;
      return;
    }
    if (viewReadyRef.current) {
      try {
        window.localStorage.setItem(VIEW_KEY_PREFIX + bundleToken, JSON.stringify(view));
      } catch {
        /* not essential */
      }
    }
    window.scrollTo({ top: 0 });
  }, [view, bundleToken]);

  function goFinger(s: number, f: number) {
    setFlag(null);
    setConfirmAnyway(false);
    setHomeNote('');
    setView({ k: 'finger', s, f });
  }
  function goHome(note = '') {
    setConfirmAnyway(false);
    setHomeNote(note);
    setView({ k: 'home' });
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isPending || state.status === 'success') return; // no duplicate writes

    const form = e.currentTarget;
    const formData = new FormData(form);

    // The one required answer. The form checks it itself because the browser
    // cannot point at a field on a hidden screen.
    const st = computeStatus(form, shapes);
    const missing = findMissingWear(st, shapes);
    if (missing) {
      setConfirmAnyway(false);
      setFlag({ rowToken: missing.rowToken, hf: missing.hf, cand: missing.cand });
      setView({ k: 'finger', s: missing.s, f: missing.f });
      return;
    }
    sentSummary.current = shapes
      .filter((sh) => st[sh.rowToken] && (st[sh.rowToken].notTried || st[sh.rowToken].answered))
      .map((sh) => ({
        shape: sh.shape,
        fingers: st[sh.rowToken].doneCount,
        notTried: st[sh.rowToken].notTried,
      }));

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
          message: `Your ${count} photo${count === 1 ? '' : 's'} total ${(total / 1048576).toFixed(1)} MB, which is too large to send at once (limit ${(MAX_PHOTO_BYTES / 1048576).toFixed(1)} MB). Remove a few and send again. Your written answers are still here.`,
        });
        return;
      }

      const result = await submitBundledValidationFeedback(
        bundleToken,
        { status: 'idle' },
        formData,
      );
      if (result.status === 'success') {
        // Sent: the answers are in the database now, so the copy on this device goes.
        sentRef.current = true;
        try {
          window.localStorage.removeItem(DRAFT_KEY_PREFIX + bundleToken);
          window.localStorage.removeItem(VIEW_KEY_PREFIX + bundleToken);
        } catch {
          /* nothing to clear */
        }
      }
      setState(result);
      if (result.status === 'success') window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  if (state.status === 'success') {
    const sent = sentSummary.current.filter((x) => state.savedShapes.includes(x.shape.toUpperCase()) || state.savedShapes.includes(x.shape));
    return (
      <div className="hf-root" style={{ padding: '1rem 0' }}>
        <style dangerouslySetInnerHTML={{ __html: FORM_CSS }} />
        <h2 style={{ fontSize: '1.4rem' }}>✅ Thank you, feedback sent</h2>
        <div className="hf-card done">
          <p style={{ fontWeight: 600, margin: 0 }}>Sent</p>
          <ul style={{ margin: '0.4rem 0 0', paddingLeft: '1.1rem' }}>
            {state.savedShapes.map((sName) => {
              const info = sent.find((x) => x.shape.toUpperCase() === String(sName).toUpperCase());
              return (
                <li key={sName}>
                  {styleName(String(sName))}
                  {info ? (info.notTried ? ': marked as not tried' : `: ${info.fingers} finger${info.fingers === 1 ? '' : 's'} complete`) : ''}
                </li>
              );
            })}
          </ul>
          {state.skippedShapes.length > 0 && (
            <p className="hf-dim" style={{ margin: '0.4rem 0 0' }}>
              Already sent earlier and left unchanged: {state.skippedShapes.map(styleName).join(', ')}.
            </p>
          )}
        </div>
        {state.openShapes.length > 0 && (
          <div className="hf-card warn">
            <p style={{ fontWeight: 600, margin: 0 }}>Still to do: {state.openShapes.map(styleName).join(', ')}</p>
            <p className="hf-dim" style={{ margin: '0.3rem 0 0' }}>
              Come back to this same link on this phone to add {state.openShapes.length === 1 ? 'it' : 'them'} once you&apos;ve tried
              {state.openShapes.length === 1 ? ' it' : ' them'}.
            </p>
          </div>
        )}
        {state.openShapes.length === 0 && (
          <FeedbackSurvey bundleToken={bundleToken} alreadyAnswered={surveyDone} />
        )}
        <FittingList shapes={shapes} resultLinkToken={resultLinkToken} />
      </div>
    );
  }

  // ---- derived for the screens ------------------------------------------------
  const live = shapes
    .map((sh, i) => ({ sh, i, st: status[sh.rowToken] }))
    .filter((x) => !x.sh.submitted && x.sh.fingers.length > 0);
  const sendable = live.filter((x) => x.st && (x.st.notTried || x.st.answered));
  const blanks: { s: number; f: number; shape: string; label: string }[] = [];
  for (const x of sendable) {
    if (x.st.notTried) continue;
    x.sh.fingers.forEach((fg, fi) => {
      if (!x.st.fingers[fg.handFinger]?.done) blanks.push({ s: x.i, f: fi, shape: x.sh.shape, label: fg.label });
    });
  }
  const firstOpenFinger = (si: number) => {
    const st = status[shapes[si].rowToken];
    const idx = shapes[si].fingers.findIndex((fg) => !st?.fingers[fg.handFinger]?.done);
    return idx === -1 ? 0 : idx;
  };
  const aboutAnswered = (() => {
    const f = formRef.current;
    if (!f) return false;
    let any = false;
    new FormData(f).forEach((v, k) => {
      if (k.startsWith('__wearer.') && typeof v === 'string' && v !== '') any = true;
    });
    return any;
  })();

  const isFinger = (si: number, fi: number) => view.k === 'finger' && view.s === si && view.f === fi;
  const anyFingerShown = view.k === 'finger';

  return (
    <form
      onSubmit={handleSubmit}
      ref={formRef}
      className="hf-root"
      noValidate
      onKeyDown={(e) => {
        // Pressing Return in a text box must never send the feedback.
        if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') e.preventDefault();
      }}
    >
      <style dangerouslySetInnerHTML={{ __html: FORM_CSS }} />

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

      {/* ---------------- HOME ---------------- */}
      {view.k === 'home' && (
        <div>
          <h1 style={{ fontSize: '1.3rem', margin: '0 0 0.4rem' }}>Try These — {clientName}</h1>
          <p className="hf-dim" style={{ margin: '0 0 0.6rem' }}>{L.HOME_INTRO}</p>
          {canSave === true && (
            <p className="hf-dim" style={{ margin: '0 0 0.6rem' }}>
              {restored ? (
                <strong style={{ color: '#34d399' }}>Welcome back. Your earlier answers are filled in. </strong>
              ) : (
                <span style={{ color: '#34d399' }}>✓ Saved on this phone as you go. </span>
              )}
              Photos aren&apos;t saved until you send.
            </p>
          )}
          {canSave === false && (
            <p style={{ fontSize: '0.85rem', color: '#fbbf24', margin: '0 0 0.6rem' }}>
              This browser can&apos;t save answers in progress, so keep this page open until you send.
            </p>
          )}
          {homeNote && (
            <p style={{ fontSize: '0.9rem', color: '#34d399', margin: '0 0 0.6rem' }}>{homeNote}</p>
          )}
          <details className="hf-details" style={{ border: '1px solid #374151', borderRadius: 12, padding: '0 14px' }}>
            <summary>{L.CHECK_FIT_TITLE}</summary>
            <ul className="hf-hints" style={{ marginTop: 0 }}>
              {L.CHECK_FIT_LINES.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </details>

          {shapes.map((sh, si) => {
            const st = status[sh.rowToken];
            if (sh.submitted) {
              return (
                <div key={sh.rowToken} className="hf-card done">
                  <div className="hf-top">
                    <b>{sh.shape}</b>
                    <span style={{ color: '#4ade80', fontSize: '0.88rem' }}>✓ Sent</span>
                  </div>
                  <p className="hf-dim" style={{ margin: 0 }}>Already sent. It won&apos;t be changed.</p>
                </div>
              );
            }
            if (sh.fingers.length === 0) {
              return (
                <div key={sh.rowToken} className="hf-card">
                  <b>{sh.shape}</b>
                  <p className="hf-dim" style={{ margin: '0.3rem 0 0' }}>Nothing to try for this style.</p>
                </div>
              );
            }
            const notTried = !!notTriedMap[sh.rowToken];
            const done = st?.doneCount ?? 0;
            const started = (st?.answered ?? false) || done > 0;
            const pct = Math.round((done / sh.fingers.length) * 100);
            return (
              <div key={sh.rowToken} className={`hf-card ${notTried || done === sh.fingers.length ? 'done' : ''}`}>
                <div className="hf-top">
                  <b>{sh.shape}</b>
                  <span className="hf-dim">
                    {notTried
                      ? 'Marked as not tried'
                      : started
                        ? `${done} of ${sh.fingers.length} fingers`
                        : 'Not started'}
                  </span>
                </div>
                {!notTried && (
                  <>
                    <div className={`hf-bar ${done === sh.fingers.length ? 'ok' : ''}`}>
                      <i style={{ width: `${pct}%` }} />
                    </div>
                    <button type="button" className="hf-btn primary" onClick={() => goFinger(si, started ? firstOpenFinger(si) : 0)}>
                      {started ? `Continue ${sh.shape}` : `Start ${sh.shape}`}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="hf-link"
                  onClick={() => setNotTriedMap((m) => ({ ...m, [sh.rowToken]: !m[sh.rowToken] }))}
                  onClickCapture={() => pokeForm(formRef.current)}
                >
                  {notTried ? 'Undo: I do have this style' : "I don't have this style"}
                </button>
              </div>
            );
          })}

          <div className={`hf-card ${aboutAnswered ? 'done' : ''}`}>
            <div className="hf-top">
              <b>{L.ABOUT_TITLE}</b>
              <span className="hf-dim">{aboutAnswered ? '✓ Answered' : 'Optional · do this last'}</span>
            </div>
            <button type="button" className="hf-btn" onClick={() => setView({ k: 'about' })}>
              {aboutAnswered ? 'Change my answers' : 'Open'}
            </button>
          </div>

          <button type="button" className="hf-btn go" style={{ marginTop: '1rem' }} onClick={() => { setConfirmAnyway(false); setView({ k: 'review' }); }}>
            Review and send
          </button>
        </div>
      )}

      {/* ---------------- ABOUT YOU (answers stay on the page) ---------------- */}
      <div style={{ display: view.k === 'about' ? 'block' : 'none' }}>
        <div className="hf-top">
          <button type="button" className="hf-back" onClick={() => goHome()}>‹ Home</button>
          <span className="hf-dim">✓ Saved</span>
        </div>
        <AboutYou disabled={isPending} onDone={() => goHome()} />
      </div>

      {/* ---------------- ONE FINGER AT A TIME (every finger stays on the page) ---------------- */}
      {shapes.map((shape, si) => (
        <ShapePanel
          key={shape.rowToken}
          shape={shape}
          si={si}
          shown={anyFingerShown}
          isFinger={isFinger}
          shapeStatus={status[shape.rowToken]}
          notTried={!!notTriedMap[shape.rowToken]}
          setNotTried={(v) => setNotTriedMap((m) => ({ ...m, [shape.rowToken]: v }))}
          disabled={isPending}
          flag={flag}
          restoreSeq={restoreSeq}
          goFinger={goFinger}
          goHome={goHome}
          goReview={() => setView({ k: 'review' })}
          lastShape={si === shapes.length - 1}
        />
      ))}

      {/* ---------------- REVIEW AND SEND ---------------- */}
      {view.k === 'review' && (
        <div>
          <div className="hf-top">
            <button type="button" className="hf-back" onClick={() => goHome()}>‹ Home</button>
            <b>Review and send</b>
          </div>
          {live.map((x) => {
            const st = x.st;
            const notTried = !!notTriedMap[x.sh.rowToken];
            return (
              <div key={x.sh.rowToken} className="hf-card">
                <div className="hf-top">
                  <b>{x.sh.shape}</b>
                  <span className="hf-dim">
                    {notTried
                      ? 'Marked as not tried'
                      : !st?.answered
                        ? 'Not started'
                        : `${st.doneCount} of ${x.sh.fingers.length} fingers`}
                  </span>
                </div>
                {notTried ? (
                  <p className="hf-dim" style={{ margin: 0 }}>We&apos;ll record that this style wasn&apos;t tried.</p>
                ) : !st?.answered ? (
                  <p className="hf-dim" style={{ margin: 0 }}>It stays open on this link, so you can do it later.</p>
                ) : (
                  <div className="hf-fgrid">
                    {x.sh.fingers.map((fg, fi) => {
                      const done = st.fingers[fg.handFinger]?.done;
                      return (
                        <button key={fg.handFinger} type="button" className={`hf-f ${done ? '' : 'blank'}`} onClick={() => goFinger(x.i, fi)}>
                          {done ? '✓' : '⚠'} {fg.label}
                          {!done && <span className="hf-dim"> · blank</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          {shapes.some((sh) => sh.submitted) && (
            <p className="hf-dim">
              Already sent: {shapes.filter((sh) => sh.submitted).map((sh) => sh.shape).join(', ')}.
            </p>
          )}

          {sendable.length === 0 ? (
            <div className="hf-card warn">
              <p style={{ margin: 0 }}>Nothing to send yet. Answer at least one finger, or mark a style as not tried.</p>
            </div>
          ) : blanks.length === 0 ? (
            <>
              <p className="hf-dim">Sending is final for each style you&apos;ve answered.</p>
              <button type="submit" className="hf-btn go" disabled={isPending}>
                {isPending ? 'Sending…' : 'Send'}
              </button>
            </>
          ) : (
            <>
              <div className="hf-card warn">
                <p style={{ margin: 0, color: '#fbbf24' }}>
                  <b>Still blank:</b> {blanks.map((b) => `${b.shape} ${b.label}`).join(', ')}.
                </p>
                <p className="hf-dim" style={{ margin: '0.4rem 0 0' }}>
                  Once a style is sent, its blank fingers can&apos;t be added later.
                </p>
              </div>
              <button type="button" className="hf-btn primary" onClick={() => goFinger(blanks[0].s, blanks[0].f)}>
                Answer {blanks[0].label} ({blanks[0].shape})
              </button>
              {!confirmAnyway ? (
                <button type="button" className="hf-link" onClick={() => setConfirmAnyway(true)}>
                  Send anyway, leave those blank…
                </button>
              ) : (
                <div className="hf-card warn">
                  <p style={{ margin: 0 }}>
                    Send now and leave {blanks.length} finger{blanks.length === 1 ? '' : 's'} blank for good?
                  </p>
                  <div className="hf-grid" style={{ marginTop: 10 }}>
                    <button type="button" className="hf-btn ghost" onClick={() => setConfirmAnyway(false)}>
                      Go back
                    </button>
                    <button type="submit" className="hf-btn" disabled={isPending}>
                      {isPending ? 'Sending…' : 'Yes, send'}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
          {canSave === true && (
            <p className="hf-dim" style={{ marginTop: 12 }}>
              Not ready? Close this page. Your answers are saved on this phone, so open this same link to carry on.
            </p>
          )}
        </div>
      )}
    </form>
  );
}

// ---------------------------------------------------------------------------

/** A big tappable choice that is really a radio or checkbox (so the stored answers are unchanged). */
function Opt({
  type,
  name,
  value,
  checked,
  onChange,
  disabled,
  cls = '',
  onLabelClick,
  children,
}: {
  type: 'radio' | 'checkbox';
  name: string;
  value?: string;
  checked?: boolean;
  onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void;
  disabled?: boolean;
  cls?: string;
  onLabelClick?: () => void;
  children: React.ReactNode;
}) {
  const controlled = checked !== undefined ? { checked } : {};
  // Only send a `value` when one is meant. Passing `value={undefined}` makes React write value="",
  // which a ticked box would then submit as an empty answer instead of the browser's "on".
  const withValue = value !== undefined ? { value } : {};
  return (
    <label className={`hf-opt ${cls}`} onClick={onLabelClick}>
      <input type={type} name={name} disabled={disabled} onChange={onChange ?? (() => {})} {...withValue} {...controlled} />
      <span>{children}</span>
    </label>
  );
}

// ---------------------------------------------------------------------------

function ShapePanel({
  shape,
  si,
  shown,
  isFinger,
  shapeStatus,
  notTried,
  setNotTried,
  disabled,
  flag,
  restoreSeq,
  goFinger,
  goHome,
  goReview,
  lastShape,
}: {
  shape: BundleShape;
  si: number;
  shown: boolean;
  isFinger: (si: number, fi: number) => boolean;
  shapeStatus: ShapeStatus | undefined;
  notTried: boolean;
  setNotTried: (v: boolean) => void;
  disabled: boolean;
  flag: { rowToken: string; hf: string; cand: CandidateRef } | null;
  restoreSeq: number;
  goFinger: (s: number, f: number) => void;
  goHome: (note?: string) => void;
  goReview: () => void;
  lastShape: boolean;
}) {
  if (shape.submitted || shape.fingers.length === 0) return null;

  // The product names to have ready for this style (same lines as before).
  const ready: string[] = [];
  for (const c of ['Natural', 'Sculpted']) {
    if (shape.fingers.some((f) => f.options.some((o) => o.startsWith(`${c} `)))) {
      ready.push(`Aprés ${c} ${shape.shape} Medium`);
    }
  }

  return (
    <div>
      {/* "I didn't try this style": same field as before. It stays on the page so the answer is kept in the draft. */}
      <input
        type="checkbox"
        name={`${shape.rowToken}.styleNotTried`}
        checked={notTried}
        disabled={disabled}
        onChange={(e) => setNotTried(e.target.checked)}
        style={{ display: 'none' }}
      />
      {shape.fingers.map((finger, fi) => {
        const cur = isFinger(si, fi);
        const nFingers = shape.fingers.length;
        return (
          <div key={finger.handFinger} style={{ display: shown && cur ? 'block' : 'none' }}>
            <div className="hf-top">
              <button type="button" className="hf-back" onClick={() => goHome()}>‹ Home</button>
              <span className="hf-dim">
                {shape.shape} · {fi + 1} of {nFingers}
              </span>
            </div>
            <h2 className="hf-fingername">{finger.label}</h2>
            <div className="hf-dots">
              {shape.fingers.map((other, oi) => {
                const fs = shapeStatus?.fingers[other.handFinger];
                const cls = `${fs?.done ? 'd' : fs?.touched ? 'w' : ''} ${oi === fi ? 'cur' : ''}`;
                return (
                  <button
                    key={other.handFinger}
                    type="button"
                    className={`hf-dot ${cls}`}
                    aria-label={`${other.label}${fs?.done ? ', done' : ''}`}
                    onClick={() => goFinger(si, oi)}
                  />
                );
              })}
            </div>
            {ready.length > 0 && <p className="hf-dim" style={{ margin: '0 0 4px' }}>Have ready: {ready.join(' · ')}</p>}
            <p className="hf-try">{L.FINGER_LINE_TRY}</p>

            <FingerBlock
              rowToken={shape.rowToken}
              finger={finger}
              disabled={disabled}
              flagCand={flag && flag.rowToken === shape.rowToken && flag.hf === finger.handFinger ? flag.cand : null}
              restoreSeq={restoreSeq}
            />

            <div style={{ marginTop: 16 }}>
              {fi < nFingers - 1 ? (
                <button type="button" className="hf-btn primary" onClick={() => goFinger(si, fi + 1)}>
                  Next finger ›
                </button>
              ) : lastShape ? (
                <button type="button" className="hf-btn primary" onClick={() => goReview()}>
                  Review and send ›
                </button>
              ) : (
                <button type="button" className="hf-btn primary" onClick={() => goHome()}>
                  Done with {shape.shape} ›
                </button>
              )}
              <button
                type="button"
                className="hf-btn ghost"
                style={{ marginTop: 8 }}
                onClick={() => goHome('Saved on this phone. Open this same link any time to carry on.')}
              >
                Save and finish later
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------

function FingerBlock({
  rowToken,
  finger,
  disabled,
  flagCand,
  restoreSeq,
}: {
  rowToken: string;
  finger: BundleFinger;
  disabled: boolean;
  flagCand: CandidateRef | null;
  restoreSeq: number;
}) {
  const prefix = `${rowToken}.${finger.handFinger}`;

  // Verdict per offered option, held here so the known-size follow-up can
  // depend on BOTH having failed.
  const [verdicts, setVerdicts] = useState<Record<CandidateRef, FitLevel | ''>>({
    option_1: '',
    option_2: '',
    option_3: '',
    option_4: '',
  });
  // Tips the wearer doesn't have: no verdict is asked for those.
  const [notOwned, setNotOwned] = useState<Record<CandidateRef, boolean>>({
    option_1: false,
    option_2: false,
    option_3: false,
    option_4: false,
  });
  const [pref, setPref] = useState('');

  const offered: { ref: CandidateRef; label: string }[] = finger.options
    .slice(0, CANDIDATE_REFS.length)
    .map((label, i) => ({ ref: CANDIDATE_REFS[i], label }));
  const owned = offered.filter((o) => !notOwned[o.ref]);

  const assessed = owned.filter((o) => verdicts[o.ref] !== '');
  const anyAssessed = assessed.length > 0;
  // The correction is only asked for when every option they assessed failed
  // AND they assessed all of the ones offered.
  const allFailed =
    assessed.length === owned.length &&
    owned.length > 0 &&
    owned.every((o) => verdicts[o.ref] === 'no_fit');

  return (
    <div>
      {offered.map((o) => (
        <CandidateBlock
          key={o.ref}
          prefix={prefix}
          candidate={o.ref}
          label={o.label}
          verdict={verdicts[o.ref]}
          onVerdict={(v) => setVerdicts((prev) => ({ ...prev, [o.ref]: v }))}
          notOwned={notOwned[o.ref]}
          onNotOwned={(v) => setNotOwned((prev) => ({ ...prev, [o.ref]: v }))}
          disabled={disabled}
          flagged={flagCand === o.ref}
          restoreSeq={restoreSeq}
        />
      ))}
      <p className="hf-dim" style={{ margin: '-4px 0 0' }}>{L.CLOSE_NOTE} {L.FINGER_LINE_NOTHING}</p>

      {offered.length >= 2 && (
        <div>
          <p className="hf-q">{offered.length > 2 ? L.PREFERENCE_QUESTION_MANY : L.PREFERENCE_QUESTION_TWO}</p>
          <div className="hf-chips">
            {offered.map((o) => (
              <Opt key={o.ref} type="radio" cls="hf-chip" name={`${prefix}.preference`} value={o.ref} checked={pref === o.ref} onChange={() => setPref(o.ref)} disabled={disabled}>
                {PARTICIPANT_TIP_LABEL[o.ref]} · {o.label}
              </Opt>
            ))}
            <Opt type="radio" cls="hf-chip" name={`${prefix}.preference`} value="same" checked={pref === 'same'} onChange={() => setPref('same')} disabled={disabled}>
              {L.PREFERENCE_SAME}
            </Opt>
            <Opt type="radio" cls="hf-chip" name={`${prefix}.preference`} value="neither" checked={pref === 'neither'} onChange={() => setPref('neither')} disabled={disabled}>
              {L.PREFERENCE_NONE}
            </Opt>
          </div>
          {pref !== '' && (
            <>
              <p className="hf-q">
                {L.DIFFERENCE_QUESTION} <span className="hf-sub">{L.TAP_ALL}</span>
              </p>
              <div className="hf-chips">
                {DIFFERENCE_WHERE.map((w) => (
                  <Opt key={w.value} type="checkbox" cls="hf-chip" name={`${prefix}.differenceWhere`} value={w.value} disabled={disabled}>
                    {L.DIFFERENCE_CHIP_LABEL[w.value] ?? w.label}
                  </Opt>
                ))}
              </div>
              <details className="hf-details">
                <summary>+ Add a note about the difference (optional)</summary>
                <textarea
                  name={`${prefix}.differenceNote`}
                  rows={2}
                  className="handsy-field"
                  placeholder="Anything else about the difference (optional)"
                  disabled={disabled}
                  style={{ width: '100%' }}
                />
              </details>
            </>
          )}
        </div>
      )}

      {allFailed && (
        <div className="hf-card warn">
          <p style={{ fontWeight: 600, margin: 0 }}>{L.KNOWN_GOOD_QUESTION}</p>
          <p className="hf-dim" style={{ margin: '0.2rem 0 0.5rem' }}>{L.KNOWN_GOOD_HINT}</p>
          <SizePair name={`${prefix}.knownGoodSize`} disabled={disabled} />
        </div>
      )}

      {!allFailed && (
        <div>
          <p className="hf-q">{L.USUAL_QUESTION}</p>
          <p className="hf-dim" style={{ margin: '0 0 6px' }}>{L.USUAL_HINT}</p>
          <SizePair name={`${prefix}.usualSize`} disabled={disabled} />
          <div className="hf-chips" style={{ marginTop: 8 }}>
            <Opt type="checkbox" cls="hf-chip" name={`${prefix}.noUsualSize`} disabled={disabled}>
              {L.NO_USUAL_SIZE}
            </Opt>
          </div>
        </div>
      )}

      {anyAssessed && (
        <>
          <details className="hf-details">
            <summary>+ Add a note (optional)</summary>
            <textarea
              name={`${prefix}.notes`}
              rows={2}
              className="handsy-field"
              placeholder="Anything you noticed — fit, comfort, shape…"
              disabled={disabled}
              style={{ width: '100%' }}
            />
          </details>
          <details className="hf-details">
            <summary>+ Add a photo (optional)</summary>
            <p className="hf-dim" style={{ margin: '0 0 6px' }}>If a size didn&apos;t fit, one photo from the side helps us see why.</p>
            <input
              type="file"
              name={`${prefix}.photo`}
              accept="image/*"
              capture="environment"
              className="handsy-field"
              disabled={disabled}
              style={{ width: '100%' }}
            />
          </details>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function CandidateBlock({
  prefix,
  candidate,
  label,
  verdict,
  onVerdict,
  notOwned,
  onNotOwned,
  disabled,
  flagged,
  restoreSeq,
}: {
  prefix: string;
  candidate: CandidateRef;
  label: string;
  verdict: FitLevel | '';
  onVerdict: (v: FitLevel) => void;
  notOwned: boolean;
  onNotOwned: (v: boolean) => void;
  disabled: boolean;
  flagged: boolean;
  restoreSeq: number;
}) {
  const key = `${prefix}.${candidate}`;
  // Which reasons are ticked for this tip. Held in state so a "Where?"
  // follow-up can appear under a ticked reason, and so the ticks survive a
  // change of rating.
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [wear, setWear] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [hintOpen, setHintOpen] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  const done = notOwned || (verdict !== '' && (verdict === 'no_fit' || wear !== ''));
  const doneRef = useRef(done);
  doneRef.current = done;

  // After saved answers are put back, fold the tips that are finished.
  useEffect(() => {
    if (restoreSeq > 0 && doneRef.current) setCollapsed(true);
  }, [restoreSeq]);
  // A tip the form points her back to opens again.
  useEffect(() => {
    if (flagged) {
      setCollapsed(false);
      setTimeout(() => cardRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60);
    }
  }, [flagged]);

  const verdictLabel = verdict ? L.FIT_BUTTON_LABEL[verdict] : '';
  const summary = notOwned
    ? L.NOT_OWNED_BUTTON
    : `${verdictLabel}${verdict !== 'no_fit' && wear ? ` · ${wear === 'as_is' ? 'as it is' : 'after adjusting'}` : ''}`;
  const folded = collapsed && done;

  const reasons = (
    <ReasonChips
      baseName={key}
      ticked={ticked}
      onTick={(value, on) => setTicked((prev) => ({ ...prev, [value]: on }))}
      disabled={disabled}
    />
  );

  return (
    <div ref={cardRef} className={`hf-tip ${done ? 'done' : ''} ${flagged ? 'flag' : ''}`}>
      {/* The exact string the artist saw, captured with the verdict. */}
      <input type="hidden" name={`${key}.label`} value={label} />

      {folded && (
        <button type="button" className="hf-sum" onClick={() => setCollapsed(false)} disabled={disabled}>
          <span>
            <b>{PARTICIPANT_TIP_LABEL[candidate]}</b> · {label}
          </span>
          <span className="hf-ok">✓ {summary}</span>
          <span className="hf-edit">Edit</span>
        </button>
      )}

      <div style={{ display: folded ? 'none' : 'block' }}>
        <button type="button" className="hf-help" aria-label="What do these mean?" onClick={() => setHintOpen((x) => !x)}>
          ?
        </button>
        <p className="hf-tipname">
          <b>{PARTICIPANT_TIP_LABEL[candidate]}</b> · {label}
        </p>
        {hintOpen && (
          <ul className="hf-hints">
            {FIT_LEVELS.map((lv) => (
              <li key={lv.value}>
                <b>{L.FIT_BUTTON_LABEL[lv.value]}:</b> {L.FIT_SHORT_HINT[lv.value]}
              </li>
            ))}
          </ul>
        )}

        <div className="hf-grid">
          {FIT_LEVELS.map((lv) => (
            <Opt
              key={lv.value}
              type="radio"
              cls={lv.value === 'fits' ? 'good' : ''}
              name={`${key}.verdict`}
              value={lv.value}
              disabled={disabled || notOwned}
              checked={!notOwned && verdict === lv.value}
              onChange={() => {
                // Moving to "Fits well" starts the optional observations
                // empty, so a tick made under another rating is never
                // recorded out of sight.
                if (lv.value === 'fits' && verdict !== 'fits') setTicked({});
                onVerdict(lv.value);
              }}
              // A tip marked "Don't have it" has its rating switched off; tapping a rating switches it back on.
              onLabelClick={
                notOwned
                  ? () => {
                      onNotOwned(false);
                      onVerdict(lv.value);
                      pokeForm(cardRef.current);
                    }
                  : undefined
              }
            >
              {L.FIT_BUTTON_LABEL[lv.value]}
            </Opt>
          ))}
          <Opt
            type="checkbox"
            cls="grey"
            name={`${key}.notOwned`}
            disabled={disabled}
            checked={notOwned}
            onChange={(e) => {
              onNotOwned(e.target.checked);
              if (e.target.checked) setCollapsed(true);
            }}
          >
            {L.NOT_OWNED_BUTTON}
          </Opt>
        </div>

        {/* A tip she would wear at all: is that as it comes, or only after
            filing or adjusting it? Required once a tip is rated "Fits well" or
            "Close". The form checks it itself when she sends. */}
        {!notOwned && (verdict === 'fits' || verdict === 'close') && (
          <div>
            <p className="hf-q">
              {L.WEAR_QUESTION} <span className="hf-sub">{L.WEAR_SUBLINE}</span>
            </p>
            <div className="hf-grid">
              {WEAR_AS_IS.map((w) => (
                <Opt
                  key={w.value}
                  type="radio"
                  name={`${key}.wearAsIs`}
                  value={w.value}
                  checked={wear === w.value}
                  onChange={() => setWear(w.value)}
                  disabled={disabled}
                >
                  {L.WEAR_BUTTON_LABEL[w.value]}
                </Opt>
              ))}
            </div>
            {flagged && wear === '' && <p className="hf-err">Please answer this one before sending.</p>}
          </div>
        )}

        {!notOwned && (verdict === 'no_fit' || verdict === 'close') && (
          <div>
            <p className="hf-q">
              {verdict === 'close' ? L.REASONS_QUESTION_CLOSE : L.REASONS_QUESTION_NO_FIT}{' '}
              <span className="hf-sub">{L.TAP_ALL}</span>
            </p>
            {reasons}
          </div>
        )}

        {/* It fitted: observations are welcome but never required. */}
        {!notOwned && verdict === 'fits' && (
          <details className="hf-details">
            <summary>Anything you noticed? (optional)</summary>
            {reasons}
          </details>
        )}

        {done && !notOwned && (
          <button type="button" className="hf-btn" style={{ marginTop: 12 }} onClick={() => setCollapsed(true)}>
            Done with {PARTICIPANT_TIP_LABEL[candidate]}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * The 12 reasons for one tip, as tappable chips: the first five in view, the
 * rest under "All 12". Every reason keeps its name, group and stored value; the
 * one-line meanings sit behind the "?". A reason whose position matters shows
 * "Where?" as soon as it is ticked. The same list serves "what was wrong" and
 * the optional observations on a tip that fitted; the server files the ticks
 * under the right heading.
 */
function ReasonChips({
  baseName,
  ticked,
  onTick,
  disabled,
}: {
  baseName: string;
  ticked: Record<string, boolean>;
  onTick: (value: string, on: boolean) => void;
  disabled: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [help, setHelp] = useState(false);
  const first = FIT_FAILURE_REASONS.slice(0, L.FIRST_REASONS_SHOWN);
  const rest = FIT_FAILURE_REASONS.slice(L.FIRST_REASONS_SHOWN);
  const showRest = expanded || rest.some((r) => ticked[r.value]);

  const chip = (r: (typeof FIT_FAILURE_REASONS)[number]) => (
    <Opt
      key={r.value}
      type="checkbox"
      cls="hf-chip"
      name={`${baseName}.reasons`}
      value={r.value}
      checked={!!ticked[r.value]}
      onChange={(e) => onTick(r.value, e.target.checked)}
      disabled={disabled}
    >
      {r.label}
    </Opt>
  );

  return (
    <div>
      <div className="hf-chips">{first.map(chip)}</div>
      {/* The other seven stay on the page; they are only folded away until asked for. */}
      <div style={{ display: showRest ? 'block' : 'none' }}>
        {FAILURE_REASON_GROUPS.filter((g) => rest.some((r) => r.group === g.key)).map((g) => (
          <div key={g.key}>
            <p className="hf-dim" style={{ margin: '10px 0 4px', fontWeight: 600 }}>
              {L.REASON_GROUP_TITLE[g.key] ?? g.title}
            </p>
            <div className="hf-chips">{rest.filter((r) => r.group === g.key).map(chip)}</div>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
        {!showRest && (
          <button type="button" className="hf-link" onClick={() => setExpanded(true)}>
            All {FIT_FAILURE_REASONS.length} ▾
          </button>
        )}
        <button type="button" className="hf-link" onClick={() => setHelp((x) => !x)}>
          What do these mean?
        </button>
      </div>
      {help && (
        <ul className="hf-hints">
          {FIT_FAILURE_REASONS.filter((r) => r.hint).map((r) => (
            <li key={r.value}>
              <b>{r.label}:</b> {r.hint}
            </li>
          ))}
        </ul>
      )}
      {FIT_FAILURE_REASONS.filter((r) => r.where && ticked[r.value]).map((r) => (
        <div key={r.value} className="hf-where">
          <p className="hf-dim" style={{ margin: '0 0 6px' }}>
            {r.label}: {L.WHERE_QUESTION.toLowerCase()}
          </p>
          <div className="hf-chips">
            {ISSUE_WHERE.map((w) => (
              <Opt key={w.value} type="checkbox" cls="hf-chip" name={`${baseName}.where.${r.value}`} value={w.value} disabled={disabled}>
                {L.WHERE_CHIP_LABEL[w.value] ?? w.label}
              </Opt>
            ))}
          </div>
        </div>
      ))}
    </div>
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
      style={{ width: '100%', marginTop: '0.3rem', minHeight: 48, fontSize: '1rem' }}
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
          className="hf-link"
        >
          + second size
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

/** "About you": asked once, stored on every style row exactly as before. */
function AboutYou({ disabled, onDone }: { disabled: boolean; onDone: () => void }) {
  const [choice, setChoice] = useState('');
  const [method, setMethod] = useState('');
  return (
    <section>
      <h2 style={{ fontSize: '1.15rem', margin: '0 0 0.2rem' }}>{L.ABOUT_TITLE}</h2>
      <p className="hf-dim" style={{ margin: '0 0 0.5rem' }}>{L.ABOUT_SUBLINE}</p>

      <p className="hf-q">{L.SIZING_HABIT_QUESTION}</p>
      <div className="hf-stack">
        {SIZING_HABITS.map((h) => (
          <Opt
            key={h.value}
            type="radio"
            name="__wearer.sizingHabit"
            value={h.value}
            disabled={disabled}
            checked={choice === h.value}
            onChange={() => setChoice(h.value)}
          >
            {L.SIZING_HABIT_LABEL[h.value] ?? h.label}
          </Opt>
        ))}
      </div>
      {choice === 'other' && (
        <input
          type="text"
          name="__wearer.sizingHabitOther"
          className="handsy-field"
          placeholder="Tell us more"
          disabled={disabled}
          style={{ width: '100%', marginTop: '0.4rem', minHeight: 48 }}
        />
      )}
      <div className="hf-chips" style={{ marginTop: 10 }}>
        <Opt type="checkbox" cls="hf-chip" name="__wearer.customizesCuticle" disabled={disabled}>
          {CUSTOMIZES_CUTICLE_LABEL}
        </Opt>
      </div>

      <p className="hf-q">{L.APPLICATION_METHOD_QUESTION}</p>
      <div className="hf-grid">
        {APPLICATION_METHODS.map((m) => (
          <Opt
            key={m.value}
            type="radio"
            name="__wearer.applicationMethod"
            value={m.value}
            disabled={disabled}
            checked={method === m.value}
            onChange={() => setMethod(m.value)}
          >
            {L.APPLICATION_METHOD_LABEL[m.value] ?? m.label}
          </Opt>
        ))}
      </div>
      {method === 'other' && (
        <input
          type="text"
          name="__wearer.applicationMethodOther"
          className="handsy-field"
          placeholder="Tell us more"
          disabled={disabled}
          style={{ width: '100%', marginTop: '0.4rem', minHeight: 48 }}
        />
      )}

      <p className="hf-q">Which hand do you write with?</p>
      <div className="hf-chips">
        {[['right', 'Right'], ['left', 'Left'], ['both', 'Both']].map(([v, l]) => (
          <Opt key={v} type="radio" cls="hf-chip" name="__wearer.writingHand" value={v} disabled={disabled}>
            {l}
          </Opt>
        ))}
      </div>

      <p className="hf-q">Do your nails curve down deeply at the sides?</p>
      <div className="hf-chips">
        {[['yes', 'Yes'], ['a_little', 'A little'], ['no', 'No'], ['not_sure', 'Not sure']].map(([v, l]) => (
          <Opt key={v} type="radio" cls="hf-chip" name="__wearer.deepSides" value={v} disabled={disabled}>
            {l}
          </Opt>
        ))}
      </div>

      <button type="button" className="hf-btn primary" style={{ marginTop: 18 }} onClick={onDone}>
        Done
      </button>
    </section>
  );
}
