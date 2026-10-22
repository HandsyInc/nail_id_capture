/**
 * Public link display verification.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/public-url.test.ts
 *
 * The founder issues fit-feedback links from a dev server on localhost, but
 * every one of them is opened by a participant elsewhere. A link built from
 * the current host looks perfectly well-formed and is a silent dead end for
 * the recipient — so the public origin is configured, not inferred.
 *
 * Four things must hold:
 *   A. A configured origin produces one complete absolute URL.
 *   B. A missing, malformed or localhost origin is REFUSED with a reason —
 *      never quietly turned into a localhost link.
 *   C. Nothing derives a base URL from the request or the browser.
 *   D. The founder screen renders the full URL plus a copy control, and the
 *      token/link behaviour underneath is untouched.
 *
 * Pure — no database, no network, no rendering.
 */

import { readFileSync } from 'fs';
import path from 'path';

import {
  PUBLIC_URL_ENV_VAR,
  fitFeedbackUrl,
  publicUrl,
  resolvePublicBaseUrl,
} from '@/lib/public-url';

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
const SAVED = process.env.NEXT_PUBLIC_APP_URL;

function withEnv<T>(value: string | undefined, fn: () => T): T {
  if (value === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
  else process.env.NEXT_PUBLIC_APP_URL = value;
  try {
    return fn();
  } finally {
    if (SAVED === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = SAVED;
  }
}

const TOKEN = 'fit_11111111-2222-3333-4444-555555555555';

// ── A. A configured origin yields one complete URL ───────────────────────────

console.log('\nA. Complete URL from a configured origin');

withEnv('https://handsy.example.com', () => {
  const r = fitFeedbackUrl(TOKEN);
  ok('resolves', r.ok);
  if (r.ok) {
    ok(
      'is the full public URL',
      r.url === `https://handsy.example.com/fit/${TOKEN}`,
      r.url,
    );
    ok('starts with https://', r.url.startsWith('https://'));
    ok('contains the host', r.url.includes('handsy.example.com'));
    ok('is not a bare path', !r.url.startsWith('/'));
    ok('mentions no localhost', !r.url.includes('localhost'));
    ok('no https warning for an https origin', r.warning === null);
  }
});

withEnv('https://handsy.example.com/', () => {
  const r = fitFeedbackUrl(TOKEN);
  ok(
    'a trailing slash does not produce a double slash',
    r.ok && r.url === `https://handsy.example.com/fit/${TOKEN}`,
    r.ok ? r.url : '',
  );
});

withEnv('handsy.example.com', () => {
  const r = fitFeedbackUrl(TOKEN);
  ok(
    'a bare host is accepted and assumed https',
    r.ok && r.url === `https://handsy.example.com/fit/${TOKEN}`,
    r.ok ? r.url : '',
  );
});

withEnv('https://handsy.example.com', () => {
  const r = publicUrl('fit/x');
  ok('a path without a leading slash is normalised', r.ok && r.url.endsWith('/fit/x'));
});

withEnv('http://staging.example.com', () => {
  const r = fitFeedbackUrl(TOKEN);
  ok('http is allowed but flagged', r.ok && typeof r.warning === 'string' && r.warning.length > 0);
});

// ── B. Refuse rather than emit an unusable link ──────────────────────────────

console.log('\nB. Misconfiguration is refused, not guessed');

withEnv(undefined, () => {
  const r = fitFeedbackUrl(TOKEN);
  ok('a missing variable does not resolve', !r.ok);
  if (!r.ok) {
    ok('the reason names the variable', r.reason.includes(PUBLIC_URL_ENV_VAR), r.reason.slice(0, 60));
    ok('the reason says how to fix it', /set it to|\.env\.local|Vercel/i.test(r.reason));
  }
});

withEnv('   ', () => {
  ok('a whitespace-only value does not resolve', !fitFeedbackUrl(TOKEN).ok);
});

for (const local of [
  'http://localhost:3000',
  'https://localhost',
  'http://127.0.0.1:3000',
  'http://0.0.0.0:3000',
  'http://mymachine.local',
]) {
  withEnv(local, () => {
    const r = fitFeedbackUrl(TOKEN);
    ok(`${local} is refused`, !r.ok, r.ok ? `WRONGLY produced ${r.url}` : '');
  });
}

for (const bad of ['not a url', 'ftp://example.com', '::::']) {
  withEnv(bad, () => {
    ok(`${JSON.stringify(bad)} is refused`, !fitFeedbackUrl(TOKEN).ok);
  });
}

// The critical property: there is no input for which a localhost link is
// returned as a success.
const NEVER_OK = ['http://localhost:3000', 'localhost:3000', 'http://127.0.0.1', undefined, ''];
const leaked = NEVER_OK.filter((v) => {
  const r = withEnv(v, () => fitFeedbackUrl(TOKEN));
  return r.ok && /localhost|127\.0\.0\.1/.test(r.url);
});
ok('no input ever yields a successful localhost link', leaked.length === 0, leaked.join(', '));

// ── C. Nothing infers a base URL ─────────────────────────────────────────────

console.log('\nC. No inferred origins');

const libSrc = readFileSync(path.join(REPO_ROOT, 'lib', 'public-url.ts'), 'utf8');
const libCode = libSrc.replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

ok('does not read window.location', !/window\.location/.test(libCode));
ok('does not read request headers', !/headers\(\)|x-forwarded-host/.test(libCode));
ok('does not fall back to VERCEL_URL', !/VERCEL_URL/.test(libCode));
ok(
  `reads only ${PUBLIC_URL_ENV_VAR}`,
  (libCode.match(/process\.env\.\w+/g) ?? []).every((m) => m === 'process.env.NEXT_PUBLIC_APP_URL'),
  (libCode.match(/process\.env\.\w+/g) ?? []).join(', '),
);

const copySrc = readFileSync(path.join(REPO_ROOT, 'components', 'CopyLinkField.tsx'), 'utf8');

// Strip comments first: the component's docstring names window.location in
// order to say it deliberately does NOT use it, and a raw substring search
// would flag that explanation as the very thing it rules out.
const copyCode = copySrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

ok(
  'the copy component does not build a URL from window.location',
  !/window\.location/.test(copyCode),
);
ok(
  'the copy component takes the URL as a prop rather than deriving it',
  /url,/.test(copyCode) && /url:\s*string/.test(copyCode),
);

// ── D. The founder screen shows it, and behaviour is unchanged ───────────────

console.log('\nD. Founder screen');

const pageSrc = readFileSync(
  path.join(REPO_ROOT, 'app', 'dashboard', 'fit', 'new', 'page.tsx'),
  'utf8',
);

ok('uses fitFeedbackUrl', /fitFeedbackUrl\(/.test(pageSrc));
ok('renders CopyLinkField', /<CopyLinkField/.test(pageSrc));
ok(
  'no longer renders the bare route tail as the shareable link',
  !/>\{`\/fit\/\$\{token\}`\}</.test(pageSrc.replace(/\s/g, '')) ||
    /link\.reason/.test(pageSrc),
);
ok('handles the not-configured case explicitly', /!link\.ok/.test(pageSrc));
ok('surfaces the env var name to the founder', pageSrc.includes('PUBLIC_URL_ENV_VAR'));

ok('the copy button is labelled "Copy full link"', copySrc.includes('Copy full link'));
ok('the URL sits in a readonly input (selectable/copyable)', /readOnly/.test(copySrc));
ok('the field is monospace', /monospace/.test(copySrc));
// Copy behaviour itself lives in lib/clipboard-copy.ts and is covered in
// depth by scripts/clipboard-copy.test.ts. Here we only assert the component
// delegates to it rather than calling one clipboard API directly — the single
// unguarded call was the reason the button silently failed to copy.
ok('copy is delegated to the shared helper', /copyToClipboard\(/.test(copyCode));
ok('the helper reads the displayed input value', /inputRef\.current/.test(copyCode));
ok('a failed copy is reported rather than shown as success', /failed/i.test(copySrc));

// Token minting and link behaviour must be untouched by a display change.
const actionsSrc = readFileSync(path.join(REPO_ROOT, 'lib', 'fit', 'actions.ts'), 'utf8');
ok('token is still minted as fit_<uuid>', /`fit_\$\{randomUUID\(\)\}`/.test(actionsSrc));
ok(
  'the action still redirects to the same founder route',
  /redirect\(`\/dashboard\/fit\/new\?client=\$\{client\.id\}&token=\$\{token\}`\)/.test(actionsSrc),
);
ok(
  'the action does not import the display helper',
  !/public-url/.test(actionsSrc),
);

const publicPageSrc = readFileSync(
  path.join(REPO_ROOT, 'app', 'fit', '[token]', 'page.tsx'),
  'utf8',
);
ok(
  'the participant-facing /fit/[token] page is untouched by this change',
  !/public-url|CopyLinkField/.test(publicPageSrc),
);

// ── E. Already-issued links on the founder screens ───────────────────────────

console.log('\nE. Issued-link display (locked predictions + feedback)');

const blockSrc = readFileSync(path.join(REPO_ROOT, 'components', 'PublicLinkBlock.tsx'), 'utf8');
const blockCode = blockSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

ok('PublicLinkBlock builds the URL with the shared helper', /publicUrl\(/.test(blockCode));
ok('it is a server component (no "use client")', !/^["']use client["']/m.test(blockSrc));
ok('it does not read window.location', !/window\.location/.test(blockCode));
ok(
  'it still shows the route tail when the origin is unconfigured',
  /\{path\}/.test(blockCode) && /!link\.ok/.test(blockCode),
);
ok('the unconfigured branch names the env var', blockCode.includes('PUBLIC_URL_ENV_VAR'));

const lockedSrc = readFileSync(
  path.join(REPO_ROOT, 'app', 'clients', '[id]', 'locked-predictions', 'page.tsx'),
  'utf8',
);
const feedbackSrc = readFileSync(
  path.join(REPO_ROOT, 'app', 'clients', '[id]', 'feedback', 'page.tsx'),
  'utf8',
);

ok('locked-predictions imports PublicLinkBlock', /from "@\/components\/PublicLinkBlock"/.test(lockedSrc));
ok(
  'the combined bundle link renders through PublicLinkBlock',
  /<PublicLinkBlock[\s\S]{0,160}\/try-these\/set\/\$\{liveBundle\.bundleToken\}/.test(lockedSrc) ||
    /path=\{`\/try-these\/set\/\$\{liveBundle\.bundleToken\}`\}/.test(lockedSrc),
);
ok(
  'the combined link is no longer rendered as a bare tail',
  !/🔗 \/try-these\/set\/\{liveBundle\.bundleToken\}/.test(lockedSrc),
);

ok('feedback page imports PublicLinkBlock', /from "@\/components\/PublicLinkBlock"/.test(feedbackSrc));
ok(
  'the participant link renders through PublicLinkBlock',
  /path=\{`\/try-these\/\$\{f\.token\}`\}/.test(feedbackSrc),
);
ok(
  'the participant link is no longer a bare-tail Meta row',
  !/<Meta label="Participant link" value=\{`\/try-these\/\$\{f\.token\}`\}/.test(feedbackSrc),
);

// The artist result link and the single-style feedback link — also already
// issued, also previously rendered as bare tails.
ok(
  'the artist result link renders through PublicLinkBlock',
  /path=\{`\/r\/\$\{live\.token\}`\}/.test(lockedSrc),
);
ok(
  'the result link is no longer a bare tail',
  !/result link — \/r\/\{live\.token\}/.test(lockedSrc),
);
ok(
  'the single-style feedback link renders through PublicLinkBlock',
  /path=\{`\/try-these\/\$\{vf\.token\}`\}/.test(lockedSrc),
);
ok(
  'the single-style link is no longer a bare tail',
  !/^\s*\/try-these\/\{vf\.token\}\s*$/m.test(lockedSrc),
);

// Every already-issued link on these two screens goes through the helper.
// Enumerated rather than counted, so adding a surface fails only if it
// bypasses the helper — not merely because the total changed.
// ── The participant capture link ────────────────────────────────────────────
//
// This one is the reason the founder had to hand-edit localhost:3000 out of
// every link: it was rendered ONLY as a relative href, which resolves against
// the dashboard's own origin, and the founder dashboard runs locally.

console.log('\nE2. Capture link on the client page');

const clientPageSrc = readFileSync(
  path.join(REPO_ROOT, 'app', 'clients', '[id]', 'page.tsx'),
  'utf8',
);

ok('client page imports the public URL helper', /from "@\/lib\/public-url"/.test(clientPageSrc));
ok(
  'the capture link renders through PublicLinkBlock',
  /path=\{`\/capture-v2\?token=\$\{session\.captureLinkToken\}`\}/.test(clientPageSrc),
);
ok(
  'the Open button uses the same absolute URL, not a bare relative path',
  /href=\{captureHref\(session\.captureLinkToken\)\}/.test(clientPageSrc),
);
ok(
  'captureHref prefers the configured public origin',
  /function captureHref[\s\S]{0,240}publicUrl\(`\/capture-v2\?token=\$\{token\}`\)[\s\S]{0,120}link\.ok \? link\.url/.test(
    clientPageSrc,
  ),
);
ok(
  'the capture link is not minted or altered here — token only',
  !/randomUUID|`cap_/.test(clientPageSrc),
);

// The URL a founder would actually copy, against the real live capture host.
withEnv('https://capture.gethandsy.com', () => {
  const link = publicUrl('/capture-v2?token=cap_11639fb9-294c-4459-927a-685d14458219');
  ok('capture URL resolves', link.ok);
  if (link.ok) {
    ok(
      'is the full capture host + token',
      link.url ===
        'https://capture.gethandsy.com/capture-v2?token=cap_11639fb9-294c-4459-927a-685d14458219',
      link.url,
    );
    ok('query string survives the join', link.url.includes('?token=cap_'));
    ok('no double slash before capture-v2', !link.url.includes('.com//'));
    ok('mentions no localhost', !link.url.includes('localhost'));
  }
});

// ── R2 CORS must allow the live capture host ────────────────────────────────

console.log('\nE3. R2 CORS origins');

const corsSrc = readFileSync(path.join(REPO_ROOT, 'scripts', 'set-r2-cors.mjs'), 'utf8');

ok(
  'capture.gethandsy.com is an allowed origin',
  /['"]https:\/\/capture\.gethandsy\.com['"]/.test(corsSrc),
);
ok('the vercel.app wildcard is retained', /https:\/\/\*\.vercel\.app/.test(corsSrc));
ok('localhost is retained for founder-local testing', /http:\/\/localhost:3000/.test(corsSrc));
ok('still PUT-only', /AllowedMethods:\s*\[\s*['"]PUT['"]\s*\]/.test(corsSrc));

const LINK_SURFACES: Array<[string, RegExp, string]> = [
  ['locked: combined bundle', /path=\{`\/try-these\/set\/\$\{liveBundle\.bundleToken\}`\}/, 'locked'],
  ['locked: artist result', /path=\{`\/r\/\$\{live\.token\}`\}/, 'locked'],
  ['locked: single-style feedback', /path=\{`\/try-these\/\$\{vf\.token\}`\}/, 'locked'],
  ['feedback: combined bundle', /path=\{`\/try-these\/set\/\$\{bundleToken\}`\}/, 'feedback'],
  ['feedback: individual record', /path=\{`\/try-these\/\$\{f\.token\}`\}/, 'feedback'],
];
for (const [name, re, which] of LINK_SURFACES) {
  ok(`${name} goes through PublicLinkBlock`, re.test(which === 'locked' ? lockedSrc : feedbackSrc));
}

const blockUses =
  (lockedSrc.match(/<PublicLinkBlock/g) ?? []).length +
  (feedbackSrc.match(/<PublicLinkBlock/g) ?? []).length;
ok(
  'every PublicLinkBlock use is one of the enumerated surfaces',
  blockUses === LINK_SURFACES.length,
  `${blockUses} uses vs ${LINK_SURFACES.length} enumerated — add the new one to LINK_SURFACES`,
);

// No shareable route tail may survive as the primary display on either page.
// (Excludes `path={...}` props, which ARE the tails being fed to the helper.)
const strayTails = [...lockedSrc.matchAll(/^\s*(?:🔗[^\n]*)?\/(?:r|try-these)\/\{[^\n]*$/gm)]
  .map((m) => m[0].trim())
  .filter((s) => !s.includes('path='));
ok('no bare route tail left on locked-predictions', strayTails.length === 0, strayTails.join(' | '));

// The status prefix and the responses link must survive the restructure —
// they were inside the <p> that got split apart.
ok(
  'single-style status prefix is preserved',
  /SUBMITTED" \? "\\u2705 submitted" : "\\u23f3 pending"/.test(lockedSrc),
);
ok(
  'the "view responses" link is preserved',
  /view responses/.test(lockedSrc) && /\/clients\/\$\{client\.id\}\/feedback/.test(lockedSrc),
);

// ── The combined link must be findable and distinguishable ──────────────────

ok(
  'the feedback page surfaces the combined bundle link',
  /path=\{`\/try-these\/set\/\$\{bundleToken\}`\}/.test(feedbackSrc),
);
ok(
  'it groups existing rows by bundleToken rather than querying again',
  /byBundle/.test(feedbackSrc) && !/prisma\.validationFeedback\.findMany[\s\S]{0,400}bundleToken:/.test(feedbackSrc),
);
ok(
  'live = PENDING and unexpired, matching the locked-predictions test',
  /status === "PENDING" && r\.expiresAt\.getTime\(\) > now/.test(feedbackSrc),
);
ok(
  'each row is labelled combined vs single-style',
  /part of combined link/.test(feedbackSrc) && /single-style link/.test(feedbackSrc),
);
ok(
  'individual links are kept and marked as internal records',
  /internal record/.test(feedbackSrc) && /path=\{`\/try-these\/\$\{f\.token\}`\}/.test(feedbackSrc),
);
ok(
  'a client with only single-style links is told how to get a combined one',
  /Generate Combined Try These Link/.test(feedbackSrc),
);

// This page must stay strictly read-only — it is a report, not an action.
ok(
  'the feedback page mints no tokens',
  !/randomUUID|`try_|`set_/.test(feedbackSrc),
);

// Both dark-themed pages: the field must set its own colour, or globals.css's
// near-white body text renders it white-on-white.
ok(
  'both call sites use the dark tone',
  (lockedSrc.match(/tone="dark"/g) ?? []).length >= 1 &&
    (feedbackSrc.match(/tone="dark"/g) ?? []).length >= 1,
);
ok(
  'the copy field sets BOTH background and colour on the input',
  /background:\s*"white"/.test(copySrc) && /color:\s*"#0f172a"/.test(copySrc),
);

// The whole point: display only. No token may be minted or altered here.
for (const [name, src] of [
  ['PublicLinkBlock', blockCode],
  ['CopyLinkField', copyCode],
] as const) {
  ok(
    `${name} mints no tokens`,
    !/randomUUID|crypto\.|`fit_|`res_|uuid\(/.test(src),
  );
  ok(`${name} touches no database`, !/prisma/i.test(src));
}

ok(
  'locked-predictions still generates links via the existing server actions',
  /generateCombinedFeedbackLink\.bind/.test(lockedSrc) &&
    /generateResultLink\.bind/.test(lockedSrc),
);
ok(
  'the feedback page performs no writes',
  !/prisma\.\w+\.(create|update|delete)/.test(feedbackSrc),
);

console.log(
  `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
);
process.exit(failures === 0 ? 0 : 1);
