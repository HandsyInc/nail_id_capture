import { NextResponse } from "next/server";
import { Resend } from "resend";

/**
 * Lazy Resend accessor.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * `new Resend(apiKey)` throws synchronously when the key is undefined:
 *
 *     Error: Missing API key. Pass it to the constructor `new Resend("re_123")`
 *
 * Three route modules used to construct it at MODULE SCOPE. Next.js imports
 * every route module during `next build` to collect route metadata, so that
 * constructor ran at build time — long before any request, in an environment
 * that may legitimately have no email key. The build failed rather than the
 * request.
 *
 * The key is only ever needed while actually sending an email, so it is only
 * ever read then. This mirrors the lazy `getR2Config()` pattern already used
 * in lib/r2.ts.
 *
 * ── Deliberately not a build-time requirement ────────────────────────────
 *
 * A missing RESEND_API_KEY is a runtime configuration state, not a compile
 * error. A deployment with no email key should build and serve every route
 * that does not send email — the capture flow, the founder screens, result
 * links — and fail clearly only on the three endpoints that do.
 */

let cached: Resend | null = null;

/**
 * The Resend client, or null when RESEND_API_KEY is not set.
 *
 * Never throws — callers decide what a missing key means for them. Memoised
 * so repeated requests reuse one client, but only after a successful build,
 * so an env var set later in the process lifetime is still picked up.
 */
export function getResendClient(): Resend | null {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return null;
  if (!cached) cached = new Resend(apiKey);
  return cached;
}

/** Whether this deployment can send email at all. */
export function isResendConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

/**
 * The response an email route returns when the key is genuinely absent at
 * request time.
 *
 * 503 rather than 500: the route is fine, its dependency is unconfigured, and
 * the condition is fixed by setting an env var rather than by changing code.
 * The message names the exact variable so the fix is obvious from the
 * response alone.
 */
export function emailNotConfiguredResponse(): NextResponse {
  return NextResponse.json(
    {
      error:
        "Email is not configured on this deployment: RESEND_API_KEY is not set. " +
        "Add it to the environment and redeploy.",
    },
    { status: 503 },
  );
}
