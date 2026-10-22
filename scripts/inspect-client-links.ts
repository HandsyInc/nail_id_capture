/**
 * Read-only report of one client's snapshots, locked predictions and feedback
 * links — and specifically whether a live COMBINED link exists.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/inspect-client-links.ts Kiva
 *
 * Every query is a SELECT. Nothing here creates, updates, deletes or expires
 * a snapshot, a locked prediction, a token or a bundle. Safe to run against
 * production.
 *
 * Written because the Locked Predictions screen hides the "Generate Combined
 * Try These Link" card entirely when its two conditions are not met, with no
 * explanation of which one failed:
 *
 *   1. the client's CURRENT snapshot (isCurrent = true) is APPROVED, and
 *   2. at least one LockedPrediction points at that same snapshot id.
 *
 * Starting a new draft version flips isCurrent to the draft, so a client with
 * a perfectly good approved v1 and three predictions can still show no card.
 * This prints both conditions directly.
 */

import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const needle = process.argv[2];

if (!needle) {
  console.error("Usage: npx tsx --tsconfig tsconfig.json scripts/inspect-client-links.ts <client name>");
  process.exit(2);
}

async function main() {
  const clients = await prisma.client.findMany({
    where: { name: { contains: needle, mode: "insensitive" } },
    select: { id: true, name: true },
  });

  if (clients.length === 0) {
    console.log(`No client whose name contains ${JSON.stringify(needle)}.`);
    return;
  }

  for (const client of clients) {
    console.log(`\n${"=".repeat(70)}\n${client.name}   ${client.id}\n${"=".repeat(70)}`);

    const snapshots = await prisma.canonicalGeometrySnapshot.findMany({
      where: { clientId: client.id },
      orderBy: { version: "desc" },
      select: { id: true, version: true, status: true, isCurrent: true },
    });

    console.log("\nSnapshots");
    for (const s of snapshots) {
      console.log(
        `  v${String(s.version).padEnd(3)} ${s.status.padEnd(9)} ${s.isCurrent ? "← CURRENT" : ""}  ${s.id}`,
      );
    }

    const current = snapshots.find((s) => s.isCurrent) ?? null;

    const predictions = await prisma.lockedPrediction.findMany({
      where: { clientId: client.id },
      orderBy: { runAt: "desc" },
      select: { id: true, shape: true, runAt: true, snapshotId: true },
    });

    console.log(`\nLocked predictions (${predictions.length})`);
    for (const p of predictions) {
      const v = snapshots.find((s) => s.id === p.snapshotId);
      console.log(
        `  ${p.shape.padEnd(9)} snapshot v${v?.version ?? "?"}  ${p.runAt.toISOString()}`,
      );
    }

    const feedback = await prisma.validationFeedback.findMany({
      where: { clientId: client.id },
      orderBy: { createdAt: "asc" },
      select: {
        token: true,
        bundleToken: true,
        status: true,
        expiresAt: true,
        createdAt: true,
        lockedPrediction: { select: { shape: true, snapshotId: true } },
      },
    });

    console.log(`\nFeedback links (${feedback.length})`);
    const now = Date.now();
    for (const f of feedback) {
      const live = f.expiresAt.getTime() > now;
      const kind = f.bundleToken ? `bundle ${f.bundleToken.slice(0, 12)}…` : "single-style";
      console.log(
        `  ${(f.lockedPrediction?.shape ?? "?").padEnd(9)} ${kind.padEnd(26)} ${f.status.padEnd(9)} ${live ? "live" : "EXPIRED"}`,
      );
    }

    // ── The two conditions that decide whether the founder card appears ──
    const predsOnCurrent = current
      ? predictions.filter((p) => p.snapshotId === current.id)
      : [];

    const liveBundleTokens = new Set(
      feedback
        .filter(
          (f) =>
            f.bundleToken &&
            f.status === "PENDING" &&
            f.expiresAt.getTime() > now &&
            current &&
            f.lockedPrediction?.snapshotId === current.id,
        )
        .map((f) => f.bundleToken as string),
    );

    console.log("\nCombined-link readiness");
    console.log(`  current snapshot APPROVED ......... ${current?.status === "APPROVED" ? "YES" : `NO (${current ? `v${current.version} is ${current.status}` : "none"})`}`);
    console.log(`  predictions on current snapshot ... ${predsOnCurrent.length}` +
      (predsOnCurrent.length ? ` (${[...new Set(predsOnCurrent.map((p) => p.shape))].join(", ")})` : ""));
    console.log(`  live combined link ................ ${liveBundleTokens.size > 0 ? [...liveBundleTokens].join(", ") : "none"}`);

    if (liveBundleTokens.size > 0) {
      console.log("\n  → A combined link already exists. Full URL:");
      for (const t of liveBundleTokens) {
        console.log(`     ${process.env.NEXT_PUBLIC_APP_URL ?? "<NEXT_PUBLIC_APP_URL unset>"}/try-these/set/${t}`);
      }
    } else if (current?.status === "APPROVED" && predsOnCurrent.length > 0) {
      console.log("\n  → No live combined link, but the card WILL be showing.");
      console.log("     Click 'Generate Combined Try These Link' on Locked Predictions.");
    } else if (current?.status !== "APPROVED") {
      const approvedWithPreds = snapshots.filter(
        (s) => s.status === "APPROVED" && predictions.some((p) => p.snapshotId === s.id),
      );
      console.log("\n  → The combined-link card is HIDDEN because the current snapshot is not approved.");
      if (approvedWithPreds.length > 0) {
        console.log(
          `     Earlier approved snapshot(s) with predictions exist: ${approvedWithPreds
            .map((s) => `v${s.version}`)
            .join(", ")}.`,
        );
        console.log("     Approving the current draft (or making an approved version current) restores the card.");
      }
    } else {
      console.log("\n  → Current snapshot is approved but has no locked predictions. Run the engine first.");
    }
  }
}

main()
  .catch((err) => {
    console.error("ERROR:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
