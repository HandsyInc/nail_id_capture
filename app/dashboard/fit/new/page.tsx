import Link from "next/link";

import { getOrCreateArtist } from "@/lib/artist";
import { prisma } from "@/lib/prisma";
import { SHAPES } from "@/lib/fit/contract";
import { startFitFeedbackSession } from "@/lib/fit/actions";
import { fitFeedbackUrl, PUBLIC_URL_ENV_VAR } from "@/lib/public-url";
import { CopyLinkField } from "@/components/CopyLinkField";

/**
 * The issued link, shown as a complete public HTTPS URL.
 *
 * The token and everything downstream of it are untouched — this only
 * changes how the already-issued link is presented. When
 * NEXT_PUBLIC_APP_URL is missing or points somewhere a participant cannot
 * reach, the token is still shown (so nothing is lost) but the URL is
 * withheld and the misconfiguration is stated plainly, rather than emitting
 * a localhost link that looks fine and silently fails for the recipient.
 */
function IssuedFitLink({ token }: { token: string }) {
  const link = fitFeedbackUrl(token);

  if (!link.ok) {
    return (
      <div
        style={{
          margin: "1rem 0",
          padding: "1rem",
          background: "#fffbeb",
          border: "1px solid #f59e0b",
          borderRadius: 8,
        }}
      >
        <strong>Link created — but it cannot be displayed as a full URL.</strong>
        <p style={{ margin: "0.5rem 0", color: "#92400e" }}>{link.reason}</p>
        <div style={{ fontSize: "0.85rem", color: "#475569" }}>
          The link itself is valid and already issued. Its path is:
        </div>
        <div
          style={{
            marginTop: 4,
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
            wordBreak: "break-all",
          }}
        >
          {`/fit/${token}`}
        </div>
        <div style={{ marginTop: 8, fontSize: "0.8rem", color: "#92400e" }}>
          Set <code>{PUBLIC_URL_ENV_VAR}</code> and reload this page to get a copyable
          public link.
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        margin: "1rem 0",
        padding: "1rem",
        background: "#ecfdf5",
        border: "1px solid #10b981",
        borderRadius: 8,
      }}
    >
      <strong>Link created.</strong> Share this URL with the participant:
      <div style={{ marginTop: 10 }}>
        <CopyLinkField url={link.url} />
      </div>
      {link.warning ? (
        <div style={{ marginTop: 8, fontSize: "0.8rem", color: "#92400e" }}>{link.warning}</div>
      ) : null}
    </div>
  );
}

// Protected by middleware (/dashboard(.*)). Generates a blind fit-feedback link.
export default async function NewFitFeedbackPage({
  searchParams,
}: {
  searchParams: { client?: string; token?: string };
}) {
  const artist = await getOrCreateArtist();
  const clients = await prisma.client.findMany({
    where: { artistId: artist.id },
    orderBy: { createdAt: "desc" },
  });

  const token = searchParams?.token;

  return (
    <main style={{ padding: "2rem", maxWidth: 720 }}>
      <p>
        <Link href="/dashboard">← Back to Dashboard</Link>
      </p>
      <h1>Generate Blind Fit-Feedback Link</h1>
      <p style={{ color: "#475569" }}>
        The participant records their own per-finger, per-construction choice. This link is{" "}
        <strong>blind</strong> — it never shows HANDSY&rsquo;s prediction. Lock the engine prediction first,
        then send this link.
      </p>

      {token && <IssuedFitLink token={token} />}

      <form action={startFitFeedbackSession} style={{ display: "grid", gap: "0.75rem", marginTop: "1rem" }}>
        <label>
          Client{" "}
          <select name="clientId" required style={{ color: "black" }} defaultValue={searchParams?.client || ""}>
            <option value="" disabled>
              Select a client…
            </option>
            {clients.map((c: any) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>

        <label>
          Participant label (optional){" "}
          <input name="participantLabel" placeholder="e.g. LILY" style={{ color: "black" }} />
        </label>

        <label>
          Shape{" "}
          <select name="shape" required style={{ color: "black" }}>
            {SHAPES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>

        <fieldset style={{ border: "1px solid #e2e8f0", borderRadius: 8, padding: "0.75rem" }}>
          <legend style={{ color: "#475569" }}>Locked prediction (join metadata — never shown to participant)</legend>
          <label style={{ display: "block" }}>
            Locked run file{" "}
            <input name="lockedRunFile" placeholder="e.g. PROSPECTIVE_…_LILY_Coffin_<ts>.json" style={{ color: "black", width: "100%" }} />
          </label>
          <label style={{ display: "block", marginTop: 6 }}>
            Locked run sha256{" "}
            <input name="lockedRunSha" placeholder="optional" style={{ color: "black", width: "100%" }} />
          </label>
        </fieldset>

        <button type="submit" style={{ padding: "8px 12px", background: "#0f172a", color: "white", borderRadius: 6, width: "fit-content" }}>
          Generate Blind Link
        </button>
      </form>
    </main>
  );
}
