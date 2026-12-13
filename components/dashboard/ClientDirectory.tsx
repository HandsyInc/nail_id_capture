"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { DashPerson } from "@/lib/dashboard/classify";

const STAGE_STYLE: Record<string, string> = {
  "Link created": "text-gray-300",
  "Photos in": "text-amber-300",
  Sized: "text-sky-300",
  "Feedback in": "text-emerald-300",
  "Needs retake": "text-rose-300",
  "Retake requested": "text-gray-400",
};

function fmt(d: string | null) {
  if (!d) return "No capture link yet";
  return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function Row({ p }: { p: DashPerson }) {
  const older = p.profiles.slice(1);
  return (
    <li className="rounded-lg border border-gray-700 bg-gray-800/70 hover:border-violet-400">
      <Link
        href={`/clients/${p.primaryId}`}
        className="flex flex-col gap-2 rounded-lg px-4 py-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 sm:flex-row sm:items-center sm:gap-4"
      >
        <span className="min-w-0 sm:flex-1">
          <span className="block font-semibold text-gray-100">{p.name}</span>
          <span className="block break-all text-sm text-gray-400">{p.email || "No email"}</span>
        </span>
        <span className="flex flex-wrap items-center gap-2 text-sm">
          {p.needsReview && (
            <span className="rounded-full bg-amber-400/15 px-2.5 py-0.5 font-medium text-amber-300">Needs review</span>
          )}
          {p.cohorts.length > 0 && <span className="text-violet-300">{p.cohorts.join(" · ")}</span>}
          {(() => {
            const st = p.group === "current" ? p.currentStage : p.stage;
            return st && <span className={`font-medium ${STAGE_STYLE[st] || "text-gray-300"}`}>{st}</span>;
          })()}
          <span className="text-gray-500">{fmt(p.lastLinkAt)}</span>
          <span className="text-gray-500">
            {p.captures} {p.captures === 1 ? "capture" : "captures"}
          </span>
        </span>
      </Link>
      {older.length > 0 && (
        <details className="border-t border-gray-700 px-4 py-2 text-sm">
          <summary className="cursor-pointer text-gray-400">
            {older.length} older {older.length === 1 ? "profile" : "profiles"} for this person
          </summary>
          <ul className="mt-2 flex flex-col gap-1">
            {older.map((o) => (
              <li key={o.id}>
                <Link href={`/clients/${o.id}`} className="text-sky-300 hover:underline">
                  {o.name}
                </Link>{" "}
                <span className="text-gray-400">
                  {o.cohorts.join(" · ") || "No captures"} · {fmt(o.lastLinkAt)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

function Section({
  title,
  note,
  items,
  folded,
  searching,
}: {
  title: string;
  note: string;
  items: DashPerson[];
  folded?: boolean;
  searching?: boolean;
}) {
  const body =
    items.length === 0 ? (
      <p className="text-sm text-gray-400">{searching ? "No matches." : "Nothing here yet."}</p>
    ) : (
      <ul className="flex flex-col gap-2">{items.map((p) => <Row key={p.key} p={p} />)}</ul>
    );
  if (folded) {
    return (
      <details className="rounded-xl border border-gray-700 bg-gray-900/40 p-4">
        <summary className="cursor-pointer text-lg font-semibold text-gray-200">
          {title} <span className="text-gray-400">({items.length})</span>
        </summary>
        <p className="mb-3 mt-1 text-sm text-gray-400">{note}</p>
        {body}
      </details>
    );
  }
  return (
    <section>
      <h2 className="text-xl font-semibold text-gray-100">
        {title} <span className="text-gray-400">({items.length})</span>
      </h2>
      <p className="mb-3 text-sm text-gray-400">{note}</p>
      {body}
    </section>
  );
}

type Action = { key: string; label: string; stages: string[]; note: string; you: boolean };

const ACTIONS: Action[] = [
  { key: "size", label: "Ready to size", stages: ["Photos in"], note: "Photos are in. Size them and lock their predictions.", you: true },
  { key: "retake", label: "Retakes", stages: ["Needs retake"], note: "Captures sent back for a retake. Check if new photos came in.", you: true },
  { key: "feedback", label: "Feedback in", stages: ["Feedback in"], note: "Fit feedback has arrived. Read it and let Claude know.", you: true },
  { key: "waiting", label: "Waiting on photos", stages: ["Link created", "Retake requested"], note: "Link or retake link made, no photos yet. Nothing for you to do.", you: false },
];

export default function ClientDirectory({
  people,
  current,
  stats,
}: {
  people: DashPerson[];
  current: string;
  stats: [string, number][];
}) {
  const [q, setQ] = useState("");
  const [action, setAction] = useState<string | null>(null);
  const s = q.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!s) return people;
    return people.filter(
      (p) =>
        (p.email || "").toLowerCase().includes(s) ||
        p.profiles.some((o) => o.name.toLowerCase().includes(s))
    );
  }, [s, people]);

  const searching = !!s;
  const real = people.filter((p) => !p.isTest && p.group === "current");
  const inStage = (a: Action) => real.filter((p) => !!p.currentStage && a.stages.includes(p.currentStage));
  const active = ACTIONS.find((a) => a.key === action) || null;

  return (
    <div className="flex flex-col gap-8">
      <section>
        <h2 className="mb-2 text-sm font-medium uppercase tracking-wide text-gray-400">{current}: what needs you</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {ACTIONS.map((a) => {
            const n = inStage(a).length;
            const hot = a.you && n > 0;
            const on = action === a.key;
            return (
              <button
                key={a.key}
                type="button"
                onClick={() => setAction(on ? null : a.key)}
                className={`rounded-xl border p-4 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-300 ${
                  on
                    ? "border-violet-400 bg-violet-500/20"
                    : hot
                    ? "border-amber-400/70 bg-amber-400/10 hover:border-amber-300"
                    : "border-gray-700 bg-gray-800/60 hover:border-gray-500"
                }`}
              >
                <div className={`text-sm ${hot ? "text-amber-200" : "text-gray-400"}`}>{a.label}</div>
                <div className={`text-2xl font-semibold ${hot ? "text-amber-100" : "text-white"}`}>{n}</div>
              </button>
            );
          })}
        </div>
      </section>

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map(([label, n]) => (
          <div key={label} className="rounded-lg border border-gray-800 bg-gray-900/40 px-4 py-2">
            <div className="text-xs text-gray-500">{label}</div>
            <div className="text-lg font-semibold text-gray-300">{n}</div>
          </div>
        ))}
      </section>

      {active && (
        <section>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-xl font-semibold text-gray-100">
              {active.label} <span className="text-gray-400">({inStage(active).length})</span>
            </h2>
            <button type="button" onClick={() => setAction(null)} className="text-sm text-sky-300 hover:underline">
              Show everyone
            </button>
          </div>
          <p className="mb-3 text-sm text-gray-400">{active.note}</p>
          {inStage(active).length === 0 ? (
            <p className="text-sm text-gray-400">Nothing here right now.</p>
          ) : (
            <ul className="flex flex-col gap-2">{inStage(active).map((p) => <Row key={p.key} p={p} />)}</ul>
          )}
        </section>
      )}

      {!active && (<>
      <label className="block">
        <span className="mb-1 block text-sm text-gray-300">Find a person</span>
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Name or email"
          className="handsy-field w-full rounded-lg px-3 py-2.5"
          autoComplete="off"
        />
      </label>

      <Section
        title={current}
        note={`Everyone with a ${current} capture link. Click a person to open their newest profile.`}
        items={filtered.filter((p) => p.group === "current")}
        searching={searching}
      />
      <Section
        title="Earlier rounds"
        note="People with no link in the current round yet. To add them to this round, open them and press Start Capture Session."
        items={filtered.filter((p) => p.group === "earlier")}
        searching={searching}
      />
      <Section
        title="Test and dev profiles"
        note="Your own tests, walkthroughs and engine dev clients. Folded away, nothing deleted."
        items={filtered.filter((p) => p.group === "test")}
        folded={!searching}
        searching={searching}
      />
      </>)}
    </div>
  );
}
