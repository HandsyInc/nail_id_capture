/**
 * Public feedback form contrast regression check.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/public-form-contrast.test.ts
 *
 * globals.css sets `body { text-gray-100 }` on a dark gradient. Any input or
 * textarea that does not set its own colour inherits near-white text, and on
 * the field's default white background that is white-on-white — which is
 * exactly what made the /try-these notes box unusable.
 *
 * This is easy to reintroduce: a new field looks fine in the JSX, and the
 * bug only appears once it renders against the global body colour. So this
 * asserts that every TEXT-ENTRY field on the public participant surfaces
 * carries the shared .handsy-field class, and that the class still defines
 * the four things that matter.
 *
 * Radios and checkboxes are deliberately exempt — they render no text, and
 * the class would restyle the control itself.
 *
 * Static analysis. No rendering, no DOM, no browser.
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

/** Public, token-gated surfaces an artist or participant actually types into. */
const PUBLIC_FORM_FILES = [
  'app/try-these/[token]/page.tsx',
  'app/fit/[token]/FitForm.tsx',
  'app/fit/[token]/page.tsx',
  'app/r/[token]/page.tsx',
];

const NON_TEXT_TYPES = ['radio', 'checkbox', 'submit', 'button', 'hidden'];

type Field = { tag: string; line: number; type: string | null; hasClass: boolean };

/** Find each <input>/<textarea>/<select> and read to the end of its opening tag. */
function findFields(src: string): Field[] {
  const fields: Field[] = [];
  const re = /<(input|textarea|select)\b/g;
  let m: RegExpExecArray | null;

  while ((m = re.exec(src)) !== null) {
    // Walk forward to the '>' that closes this opening tag, skipping any
    // '>' that sits inside a {...} expression or a quoted string.
    let i = m.index + m[0].length;
    let brace = 0;
    let quote: string | null = null;
    let end = -1;

    while (i < src.length) {
      const ch = src[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
      } else if (ch === '{') {
        brace++;
      } else if (ch === '}') {
        brace--;
      } else if (ch === '>' && brace === 0) {
        end = i;
        break;
      }
      i++;
    }

    if (end === -1) continue;

    const tagText = src.slice(m.index, end + 1);
    const typeMatch = tagText.match(/type=["']([a-z]+)["']/i);

    fields.push({
      tag: m[1],
      line: src.slice(0, m.index).split('\n').length,
      type: typeMatch ? typeMatch[1].toLowerCase() : null,
      hasClass: /className=["'][^"']*handsy-field/.test(tagText),
    });
  }

  return fields;
}

// ---------------------------------------------------------------------------
console.log('\nA. Field scanner sanity');
// ---------------------------------------------------------------------------

{
  const sample = `
    <input type="radio" name="a" />
    <textarea className="handsy-field" name="b" />
    <input className="handsy-field" placeholder="c" style={{ width: "100%" }} />
    <select value={x} onChange={(e) => f(e)}>
  `;
  const found = findFields(sample);
  ok('finds every field', found.length === 4, `found=${found.length}`);
  ok('reads the type attribute', found[0].type === 'radio');
  ok('detects the class', found[1].hasClass && found[2].hasClass);
  ok('detects a missing class', found[3].hasClass === false);
  ok(
    'is not confused by > inside a JSX expression',
    found[3].tag === 'select',
  );
}

// ---------------------------------------------------------------------------
console.log('\nB. Every public text-entry field has readable contrast');
// ---------------------------------------------------------------------------

let textFields = 0;

for (const rel of PUBLIC_FORM_FILES) {
  let src: string;
  try {
    src = readFileSync(path.join(process.cwd(), rel), 'utf8');
  } catch {
    ok(`${rel} — readable`, false, 'file not found');
    continue;
  }

  const fields = findFields(src).filter(
    (f) => !(f.type && NON_TEXT_TYPES.includes(f.type)),
  );

  if (fields.length === 0) {
    ok(`${rel} — no text-entry fields`, true);
    continue;
  }

  textFields += fields.length;
  const missing = fields.filter((f) => !f.hasClass);

  ok(
    `${rel} — ${fields.length} text-entry field${fields.length === 1 ? '' : 's'} all styled`,
    missing.length === 0,
    missing.length ? `missing on line(s) ${missing.map((f) => f.line).join(', ')}` : '',
  );
}

ok('the public flow actually has fields to check', textFields > 0, `${textFields} fields`);

// ---------------------------------------------------------------------------
console.log('\nC. .handsy-field defines what the fix depends on');
// ---------------------------------------------------------------------------

{
  const css = readFileSync(path.join(process.cwd(), 'app/globals.css'), 'utf8');
  const block = css.slice(css.indexOf('.handsy-field {'));

  ok('class exists', css.includes('.handsy-field {'));
  ok('dark text colour', /\.handsy-field\s*\{[^}]*color:\s*#111827/.test(css));
  ok('white background', /\.handsy-field\s*\{[^}]*background-color:\s*#ffffff/.test(css));
  ok('visible border', /\.handsy-field\s*\{[^}]*border:\s*1px solid #9ca3af/.test(css));
  ok(
    'readable placeholder with opacity reset for Firefox',
    /\.handsy-field::placeholder\s*\{[^}]*color:\s*#6b7280/.test(css) &&
      /\.handsy-field::placeholder\s*\{[^}]*opacity:\s*1/.test(css),
  );
  ok(
    'Safari text-fill-color override',
    /-webkit-text-fill-color:\s*#111827/.test(block),
  );
  ok(
    'font-size is 16px so iOS does not auto-zoom on focus',
    /\.handsy-field\s*\{[^}]*font-size:\s*16px/.test(css),
  );
  ok('visible focus ring', /\.handsy-field:focus\s*\{[^}]*outline:/.test(css));
  ok('option colour set for selects', /\.handsy-field option\s*\{[^}]*color:\s*#111827/.test(css));
}

// ---------------------------------------------------------------------------
console.log('\nD. Feedback questions and submission untouched');
// ---------------------------------------------------------------------------

{
  const tryThese = readFileSync(
    path.join(process.cwd(), 'app/try-these/[token]/page.tsx'),
    'utf8',
  );
  ok('submit action still bound', tryThese.includes('submitValidationFeedback'));
  ok('notes field name unchanged', tryThese.includes('.notes`}'));
  ok('photo field name unchanged', tryThese.includes('.photo`}'));
  ok('option choice field unchanged', tryThese.includes('.selectedOption`}'));
  ok('fit result field unchanged', tryThese.includes('.fitResult`}'));

  const fitForm = readFileSync(
    path.join(process.cwd(), 'app/fit/[token]/FitForm.tsx'),
    'utf8',
  );
  ok('fit form still posts its submission', /fetch\(|action=|onSubmit/.test(fitForm));
}

console.log(
  `\n${failures === 0 ? 'ALL PASS' : 'FAILURES'} — ${checks - failures}/${checks} checks passed\n`,
);
process.exit(failures === 0 ? 0 : 1);
