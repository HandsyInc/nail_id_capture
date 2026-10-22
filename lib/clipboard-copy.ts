/**
 * Copy-to-clipboard with a real fallback, kept out of the component so it can
 * be tested without a DOM.
 *
 * ── Why the button could fail while manual select-and-copy worked ────────
 *
 * `navigator.clipboard.writeText()` is not universally available or
 * permitted. It is undefined outside a secure context, and it can REJECT
 * (permissions policy, an iframe without clipboard-write, Safari when the
 * call is judged to have lost user activation) — and in some of those cases
 * it neither writes nor throws in a way the old code distinguished. The
 * previous implementation had no second path: if that one call did not
 * deliver, nothing reached the clipboard, even though the very same string
 * was sitting selectable in the input.
 *
 * So: try the async API, and if it does not deliver, select the real input
 * and use the synchronous `document.execCommand('copy')`, which works in
 * exactly the older/restricted contexts where the modern API does not.
 *
 * ── The text copied is the DISPLAYED text ────────────────────────────────
 *
 * The string handed to the clipboard is read from the input element's own
 * `.value`, not from the React prop. Those are the same string today, and
 * this guarantees they cannot drift: whatever the founder can see and
 * select is exactly what the button copies — no trimming, no normalisation,
 * no re-derivation.
 */

/** The subset of HTMLInputElement this needs — so tests need no DOM. */
export type CopyTarget = {
  value: string;
  readOnly: boolean;
  focus(): void;
  setSelectionRange(start: number, end: number): void;
};

export type CopyDeps = {
  /** navigator.clipboard.writeText, or null when unavailable. */
  writeText?: ((text: string) => Promise<void>) | null;
  /** document.execCommand, or null when unavailable. */
  execCommand?: ((commandId: string) => boolean) | null;
};

export type CopyOutcome = {
  /** True ONLY when the text genuinely reached the clipboard. */
  ok: boolean;
  /** Exactly what was copied (or attempted) — the displayed value. */
  text: string;
  via: "clipboard" | "execCommand" | null;
};

/**
 * The exact text to copy: the element's displayed value when there is one,
 * otherwise the supplied string. Deliberately no trim/normalise — a URL that
 * displays with a character must copy with that character.
 */
export function clipboardTextFor(
  target: CopyTarget | null | undefined,
  fallback: string,
): string {
  return target ? target.value : fallback;
}

/** Select the whole value, so a failed copy leaves it one keystroke away. */
function selectAll(target: CopyTarget, length: number): void {
  target.focus();
  target.setSelectionRange(0, length);
}

export async function copyToClipboard(
  target: CopyTarget | null | undefined,
  fallback: string,
  deps: CopyDeps,
): Promise<CopyOutcome> {
  const text = clipboardTextFor(target, fallback);

  // 1. Async Clipboard API — the fast path where it is allowed.
  if (deps.writeText) {
    try {
      await deps.writeText(text);
      return { ok: true, text, via: "clipboard" };
    } catch {
      // Fall through. A rejection here is exactly the case the fallback exists
      // for, and is not itself a failure to report.
    }
  }

  // 2. execCommand on the real input. Requires a live selection, which is why
  //    this operates on the element rather than a detached textarea: the text
  //    is already on screen and selecting it is also the manual-copy hint.
  if (target && deps.execCommand) {
    const wasReadOnly = target.readOnly;
    try {
      // iOS Safari will not reliably select inside a readonly input. Cleared
      // and restored synchronously, so the field is never actually editable
      // from the user's point of view.
      target.readOnly = false;
      selectAll(target, text.length);
      if (deps.execCommand("copy")) {
        return { ok: true, text, via: "execCommand" };
      }
    } catch {
      // fall through to the failure path
    } finally {
      target.readOnly = wasReadOnly;
    }
  }

  // 3. Nothing worked. Leave the value selected so Cmd/Ctrl+C finishes the job.
  if (target) {
    try {
      selectAll(target, text.length);
    } catch {
      // selection is a courtesy; never let it mask the real outcome
    }
  }

  return { ok: false, text, via: null };
}

/** Wires the browser's real APIs, omitting whichever is unavailable. */
export function browserCopyDeps(): CopyDeps {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  const doc = typeof document !== "undefined" ? document : undefined;

  return {
    writeText:
      nav && nav.clipboard && typeof nav.clipboard.writeText === "function"
        ? (text: string) => nav.clipboard.writeText(text)
        : null,
    execCommand:
      doc && typeof doc.execCommand === "function"
        ? (commandId: string) => doc.execCommand(commandId)
        : null,
  };
}
