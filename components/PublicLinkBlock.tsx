import { PUBLIC_URL_ENV_VAR, publicUrl } from "@/lib/public-url";

import { CopyLinkField, type CopyLinkTone } from "./CopyLinkField";

/**
 * One already-issued link, shown as its complete public URL with a copy
 * button.
 *
 * ── Display only ─────────────────────────────────────────────────────────
 *
 * Takes the path of a link that ALREADY EXISTS and renders it. It never
 * mints, rotates, revokes or reads a token, and no link behaviour depends on
 * it — the same token resolves identically whether or not this component is
 * on screen.
 *
 * A server component, so `publicUrl()` reads the configured origin at render
 * time and only the finished string crosses into the client component. That
 * keeps the "never infer a base URL from the browser" rule structurally true
 * rather than merely observed.
 *
 * ── Why the fallback shows the tail ──────────────────────────────────────
 *
 * When NEXT_PUBLIC_APP_URL is unset the link is still perfectly valid and
 * already in the participant's hands; only our ability to *display* it in
 * full is missing. So the tail is still rendered — losing sight of an issued
 * link would be worse than showing a partial one — alongside a warning that
 * names the variable. What is never done is quietly emitting a localhost URL
 * that looks complete and is a dead end for the recipient.
 */
export function PublicLinkBlock({
  path,
  label,
  tone = "light",
  buttonLabel,
}: {
  /** Route tail of the already-issued link, e.g. `/try-these/set/<token>`. */
  path: string;
  label?: string;
  tone?: CopyLinkTone;
  buttonLabel?: string;
}) {
  const link = publicUrl(path);

  if (!link.ok) {
    const warn = tone === "dark" ? "#fbbf24" : "#b45309";
    const muted = tone === "dark" ? "#94a3b8" : "#475569";
    return (
      <div>
        {label ? (
          <div style={{ fontSize: "0.85rem", color: muted, marginBottom: 4 }}>{label}</div>
        ) : null}
        <div
          style={{
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
            fontSize: "0.82rem",
            wordBreak: "break-all",
            color: muted,
          }}
        >
          {path}
        </div>
        <div style={{ marginTop: 4, fontSize: "0.78rem", color: warn }}>
          Full URL unavailable — {PUBLIC_URL_ENV_VAR} is not configured. The link itself is
          unaffected.
        </div>
      </div>
    );
  }

  return (
    <div>
      <CopyLinkField url={link.url} label={label} tone={tone} buttonLabel={buttonLabel} />
      {link.warning ? (
        <div
          style={{
            marginTop: 6,
            fontSize: "0.78rem",
            color: tone === "dark" ? "#fbbf24" : "#b45309",
          }}
        >
          {link.warning}
        </div>
      ) : null}
    </div>
  );
}
