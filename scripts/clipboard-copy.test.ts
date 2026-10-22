/**
 * Copy-button behaviour verification.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/clipboard-copy.test.ts
 *
 * The reported bug: the displayed URL was correct and copyable by hand, but
 * the "Copy full link" button did not produce a usable copy. The old code had
 * exactly one path — navigator.clipboard.writeText — and no fallback, so in
 * any context where that call does not deliver (non-secure context, iframe
 * without clipboard-write, permissions policy, Safari judging the gesture
 * stale) nothing reached the clipboard.
 *
 * Five things must hold:
 *   A. The copied text is the input's OWN displayed value, byte-for-byte.
 *   B. It is exactly the URL that publicUrl() built — no drift, no trimming,
 *      no hidden characters.
 *   C. When the Clipboard API is unavailable OR rejects, the execCommand
 *      fallback runs and succeeds.
 *   D. "Copied" is reported ONLY on a genuine success.
 *   E. On total failure the value is left selected for a manual copy.
 *
 * No DOM required — copyToClipboard takes the element interface it needs, so
 * this runs anywhere with fakes standing in for the browser APIs.
 */

import { readFileSync } from 'fs';
import path from 'path';

import { browserCopyDeps, clipboardTextFor, copyToClipboard } from '@/lib/clipboard-copy';
import { fitFeedbackUrl, publicUrl } from '@/lib/public-url';

let failures = 0;
let checks = 0;

function ok(label: string, condition: boolean, detail = ''): void {
  checks++;
  if (condition) console.log(`  [PASS] ${label}${detail ? `  ${detail}` : ''}`);
  else {
    failures++;
    console.error(`  [FAIL] ${label}${detail ? `  ${detail}` : ''}`);
  }
}

const REPO_ROOT = path.resolve(__dirname, '..');

/** Stands in for the readonly <input>. Records what was done to it. */
function fakeInput(value: string) {
  const calls: string[] = [];
  return {
    value,
    readOnly: true,
    focus() {
      calls.push('focus');
    },
    setSelectionRange(a: number, b: number) {
      calls.push(`select(${a},${b})`);
    },
    calls,
    /** readOnly must be back to true once the copy attempt finishes. */
    get restored() {
      return this.readOnly === true;
    },
  };
}

const SAVED = process.env.NEXT_PUBLIC_APP_URL;
process.env.NEXT_PUBLIC_APP_URL = 'https://handsy-pilot-v0.vercel.app';

const BUNDLE = 'set_a0768739-0391-4b1d-ab2c-29bd673047c5';
const built = publicUrl(`/try-these/set/${BUNDLE}`);
if (!built.ok) throw new Error('fixture URL failed to build');
const URL_STR = built.url;

