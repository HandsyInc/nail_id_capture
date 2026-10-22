import { notFound } from "next/navigation";

import { prisma } from "@/lib/prisma";
import { SIZES } from "@/lib/fit/contract";
import { FitForm } from "./FitForm";

// PUBLIC (token-gated; not under /dashboard or /measure). BLIND: no engine data.
export default async function FitFeedbackPage({
  params,
}: {
  params: { token: string };
}) {
  const session = await prisma.fitFeedback.findUnique({ where: { token: params.token } });
  if (!session) notFound();

  if (session.status === "SUBMITTED") {
    return (
      <main style={{ padding: "2rem", maxWidth: 640 }}>
        <h1>Thank you</h1>
        <p>Your fit feedback has been recorded. You can close this page.</p>
      </main>
    );
  }

  return (
    <FitForm
      token={params.token}
      participant={session.participantLabel}
      shape={session.shape}
      sizes={SIZES as unknown as string[]}
    />
  );
}
