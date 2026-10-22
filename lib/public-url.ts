/**
 * Canonical public base URL for participant-facing links.
 *
 * ── Why this is a configured constant, not something we infer ────────────
 *
 * Founder screens are used from `npm run dev` on localhost, but every link
 * they hand out is opened by a participant on their own phone. Deriving the
 * base from the current request (`headers().get('host')`, `window.location`)
 * therefore produces a link that works on the founder's machine and nowhere
 * else — and it fails silently, because the URL looks perfectly well-formed
 * right up until someone else taps it.
 *
 * So the public origin is declared once, in NEXT_PUBLIC_APP_URL, and read
 * from there regardless of where the app happens to be running.
 *
 * ── No fallbacks, on purpose ─────────────────────────────────────────────
 *
 * There is deliberately no fallback to VERCEL_URL, to the request host, or to
 * a hardcoded default. Each of those would resolve to *something* when the
 * variable is missing, which is precisely the failure being designed out. A
 * missing variable is reported as a configuration error the founder can see
 * and fix, not papered over with a plausible-looking guess.
 *
 * `localhost` is rejected outright for the same reason: a link to
 * http://localhost:3000/fit/... is not a participant link, and pasting one
 * into a message is a silent dead end.
 */

export const PUBLIC_URL_ENV_VAR = "NEXT_PUBLIC_APP_URL";

export type PublicUrlResult =
  | {
      ok: true;
      /** Complete absolute URL, e.g. https://app.example.com/fit/fit_abc */
      url: string;
      /** Origin only, no trailing slash. */
      baseUrl: string;
      /** Non-fatal note (e.g. http:// rather than https://), else null. */
      warning: string | null;
    }
  | { ok: false; reason: string };

const LOCAL_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "[::1]",
]);

function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return LOCAL_HOSTNAMES.has(h) || h.endsWith(".local") || h.endsWith(".localhost");
}

/**
 * Parses and validates NEXT_PUBLIC_APP_URL.
 *
 * Accepts a bare host ("handsy.example.com") as well as a full origin, since
 * pasting the domain without a scheme is an easy and harmless mistake —
 * https:// is assumed in that case. Everything else that could produce a
 * non-public link is rejected with a message naming the fix.
 */
export function resolvePublicBaseUrl(): PublicUrlResult {
  const raw = process.env.NEXT_PUBLIC_APP_URL?.trim();

  if (!raw) {
    return {
      ok: false,
      reason:
        `${PUBLIC_URL_ENV_VAR} is not set, so a complete public link cannot be built. ` +
        `Set it to the deployed origin (e.g. https://your-app.vercel.app) in .env.local ` +
        `and in the Vercel project's environment variables, then restart the dev server.`,
    };
  }

  // A bare host is a reasonable thing to paste; assume https rather than
  // failing on it.
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      ok: false,
      reason: `${PUBLIC_URL_ENV_VAR} is not a valid URL: ${JSON.stringify(raw)}.`,
    };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      ok: false,
      reason:
        `${PUBLIC_URL_ENV_VAR} must be an http(s) URL; got protocol ` +
        `"${parsed.protocol}" in ${JSON.stringify(raw)}.`,
    };
  }

  if (isLocalHostname(parsed.hostname)) {
    return {
      ok: false,
      reason:
        `${PUBLIC_URL_ENV_VAR} points at "${parsed.hostname}", which is not reachable by ` +
        `a participant. Set it to the public deployed domain even when running locally.`,
    };
  }

  const baseUrl = parsed.origin;

  return {
    ok: true,
    url: baseUrl,
    baseUrl,
    warning:
      parsed.protocol === "http:"
        ? `${PUBLIC_URL_ENV_VAR} uses http:// rather than https://. The link will work but is not secure.`
        : null,
  };
}

/**
 * The complete public URL for an app path.
 *
 *   publicUrl("/fit/fit_abc") -> https://your-app.vercel.app/fit/fit_abc
 *
 * Purely a display/copy helper: it never mints, reads or alters a token,
 * and nothing about link behaviour depends on it.
 */
export function publicUrl(pathname: string): PublicUrlResult {
  const base = resolvePublicBaseUrl();
  if (!base.ok) return base;

  const path = pathname.startsWith("/") ? pathname : `/${pathname}`;

  return {
    ok: true,
    url: `${base.baseUrl}${path}`,
    baseUrl: base.baseUrl,
    warning: base.warning,
  };
}

/** The public URL of a blind fit-feedback link for one token. */
export function fitFeedbackUrl(token: string): PublicUrlResult {
  return publicUrl(`/fit/${token}`);
}
