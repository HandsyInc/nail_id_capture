import Link from "next/link";
import { getOrCreateArtist } from "@/lib/artist";
import { prisma } from "@/lib/prisma";
import ClientDirectory from "@/components/dashboard/ClientDirectory";
import { isTestProfile, type DashPerson, type DashProfile } from "@/lib/dashboard/classify";
import { COHORTS, CURRENT_COHORT } from "@/lib/cohort";

type StageSession = {
  createdAt: Date;
  status: string;
  type: string;
  cohort: string | null;
  geometrySnapshots: { lockedPredictions: { validationFeedback: { status: string }[] }[] }[];
};

/**
 * Where a person is in their latest round, read from what's already in the
 * database: no manual status changes needed.
 *   Link created -> Photos in -> Sized (predictions locked) -> Feedback in
 * Retakes count as part of the same round, so sizing done on retake photos
 * still shows as Sized.
 */
function stageOf(sessions: StageSession[]): string | null {
  const first = sessions.find((x) => x.type === "INITIAL") ?? sessions[0];
  if (!first) return null;
  const round = sessions.filter((x) => (first.cohort ? x.cohort === first.cohort : x === first));
  const preds = round.flatMap((x) => x.geometrySnapshots.flatMap((g) => g.lockedPredictions));
  if (preds.some((p) => p.validationFeedback.some((f) => f.status === "SUBMITTED"))) return "Feedback in";
  if (preds.length > 0) return "Sized";
  if (first.status === "PENDING") return "Link created";
  if (first.status === "NEEDS_RETAKE") return "Needs retake";
  // Newest retake link for this round, if any (sessions are newest first).
  const retake = round.find((x) => x.type !== "INITIAL");
  if (retake && retake.status === "PENDING") return "Retake requested";
  return "Photos in";
}

export default async function DashboardPage() {
  const artist = await getOrCreateArtist();

  const clients = await prisma.client.findMany({
    where: { artistId: artist.id },
    select: {
      id: true,
      name: true,
      email: true,
      createdAt: true,
      captureSessions: {
        orderBy: { createdAt: "desc" },
        select: {
          createdAt: true,
          status: true,
          type: true,
          cohort: true,
          geometrySnapshots: {
            select: {
              lockedPredictions: {
                select: { validationFeedback: { select: { status: true } } },
              },
            },
          },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  type C = (typeof clients)[number];
  const lastAt = (c: C) => c.captureSessions[0]?.createdAt ?? c.createdAt;

  // Real profiles that share an email are one person. Test profiles stay one per row.
  const buckets = new Map<string, C[]>();
  for (const c of clients) {
    const isTest = isTestProfile(c.name, c.email);
    const e = (c.email || "").trim().toLowerCase();
    const key = isTest || !e ? `id:${c.id}` : `email:${e}`;
    const list = buckets.get(key) || [];
    list.push(c);
    buckets.set(key, list);
  }

  const people: DashPerson[] = [...buckets.entries()].map(([key, list]) => {
    list.sort((a, b) => lastAt(b).getTime() - lastAt(a).getTime());
    const primary = list[0];
    const sessions = list.flatMap((c) => c.captureSessions).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const isTest = isTestProfile(primary.name, primary.email);
    const has = (k: string) => sessions.some((s) => s.cohort === k);
    const profiles: DashProfile[] = list.map((c) => ({
      id: c.id,
      name: c.name,
      cohorts: COHORTS.filter((k) => c.captureSessions.some((s) => s.cohort === k)),
      captures: c.captureSessions.length,
      lastLinkAt: c.captureSessions[0] ? c.captureSessions[0].createdAt.toISOString() : null,
    }));
    return {
      key,
      name: primary.name,
      email: primary.email,
      primaryId: primary.id,
      profiles,
      cohorts: COHORTS.filter(has),
      captures: sessions.length,
      lastLinkAt: sessions[0] ? sessions[0].createdAt.toISOString() : null,
      stage: stageOf(sessions),
      currentStage: stageOf(sessions.filter((s) => s.cohort === CURRENT_COHORT)),
      needsReview: false,
      isTest,
      group: isTest ? "test" : has(CURRENT_COHORT) ? "current" : "earlier",
    };
  });

  people.sort((a, b) => (b.lastLinkAt || "").localeCompare(a.lastLinkAt || ""));
  const realPeople = people.filter((p) => !p.isTest).length;
  const testProfiles = people.length - realPeople;

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-8 px-4 py-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold text-white">Handsy FIT Dashboard</h1>
          <p className="text-gray-400">Welcome, {artist.name}</p>
        </div>
        <Link
          href="/clients/new"
          className="rounded-lg bg-violet-500 px-4 py-2.5 font-semibold text-white hover:bg-violet-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-300"
        >
          + New client
        </Link>
      </header>

      <ClientDirectory
        people={people}
        current={CURRENT_COHORT}
        stats={[
          ["People", realPeople],
          ["Test profiles", testProfiles],
          ["Capture sessions", artist._count.captureSessions],
          ["Recommendations", artist._count.recommendations],
        ]}
      />
    </main>
  );
}
