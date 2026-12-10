import { prisma } from "@/lib/prisma";

// Server-only helper (kept out of the "use server" file so it is not callable from the browser).
/** The capture session behind a Try These link: the one its snapshot was measured from, else the client's latest submitted capture. */
export async function captureSessionForBundle(bundleToken: string): Promise<{ id: string; participantAnswers: unknown } | null> {
  const row = await prisma.validationFeedback.findFirst({
    where: { bundleToken },
    select: { clientId: true, lockedPrediction: { select: { snapshot: { select: { captureSessionId: true } } } } },
  });
  if (!row) return null;
  const sid = row.lockedPrediction?.snapshot?.captureSessionId ?? null;
  if (sid) {
    const s = await prisma.captureSession.findUnique({ where: { id: sid }, select: { id: true, participantAnswers: true } });
    if (s) return s;
  }
  return prisma.captureSession.findFirst({
    where: { clientId: row.clientId, status: "SUBMITTED" },
    orderBy: { submittedAt: "desc" },
    select: { id: true, participantAnswers: true },
  });
}