async function main() {
  // ── A. Copies the displayed value, not the prop ────────────────────────────

  console.log('\nA. The copied text is the displayed value');

  {
    const el = fakeInput(URL_STR);
    let written: string | null = null;
    const out = await copyToClipboard(el, 'A DIFFERENT STRING', {
      writeText: async (t) => {
        written = t;
      },
    });
    ok('reports success', out.ok);
    ok('copied via the Clipboard API', out.via === 'clipboard', String(out.via));
    ok('wrote the input value, not the fallback prop', written === URL_STR, String(written));
    ok('outcome.text matches what was written', out.text === written);
  }

  ok(
    'clipboardTextFor prefers the element value',
    clipboardTextFor(fakeInput('FROM-INPUT'), 'FROM-PROP') === 'FROM-INPUT',
  );
  ok(
    'clipboardTextFor falls back when there is no element',
    clipboardTextFor(null, 'FROM-PROP') === 'FROM-PROP',
  );

  // ── B. Byte-identical to the rendered URL ──────────────────────────────────

  console.log('\nB. Copied value equals the rendered full URL exactly');

  {
    const el = fakeInput(URL_STR);
    let written = '';
    await copyToClipboard(el, URL_STR, { writeText: async (t) => void (written = t) });

    ok('exact string equality', written === URL_STR, written);
    ok('same length (no stray whitespace)', written.length === URL_STR.length);
    ok(
      'identical codepoint-for-codepoint',
      [...written].every((c, i) => c === URL_STR[i]),
    );
    ok('no leading/trailing whitespace', written === written.trim());
    ok('no newlines or tabs', !/[\r\n\t]/.test(written));
    ok(
      'no zero-width or bidi control characters',
      !/[​-‏‪-‮⁠﻿]/.test(written),
    );
    ok('printable ASCII only', /^[\x21-\x7E]+$/.test(written));
    ok('is the full public origin, not a route tail', written.startsWith('https://'));
    ok('ends with the exact bundle token', written.endsWith(`/try-these/set/${BUNDLE}`));
    ok(
      'agrees with what fitFeedbackUrl builds for the same shape of path',
      (() => {
        const f = fitFeedbackUrl('fit_x');
        return f.ok && f.url === 'https://handsy-pilot-v0.vercel.app/fit/fit_x';
      })(),
    );
  }

  // ── C. Fallback when the Clipboard API is missing or rejects ───────────────

  console.log('\nC. execCommand fallback');

  {
    // Clipboard API entirely absent (non-secure context / older browser).
    const el = fakeInput(URL_STR);
    let copiedCmd: string | null = null;
    const out = await copyToClipboard(el, URL_STR, {
      writeText: null,
      execCommand: (c) => {
        copiedCmd = c;
        return true;
      },
    });
    ok('succeeds with no Clipboard API', out.ok);
    ok('used execCommand', out.via === 'execCommand', String(out.via));
    ok('issued the copy command', copiedCmd === 'copy');
    ok('selected the whole value first', el.calls.includes(`select(0,${URL_STR.length})`));
    ok('focused the input', el.calls.includes('focus'));
    ok('restored readOnly afterwards', el.restored);
  }

  {
    // Clipboard API present but REJECTS — the reported real-world case.
    const el = fakeInput(URL_STR);
    const out = await copyToClipboard(el, URL_STR, {
      writeText: async () => {
        throw new Error('NotAllowedError: write permission denied');
      },
      execCommand: () => true,
    });
    ok('a rejecting Clipboard API falls through to execCommand', out.ok && out.via === 'execCommand');
    ok('the fallback still copied the displayed value', out.text === URL_STR);
  }

  {
    // Clipboard API present but throws synchronously.
    const el = fakeInput(URL_STR);
    const out = await copyToClipboard(el, URL_STR, {
      writeText: (() => {
        throw new Error('boom');
      }) as unknown as (t: string) => Promise<void>,
      execCommand: () => true,
    });
    ok('a synchronously-throwing Clipboard API also falls through', out.ok);
  }

  // ── D. "Copied" only on genuine success ────────────────────────────────────

  console.log('\nD. Success is never claimed falsely');

  {
    const el = fakeInput(URL_STR);
    const out = await copyToClipboard(el, URL_STR, {
      writeText: async () => {
        throw new Error('denied');
      },
      execCommand: () => false, // command ran but reported failure
    });
    ok('execCommand returning false is a failure', out.ok === false);
    ok('via is null when nothing delivered', out.via === null);
  }

  {
    const el = fakeInput(URL_STR);
    const out = await copyToClipboard(el, URL_STR, { writeText: null, execCommand: null });
    ok('no API at all is a failure', out.ok === false);
  }

  {
    const el = fakeInput(URL_STR);
    const out = await copyToClipboard(el, URL_STR, {
      writeText: async () => {
        throw new Error('denied');
      },
      execCommand: () => {
        throw new Error('execCommand blew up');
      },
    });
    ok('a throwing execCommand is caught and reported as failure', out.ok === false);
    ok('readOnly is restored even when execCommand throws', el.restored);
  }

  // ── E. Failure leaves the text selected ────────────────────────────────────

  console.log('\nE. Failure leaves a manual copy one keystroke away');

  {
    const el = fakeInput(URL_STR);
    await copyToClipboard(el, URL_STR, { writeText: null, execCommand: null });
    ok('value was selected despite the failure', el.calls.includes(`select(0,${URL_STR.length})`));
  }

  // ── Component wiring ───────────────────────────────────────────────────────

  console.log('\nF. Component wiring');

  const src = readFileSync(path.join(REPO_ROOT, 'components', 'CopyLinkField.tsx'), 'utf8');

  ok('uses the shared copy helper', /copyToClipboard\(/.test(src));
  ok('passes the input ref, so the displayed value is what is read', /inputRef\.current/.test(src));
  ok('the input carries the ref', /ref=\{inputRef\}/.test(src));
  ok('the input renders the url unmodified', /value=\{url\}/.test(src));
  ok(
    'sets copied ONLY inside the ok branch',
    /if\s*\(\s*outcome\.ok\s*\)\s*\{[\s\S]{0,120}setCopied\(true\)/.test(src),
  );
  ok(
    'no bare clipboard call remains in the component',
    !/navigator\.clipboard/.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')),
  );
  ok('browserCopyDeps supplies the real APIs', /browserCopyDeps\(\)/.test(src));

  // In a non-browser environment both deps resolve to null rather than throwing.
  const deps = browserCopyDeps();
  ok(
    'browserCopyDeps degrades safely with no navigator/document',
    deps.writeText === null || typeof deps.writeText === 'function',
  );
}

main()
  .then(() => {
    if (SAVED === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = SAVED;
    console.log(
      `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
    );
    process.exit(failures === 0 ? 0 : 1);
  })
  .catch((err) => {
    console.error('\nHARNESS ERROR', err);
    process.exit(1);
  });
