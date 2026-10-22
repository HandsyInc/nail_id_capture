"use client";

import { useRef, useState } from "react";

import { browserCopyDeps, copyToClipboard } from "@/lib/clipboard-copy";

/**
 * A complete public URL, shown in full and copyable in one click.
 *
 * Display only — it receives an already-built URL string and never derives
 * one from window.location, which would reintroduce the localhost problem
 * this component exists to make impossible to miss.
 *
 * The URL is rendered in a readonly <input> rather than a <div> so it can be
 * selected, dragged and copied by hand on any browser, including when the
 * async clipboard API is unavailable (older Safari, or any non-secure
 * context). The button is the fast path, not the only path.
 */
/**
 * `tone` only affects the label, button and error text. The input itself is
 * always a white field with explicitly dark text, on both tones: globals.css
 * sets a near-white body colour on a dark gradient, so any field that does
 * not set BOTH its background and its colour renders white-on-white. That is
 * the exact bug scripts/public-form-contrast.test.ts exists to catch.
 */
export type CopyLinkTone = "light" | "dark";

const TONES: Record<
  CopyLinkTone,
  { label: string; button: string; buttonText: string; error: string }
> = {
  light: { label: "#475569", button: "#0f172a", buttonText: "#ffffff", error: "#b45309" },
  dark: { label: "#94a3b8", button: "#0d9488", buttonText: "#ffffff", error: "#fbbf24" },
};

export function CopyLinkField({
  url,
  label,
  buttonLabel = "Copy full link",
  tone = "light",
}: {
  url: string;
  label?: string;
  buttonLabel?: string;
  tone?: CopyLinkTone;
}) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const palette = TONES[tone];

  /**
   * Copies the input's OWN displayed value — not the `url` prop — so what is
   * copied is provably what is on screen.
   *
   * Two paths: navigator.clipboard first, then a real selection plus
   * document.execCommand('copy'). "Copied" appears only when one of them
   * actually delivered; a failure says so and leaves the text selected.
   */
  async function handleCopy() {
    setFailed(false);

    const outcome = await copyToClipboard(inputRef.current, url, browserCopyDeps());

    if (outcome.ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } else {
      setFailed(true);
      setTimeout(() => setFailed(false), 6000);
    }
  }

  return (
    <div>
      {label ? (
        <div style={{ fontSize: "0.85rem", color: palette.label, marginBottom: 4 }}>{label}</div>
      ) : null}

      <div style={{ display: "flex", gap: 8, alignItems: "stretch", flexWrap: "wrap" }}>
        <input
          ref={inputRef}
          type="text"
          readOnly
          // The exact URL, nothing appended or wrapped. This value is what the
          // copy button reads back, so displayed and copied cannot diverge.
          value={url}
          spellCheck={false}
          autoComplete="off"
          onFocus={(e) => e.currentTarget.select()}
          aria-label={label ?? "Public link"}
          style={{
            flex: "1 1 320px",
            minWidth: 0,
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
            fontSize: "0.85rem",
            padding: "8px 10px",
            border: "1px solid #cbd5e1",
            borderRadius: 6,
            background: "white",
            color: "#0f172a",
          }}
        />
        <button
          type="button"
          onClick={handleCopy}
          style={{
            padding: "8px 12px",
            background: copied ? "#059669" : palette.button,
            color: palette.buttonText,
            border: "none",
            borderRadius: 6,
            cursor: "pointer",
            whiteSpace: "nowrap",
            flex: "0 0 auto",
          }}
        >
          {copied ? "Copied ✓" : buttonLabel}
        </button>
      </div>

      {failed ? (
        <div style={{ marginTop: 6, fontSize: "0.8rem", color: palette.error }}>
          Could not copy automatically. The link is selected above — press
          {" "}
          {"⌘"}/Ctrl + C to copy it.
        </div>
      ) : null}
    </div>
  );
}
