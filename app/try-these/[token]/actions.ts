"use server";

import { prisma } from "@/lib/prisma";
import { uploadToR2 } from "@/lib/r2";
import { HAND_FINGERS } from "@/lib/canonical-geometry";
import { buildTryTheseFinger } from "@/lib/try-these";

/**
 * Public, token-gated submission. No auth — matches /fit/[token] and
 * /capture/[token]'s existing public-link pattern. Writes only to
 * ValidationFeedback; never touches the LockedPrediction it's tied to.
 */
export async function submitValidationFeedback(token: string, formData: FormData) {
  const feedback = await prisma.validationFeedback.findUnique({
    where: { token },
    include: { lockedPrediction: true },
  });
  if (!feedback) throw new Error("Link not found");
  if (feedback.status === "SUBMITTED") throw new Error("Already submitted");

  const results = feedback.lockedPrediction.results as Record<string, any>;
  const items: Record<string, { selectedOption: string; fitResult: string; notes: string | null; photoKey: string | null }> = {};

  for (const hf of HAND_FINGERS) {
    const finger = buildTryTheseFinger(hf, results[hf]);
    if (finger.status.kind !== "options") continue; // skip excluded / needs-review — nothing was tried

    const selectedOption = String(formData.get(`${hf}.selectedOption`) || "").trim();
    const fitResult = String(formData.get(`${hf}.fitResult`) || "").trim();
    if (!selectedOption || !fitResult) continue; // left blank — not recorded

    const notesRaw = formData.get(`${hf}.notes`);
    const notes = typeof notesRaw === "string" && notesRaw.trim() !== "" ? notesRaw.trim() : null;

    let photoKey: string | null = null;
    const photo = formData.get(`${hf}.photo`);
    if (photo instanceof File && photo.size > 0) {
      const bytes = Buffer.from(await photo.arrayBuffer());
      const key = `try-these-feedback/${token}/${hf}.jpg`;
      await uploadToR2({ key, body: bytes, contentType: photo.type || "image/jpeg" });
      photoKey = key;
    }

    items[hf] = { selectedOption, fitResult, notes, photoKey };
  }

  await prisma.validationFeedback.update({
    where: { token },
    data: { items, status: "SUBMITTED", submittedAt: new Date() },
  });
}
