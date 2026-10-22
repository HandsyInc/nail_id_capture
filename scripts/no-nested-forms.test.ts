/**
 * Nested-<form> regression check.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/no-nested-forms.test.ts
 *
 * HTML forbids a <form> inside another <form>. React refuses to hydrate a
 * tree that contains one, throwing:
 *
 *   In HTML, <form> cannot be a descendant of <form>.
 *
 * Prepare Geometry hit this because the Save Draft form wrapped
 * <GeometryTable>, and every row renders its own setFingerExcluded form in
 * a cell. It is an easy mistake to reintroduce: the nesting is invisible at
 * the call site, since one form is in the page and the other is several
 * components away.
 *
 * The fix associates inputs with the draft form by `form={id}` instead of
 * by DOM nesting, so this check enforces two things:
 *   1. No file nests <form> inside <form> within a single component tree.
 *   2. A component that renders a form and also renders another component
 *      that owns forms must not wrap it — enforced structurally by keeping
 *      the draft form self-closing.
 *
 * Static analysis, no rendering, no DOM. Deliberately conservative: it
 * tracks depth per file rather than trying to resolve components across
 * files, which catches the literal nesting that actually broke.
 */

import { readFileSync } from 'node:fs';

import path from 'node:path';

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

/** Strip // line comments and /* block comments *\/ so prose can't trip the scan. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

type FormScan = { maxDepth: number; openLines: number[]; nestedAtLine: number | null };

/**
 * Walk JSX <form ...> / </form> tokens and track nesting depth.
 * A tag whose text ends with `/>` is self-closing and never opens a level.
 */
function scanForms(src: string): FormScan {
  const clean = stripComments(src);
  const lines = clean.split('\n');

  let depth = 0;
  let maxDepth = 0;
  let nestedAtLine: number | null = null;
  const openLines: number[] = [];

  const tagRe = /<\/?form\b[^>]*>?/g;

  for (let i = 0; i < lines.length; i++) {
    // Tags can span lines; join a small lookahead window so a multi-line
    // <form\n  action={...}\n> is still seen as one tag.
    const window = lines.slice(i, i + 6).join('\n');
    let m: RegExpExecArray | null;
    tagRe.lastIndex = 0;

    // Only consider tags that actually start on THIS line.
    const lineStart = lines[i];
    if (!/<\/?form\b/.test(lineStart)) continue;

    m = tagRe.exec(window);
    if (!m) continue;

    const tag = m[0];

    if (tag.startsWith('</')) {
      depth = Math.max(0, depth - 1);
      continue;
    }

    // Find where this opening tag closes to decide self-closing.
    const closeIdx = window.indexOf('>', m.index);
    const tagText = closeIdx >= 0 ? window.slice(m.index, closeIdx + 1) : tag;
    const selfClosing = /\/>\s*$/.test(tagText);

    if (selfClosing) continue;

    depth++;
    openLines.push(i + 1);
    if (depth > maxDepth) maxDepth = depth;
    if (depth > 1 && nestedAtLine === null) nestedAtLine = i + 1;
  }

  return { maxDepth, openLines, nestedAtLine };
}

// ---------------------------------------------------------------------------
console.log('\nA. Scanner sanity');
// ---------------------------------------------------------------------------

ok(
  'detects a genuine nesting',
  scanForms('<form action={a}>\n  <form action={b}>\n  </form>\n</form>').maxDepth === 2,
);
ok(
  'accepts sequential sibling forms',
  scanForms('<form action={a}>\n</form>\n<form action={b}>\n</form>').maxDepth === 1,
);
ok(
  'treats a self-closing form as non-nesting',
  scanForms('<form id="x" action={a} />\n<form action={b}>\n</form>').maxDepth === 1,
);
ok(
  'ignores <form> mentioned inside a comment',
  scanForms('/* <form><form> */\n<form action={a}>\n</form>').maxDepth === 1,
);

// ---------------------------------------------------------------------------
console.log('\nB. Founder-facing pages have no nested forms');
// ---------------------------------------------------------------------------

const targets = [
  'app/clients/[id]/geometry/page.tsx',
  'app/clients/[id]/page.tsx',
  'app/clients/[id]/locked-predictions/page.tsx',
  'app/clients/new/page.tsx',
  'app/dashboard/captures/[id]/page.tsx',
];

for (const rel of targets) {
  const abs = path.join(process.cwd(), rel);
  let src: string;
  try {
    src = readFileSync(abs, 'utf8');
  } catch {
    ok(`${rel} — readable`, false, 'file not found');
    continue;
  }
  const scan = scanForms(src);
  ok(
    `${rel} — max form depth ${scan.maxDepth}`,
    scan.maxDepth <= 1,
    scan.nestedAtLine ? `nested form opens at line ${scan.nestedAtLine}` : '',
  );
}

// ---------------------------------------------------------------------------
console.log('\nC. Prepare Geometry keeps its four explicit actions');
// ---------------------------------------------------------------------------

{
  const src = readFileSync(
    path.join(process.cwd(), 'app/clients/[id]/geometry/page.tsx'),
    'utf8',
  );

  ok('draft form is self-closing', /<form\s+id=\{DRAFT_FORM_ID\}[^>]*\/>/.test(src));
  ok(
    'inputs associate with the draft form by id',
    /form=\{formId\}/.test(src),
  );
  ok(
    'Save Draft button associates with the draft form by id',
    /type="submit"\s+form=\{DRAFT_FORM_ID\}/.test(src),
  );

  for (const [label, needle] of [
    ['Apply derived W(z)', 'applyDerivedWzAction'],
    ['Apply derived L_mm', 'applyDerivedLmmAction'],
    ['Save Draft', 'saveSnapshotDraft'],
    ['Approve Snapshot', 'approveSnapshot'],
    ['exclude / un-exclude', 'setFingerExcluded'],
  ] as const) {
    ok(`${label} action still wired`, src.includes(needle));
  }
}

console.log(
  `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
);
process.exit(failures === 0 ? 0 : 1);
