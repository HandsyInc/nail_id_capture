import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { validateItems } from "@/lib/fit/contract";

/**
 * POST /api/fit/[token]/submit  (PUBLIC, token-gated — mirrors capture/submit)
 *
 * Body: { items: <ten-finger Contract C object>, collected_blind?: boolean }
 * Persists the blind fit-feedback and marks the session SUBMITTED.
 * No engine data is involved anywhere in this flow.
 */
export async function POST(req: Request, { params }: { params: { token: string } }) {
  try {
    const session = await prisma.fitFeedback.findUnique({ where: { token: params.token } });
    if (!session) {
      return NextResponse.json({ error: "Fit-feedback link not found" }, { status: 404 });
    }
    if (session.status === "SUBMITTED") {
      return NextResponse.json({ error: "This link has already been submitted" }, { status: 409 });
    }
    if (session.expiresAt && session.expiresAt.getTime() < Date.now()) {
      return NextResponse.json({ error: "This link has expired" }, { status: 410 });
    }

    const body = await req.json();
    const items = body?.items;
    const errs = validateItems(items);
    if (errs.length) {
      return NextResponse.json({ error: "Validation failed", details: errs }, { status: 400 });
    }

    await prisma.fitFeedback.update({
      where: { id: session.id },
      data: {
        items,
        status: "SUBMITTED",
        submittedAt: new Date(),
        collectedBlind: body?.collected_blind !== false,
      },
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[fit/submit] error", err);
    return NextResponse.json({ error: "Failed to submit fit feedback" }, { status: 500 });
  }
}
