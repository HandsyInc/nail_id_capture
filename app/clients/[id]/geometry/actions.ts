"use server";

import { revalidatePath } from "next/cache";
import { getOrCreateArtist } from "@/lib/artist";
import { prisma } from "@/lib/prisma";
import { runFrozenEngine, type EngineFingerValues } from "@/lib/engine-runner";
import { canonicalKeysFor } from "@/lib/engine-embedded-participants";
import {
  STATION_KEYS,
  deriveRetentions,
  deriveLmm,
  type WzPixels,
  type RetentionDerivation,
  type LmmDerivation,
} from "@/lib/measure/wz-derive";
import {
  HAND_FINGERS,
  ALL_FIELDS,
  REQUIRED_FIELDS,
  emptySnapshot,
  emptyFingerValues,
  excludedFingerValues,
  isFingerExcluded,
  includedHandFingers,
  isSnapshotComplete,
  type FingerValuesMap,
  type FieldEntry,
} from "@/lib/canonical-geometry";

async function requireOwnedClient(clientId: string) {
  const artist = await getOrCreateArtist();
  const client = await prisma.client.findFirst({
    where: { id: clientId, artistId: artist.id },
  });
  if (!client) throw new Error("Client not found");
  return { artist, client };
}

/**
 * Resolves which CaptureSession + current GeometryPackage to prefill from.
 * If sessionId is given, it must belong to this client. Otherwise falls back
 * to the client's most recently submitted session that has a GeometryPackage.
 */
async function resolveSourceGeometryPackage(clientId: string, sessionId?: string) {
  const session = sessionId
    ? await prisma.captureSession.findFirst({ where: { id: sessionId, clientId } })
    : await prisma.captureSession.findFirst({
        where: { clientId, status: "SUBMITTED" },
        orderBy: { createdAt: "desc" },
      });

  if (!session) return null;

  const gp = await prisma.geometryPackage.findFirst({
    where: { captureSessionId: session.id, isCurrent: true },
    orderBy: { version: "desc" },
  });

  return gp ? { session, geometryPackage: gp } : { session, geometryPackage: null };
}

/** The snapshot currently being edited or most recently approved for this client. */
export async function getCurrentSnapshot(clientId: string) {
  return prisma.canonicalGeometrySnapshot.findFirst({
    where: { clientId, isCurrent: true },
    orderBy: { version: "desc" },
  });
}

export async function listSnapshots(clientId: string) {
  return prisma.canonicalGeometrySnapshot.findMany({
    where: { clientId },
    orderBy: { version: "desc" },
  });
}

export async function listLockedPredictions(clientId: string) {
  return prisma.lockedPrediction.findMany({
    where: { clientId },
    orderBy: { runAt: "desc" },
    include: { snapshot: true, validationFeedback: true, resultLinks: true },
  });
}

/**
 * Creates the client's first draft snapshot, prefilling Wmax_mm and h_c from
 * the existing founder-approved chord/transverse measurements wherever they
 * exist for a finger. L_mm and W25-100 are deliberately left blank — those
 * are only ever the founder's Fiji / Human Geometry Card values for the same
 * image, never derived from app fields (chord length_mm is a different, MRR
 * construct; W(z) pixel output is never auto-converted to mm/%).
 */
export async function createAndPrefillDraft(clientId: string, sessionId?: string) {
  const { client } = await requireOwnedClient(clientId);

  const existing = await getCurrentSnapshot(client.id);
  if (existing) {
    revalidatePath(`/clients/${client.id}/geometry`);
    return;
  }

  const source = await resolveSourceGeometryPackage(client.id, sessionId);
  const fingerValues = prefillFrom(source);

  await prisma.canonicalGeometrySnapshot.create({
    data: {
      clientId: client.id,
      geometryPackageId: source?.geometryPackage?.id ?? null,
      // Provenance only — records which capture the founder was reviewing.
      // Nothing is ever derived from the session automatically.
      captureSessionId: source?.session?.id ?? null,
      version: 1,
      isCurrent: true,
      status: "DRAFT",
      fingerValues: fingerValues as unknown as object,
    },
  });

  revalidatePath(`/clients/${client.id}/geometry`);
}

/** Blank values with Wmax_mm and h_c prefilled from a capture's accepted chord/transverse work. */
function prefillFrom(source: Awaited<ReturnType<typeof resolveSourceGeometryPackage>>) {
  const fingerValues = emptySnapshot();
  const chordMeasurements =
    (source?.geometryPackage?.widthData as { chordMeasurements?: Record<string, { width_mm?: number }> } | null)
      ?.chordMeasurements ?? {};
  const icMeasurements =
    (source?.geometryPackage?.icData as { icMeasurements?: Record<string, { arcScore?: number }> } | null)
      ?.icMeasurements ?? {};

  for (const hf of HAND_FINGERS) {
    const chord = chordMeasurements[hf];
    if (chord && typeof chord.width_mm === "number") {
      fingerValues[hf].Wmax_mm = { value: chord.width_mm, provenance: "PREFILLED_CHORD" };
    }
    const ic = icMeasurements[hf];
    if (ic && typeof ic.arcScore === "number") {
      fingerValues[hf].h_c = { value: ic.arcScore, provenance: "PREFILLED_TRANSVERSE" };
    }
  }
  return fingerValues;
}

/**
 * Saves the ten-finger form values onto the current DRAFT snapshot. A field
 * keeps its PREFILLED_* provenance if the founder left it exactly as
 * prefilled; any field whose value the founder actually set or changed is
 * marked FOUNDER_ENTERED. Only ever touches a DRAFT row — an APPROVED
 * snapshot is immutable (call startNewDraftVersion first).
 */
// ---------------------------------------------------------------------------
// W(z) derivation — review, then explicit apply
// ---------------------------------------------------------------------------

export type WzReviewRow = {
  handFinger: string;
  hasRecord: boolean;
  pixels: WzPixels | null;
  retentions: RetentionDerivation | null;
  lmm: LmmDerivation | null;
  /** What the draft currently holds for W25–W100, for side-by-side compare. */
  current: Record<string, { value: number | null; provenance: string | null }>;
  currentLmm: { value: number | null; provenance: string | null } | null;
};

export type WzReview = {
  sessionId: string | null;
  savedRecords: number;
  rows: WzReviewRow[];
  derivableFingers: number;
  lmmDerivableFingers: number;
};

/**
 * Read-only review of what the saved W(z) clicks would produce.
 *
 * Derives nothing into the snapshot — this is purely what the founder looks
 * at before deciding. L_mm is computed here for display only and is never
 * written by applyDerivedWz.
 */
export async function getWzReview(clientId: string, sessionId?: string): Promise<WzReview> {
  const { client } = await requireOwnedClient(clientId);

  const session = sessionId
    ? await prisma.captureSession.findFirst({
        where: { id: sessionId, clientId: client.id },
        select: { id: true },
      })
    : await prisma.captureSession.findFirst({
        where: { clientId: client.id, status: "SUBMITTED" },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });

  const snapshot = await getCurrentSnapshot(client.id);
  const values = (snapshot?.fingerValues as unknown as FingerValuesMap) ?? {};

  if (!session) {
    return { sessionId: null, savedRecords: 0, rows: [], derivableFingers: 0, lmmDerivableFingers: 0 };
  }

  const gp = await prisma.geometryPackage.findFirst({
    where: { captureSessionId: session.id, isCurrent: true },
    orderBy: { version: "desc" },
    select: { widthData: true },
  });

  const wz =
    ((gp?.widthData as Record<string, unknown> | null)?.wzMeasurements as Record<
      string,
      { captureImageId?: string; landmarks?: { A?: unknown; B?: unknown }; pixels?: WzPixels }
    >) ?? {};

  // h_matrix for the same top-down images — needed only for the L_mm report.
  const imageIds = Object.values(wz)
    .map((r) => r?.captureImageId)
    .filter((v): v is string => typeof v === "string");

  const images = imageIds.length
    ? await prisma.captureImage.findMany({
        where: { id: { in: imageIds } },
        select: { id: true, h_matrix: true },
      })
    : [];
  const hById = new Map(images.map((i) => [i.id, i.h_matrix]));

  let derivableFingers = 0;
  let lmmDerivableFingers = 0;

  const rows: WzReviewRow[] = HAND_FINGERS.map((hf) => {
    const record = wz[hf];
    const v = values[hf];

    const current: WzReviewRow["current"] = {};
    for (const key of STATION_KEYS) {
      const entry = v?.[key];
      current[key] = { value: entry?.value ?? null, provenance: entry?.provenance ?? null };
    }

    if (!record) {
      return {
        handFinger: hf,
        hasRecord: false,
        pixels: null,
        retentions: null,
        lmm: null,
        current,
        currentLmm: v ? { value: v.L_mm.value, provenance: v.L_mm.provenance } : null,
      };
    }

    const retentions = deriveRetentions(record.pixels ?? {});
    if (retentions.ok) derivableFingers++;

    const lmm = deriveLmm(
      record.landmarks?.A as { x: number; y: number } | null,
      record.landmarks?.B as { x: number; y: number } | null,
      record.captureImageId ? hById.get(record.captureImageId) : null,
    );
    if (lmm.ok) lmmDerivableFingers++;

    return {
      handFinger: hf,
      hasRecord: true,
      pixels: record.pixels ?? null,
      retentions,
      lmm,
      current,
      currentLmm: v ? { value: v.L_mm.value, provenance: v.L_mm.provenance } : null,
    };
  });

  return {
    sessionId: session.id,
    savedRecords: Object.keys(wz).filter((k) => HAND_FINGERS.includes(k)).length,
    rows,
    derivableFingers,
    lmmDerivableFingers,
  };
}

/**
 * Applies derived W25–W100 to the current DRAFT snapshot.
 *
 * Deliberate constraints:
 *   - Refuses on an APPROVED snapshot. An approved snapshot is immutable;
 *     the founder must start a new draft version first.
 *   - Writes ONLY W25, W50, W75, W100. Never L_mm, never Wmax_mm (which
 *     stays PREFILLED_CHORD), never h_c (which stays PREFILLED_TRANSVERSE).
 *   - Never overwrites a FOUNDER_ENTERED cell unless `overwriteFounder` is
 *     explicitly true. A founder's typed number outranks a derivation.
 *   - Skips excluded fingers and any finger whose derivation failed.
 */
export async function applyDerivedWz(
  clientId: string,
  sessionId: string | undefined,
  overwriteFounder: boolean = false,
) {
  const { client } = await requireOwnedClient(clientId);

  const current = await getCurrentSnapshot(client.id);
  if (!current) throw new Error("No draft snapshot — prefill one first.");
  if (current.status !== "DRAFT") {
    throw new Error(
      "Current snapshot is APPROVED and immutable. Start a new draft version before applying derived values.",
    );
  }

  const review = await getWzReview(client.id, sessionId);
  if (review.savedRecords === 0) {
    throw new Error("No saved W(z) records for this session — nothing to derive.");
  }

  const previous = current.fingerValues as unknown as FingerValuesMap;
  const next: FingerValuesMap = { ...previous };

  let applied = 0;
  let skippedFounder = 0;

  for (const row of review.rows) {
    const prevFinger = previous[row.handFinger];
    if (!prevFinger || isFingerExcluded(prevFinger)) continue;
    if (!row.retentions?.ok) continue;

    const entry = { ...prevFinger };
    for (const key of STATION_KEYS) {
      const existing = prevFinger[key];
      if (existing?.provenance === "FOUNDER_ENTERED" && !overwriteFounder) {
        skippedFounder++;
        continue;
      }
      entry[key] = {
        value: row.retentions.retentions[key],
        provenance: "DERIVED_WZ",
      };
      applied++;
    }
    next[row.handFinger] = entry;
  }

  await prisma.canonicalGeometrySnapshot.update({
    where: { id: current.id },
    data: { fingerValues: next as unknown as object },
  });

  revalidatePath(`/clients/${client.id}/geometry`);
  return { applied, skippedFounder };
}

/**
 * Applies derived L_mm to the current DRAFT snapshot.
 *
 * Same constraints as applyDerivedWz, deliberately kept as a separate action
 * and a separate button: L_mm goes through the calibration-card transform
 * and the depth assumption, whereas W25–W100 are scale-free. The founder
 * should be able to accept one without the other.
 *
 *   - Refuses on an APPROVED snapshot.
 *   - Writes ONLY L_mm. Never Wmax_mm, h_c, or W25–W100.
 *   - Never overwrites a FOUNDER_ENTERED value unless explicitly asked.
 *   - Skips excluded fingers and any finger with no valid transform.
 *
 * Never sources L_mm from chord `length_mm` — that is an MRR long-axis, a
 * different construct, and is not read anywhere in this path.
 */
export async function applyDerivedLmm(
  clientId: string,
  sessionId: string | undefined,
  overwriteFounder: boolean = false,
) {
  const { client } = await requireOwnedClient(clientId);

  const current = await getCurrentSnapshot(client.id);
  if (!current) throw new Error("No draft snapshot — prefill one first.");
  if (current.status !== "DRAFT") {
    throw new Error(
      "Current snapshot is APPROVED and immutable. Start a new draft version before applying derived values.",
    );
  }

  const review = await getWzReview(client.id, sessionId);
  if (review.lmmDerivableFingers === 0) {
    throw new Error(
      "No finger has a valid calibration-card transform — nothing to derive for L_mm.",
    );
  }

  const previous = current.fingerValues as unknown as FingerValuesMap;
  const next: FingerValuesMap = { ...previous };

  let applied = 0;
  let skippedFounder = 0;
  let skippedNoTransform = 0;

  for (const row of review.rows) {
    const prevFinger = previous[row.handFinger];
    if (!prevFinger || isFingerExcluded(prevFinger)) continue;

    if (!row.lmm?.ok) {
      skippedNoTransform++;
      continue;
    }

    if (prevFinger.L_mm?.provenance === "FOUNDER_ENTERED" && !overwriteFounder) {
      skippedFounder++;
      continue;
    }

    next[row.handFinger] = {
      ...prevFinger,
      L_mm: { value: row.lmm.L_mm, provenance: "DERIVED_LENGTH" },
    };
    applied++;
  }

  await prisma.canonicalGeometrySnapshot.update({
    where: { id: current.id },
    data: { fingerValues: next as unknown as object },
  });

  revalidatePath(`/clients/${client.id}/geometry`);
  return { applied, skippedFounder, skippedNoTransform };
}

/** Form-action wrapper — server actions bound to <form action> must return void. */
export async function applyDerivedLmmAction(
  clientId: string,
  sessionId: string | undefined,
  _formData: FormData,
): Promise<void> {
  await applyDerivedLmm(clientId, sessionId, false);
}

/** Form-action wrapper — server actions bound to <form action> must return void. */
export async function applyDerivedWzAction(
  clientId: string,
  sessionId: string | undefined,
  _formData: FormData,
): Promise<void> {
  await applyDerivedWz(clientId, sessionId, false);
}

export async function saveSnapshotDraft(clientId: string, formData: FormData) {
  const { client } = await requireOwnedClient(clientId);

  const current = await getCurrentSnapshot(client.id);
  if (!current) throw new Error("No draft snapshot — prefill one first.");
  if (current.status !== "DRAFT") {
    throw new Error(
      "Current snapshot is already APPROVED and immutable. Start a new draft version before editing."
    );
  }

  const previous = current.fingerValues as unknown as FingerValuesMap;
  const fingerValues: FingerValuesMap = {};

  for (const hf of HAND_FINGERS) {
    const prevFinger = previous[hf];

    // Excluded fingers render no inputs on this form — leave them exactly
    // as-is rather than reading absent form fields as "cleared to null".
    // Exclusion is only ever changed via setFingerExcluded.
    if (isFingerExcluded(prevFinger)) {
      fingerValues[hf] = prevFinger;
      continue;
    }

    const entry: Record<string, FieldEntry> = {};
    for (const field of ALL_FIELDS) {
      const raw = formData.get(`${hf}.${field}`);
      const str = typeof raw === "string" ? raw.trim() : "";
      const newValue = str === "" ? null : Number(str);
      const prevEntry = prevFinger?.[field];

      if (newValue === null) {
        entry[field] = { value: null, provenance: null };
      } else if (
        prevEntry &&
        prevEntry.value === newValue &&
        (prevEntry.provenance === "PREFILLED_CHORD" ||
          prevEntry.provenance === "PREFILLED_TRANSVERSE" ||
          // Without this, saving the draft would silently re-badge every
          // applied W(z) value as FOUNDER_ENTERED and the derivation's
          // provenance would be lost on the next Save.
          prevEntry.provenance === "DERIVED_WZ" ||
          prevEntry.provenance === "DERIVED_LENGTH")
      ) {
        // Untouched prefilled/derived value — keep attributing it to the tool.
        entry[field] = prevEntry;
      } else {
        entry[field] = { value: newValue, provenance: "FOUNDER_ENTERED" };
      }
    }
    fingerValues[hf] = entry as FingerValuesMap[string];
  }

  await prisma.canonicalGeometrySnapshot.update({
    where: { id: current.id },
    data: { fingerValues: fingerValues as unknown as object },
  });

  revalidatePath(`/clients/${client.id}/geometry`);
}

/**
 * Marks one finger excluded (unavailable — e.g. injured, no usable image) or
 * reverses that. An excluded finger is never sent to the engine and never
 * counted against completeness. Only ever touches a DRAFT row.
 */
export async function setFingerExcluded(clientId: string, handFinger: string, excluded: boolean) {
  const { client } = await requireOwnedClient(clientId);

  const current = await getCurrentSnapshot(client.id);
  if (!current) throw new Error("No draft snapshot — prefill one first.");
  if (current.status !== "DRAFT") {
    throw new Error(
      "Current snapshot is already APPROVED and immutable. Start a new draft version before editing."
    );
  }

  const previous = current.fingerValues as unknown as FingerValuesMap;
  const fingerValues: FingerValuesMap = {
    ...previous,
    [handFinger]: excluded ? excludedFingerValues() : emptyFingerValues(),
  };

  await prisma.canonicalGeometrySnapshot.update({
    where: { id: current.id },
    data: { fingerValues: fingerValues as unknown as object },
  });

  revalidatePath(`/clients/${client.id}/geometry`);
}

/**
 * Approves the current DRAFT snapshot: validates all ten fingers carry the
 * six required values, then freezes it (status=APPROVED, approvedAt set).
 * No code path ever updates fingerValues on an APPROVED row again.
 */
export async function approveSnapshot(clientId: string) {
  const { artist, client } = await requireOwnedClient(clientId);

  const current = await getCurrentSnapshot(client.id);
  if (!current) throw new Error("No draft snapshot to approve.");
  if (current.status !== "DRAFT") throw new Error("Snapshot is already approved.");

  const values = current.fingerValues as unknown as FingerValuesMap;
  if (!isSnapshotComplete(values)) {
    throw new Error(
      `Snapshot is incomplete — all ten fingers need ${REQUIRED_FIELDS.join(", ")}.`
    );
  }

  await prisma.canonicalGeometrySnapshot.update({
    where: { id: current.id },
    data: {
      status: "APPROVED",
      approvedAt: new Date(),
      approvedByArtistId: artist.id,
    },
  });

  revalidatePath(`/clients/${client.id}/geometry`);
}

/**
 * Starts a new editable version, pre-filled from the current (approved)
 * snapshot's values (including their provenance tags). The approved row is
 * never modified — this only adds a new row and moves the isCurrent
 * pointer. Any LockedPrediction already created still references the old
 * snapshot id directly, so it is unaffected either way.
 */
export async function startNewDraftVersion(clientId: string, sessionId?: string) {
  const { client } = await requireOwnedClient(clientId);

  const current = await getCurrentSnapshot(client.id);
  if (!current) throw new Error("No snapshot exists yet.");
  if (current.status !== "APPROVED") {
    throw new Error("Current snapshot is still a draft — edit it directly instead.");
  }

  // A NEW capture must be measured from its own photos. Previously every new
  // version copied the approved values, so a client who captured again was
  // sized from her old capture (Chloe, Cohort 2). If the capture being
  // reviewed (named, or the most recent submitted one) is not the one the
  // approved snapshot came from, start from that capture's own prefill.
  const source = await resolveSourceGeometryPackage(client.id, sessionId);
  if (source?.session && source.session.id !== current.captureSessionId) {
    await prisma.$transaction([
      prisma.canonicalGeometrySnapshot.update({
        where: { id: current.id },
        data: { isCurrent: false },
      }),
      prisma.canonicalGeometrySnapshot.create({
        data: {
          clientId: client.id,
          geometryPackageId: source.geometryPackage?.id ?? null,
          captureSessionId: source.session.id,
          version: current.version + 1,
          isCurrent: true,
          status: "DRAFT",
          fingerValues: prefillFrom(source) as unknown as object,
        },
      }),
    ]);
    revalidatePath(`/clients/${client.id}/geometry`);
    return;
  }

  await prisma.$transaction([
    prisma.canonicalGeometrySnapshot.update({
      where: { id: current.id },
      data: { isCurrent: false },
    }),
    prisma.canonicalGeometrySnapshot.create({
      data: {
        clientId: client.id,
        geometryPackageId: current.geometryPackageId,
        captureSessionId: current.captureSessionId,
        version: current.version + 1,
        isCurrent: true,
        status: "DRAFT",
        fingerValues: current.fingerValues as object,
      },
    }),
  ]);

  revalidatePath(`/clients/${client.id}/geometry`);
}

function toEngineFingerValues(values: FingerValuesMap): Record<string, EngineFingerValues> {
  const out: Record<string, EngineFingerValues> = {};
  for (const hf of includedHandFingers(values)) {
    const v = values[hf];
    out[hf] = {
      L_mm: v.L_mm.value as number,
      Wmax_mm: v.Wmax_mm.value as number,
      W25: v.W25.value as number,
      W50: v.W50.value as number,
      W75: v.W75.value as number,
      W100: v.W100.value as number,
      h_c: v.h_c.value,
    };
  }
  return out;
}

/**
 * Runs the unmodified frozen engine against the given APPROVED snapshot for
 * one shape, then writes one immutable LockedPrediction row. Nothing in this
 * codebase ever updates or deletes a LockedPrediction after creation.
 */
export async function runEngineForCurrentSnapshot(
  clientId: string,
  shape: "ALMOND" | "COFFIN" | "STILETTO"
) {
  const { artist, client } = await requireOwnedClient(clientId);

  const snapshot = await getCurrentSnapshot(client.id);
  if (!snapshot) throw new Error("No approved snapshot for this client.");
  if (snapshot.status !== "APPROVED") throw new Error("Snapshot must be approved before running the engine.");

  const values = snapshot.fingerValues as unknown as FingerValuesMap;
  const fingerValues = toEngineFingerValues(values);
  const excludedFingers = HAND_FINGERS.filter((hf) => isFingerExcluded(values[hf]));
  const participantKey = `HANDSY_${client.id}`;

  const shapeLabel = { ALMOND: "Almond", COFFIN: "Coffin", STILETTO: "Stiletto" }[shape] as
    | "Almond"
    | "Coffin"
    | "Stiletto";

  // When this client IS one of the six participants embedded in the frozen
  // engine, carry the frozen file's own LMM_FLAG across to our injected keys.
  // Without this the flag is keyed by an id we never use (e.g. ALEXA_L_PINKY)
  // and the run silently skips a data-quality check the frozen engine DOES
  // apply to that same real finger — producing a result that can differ from
  // the frozen engine's own answer.
  //
  // undefined for every ordinary participant, which run_engine.py treats as a
  // no-op. See lib/engine-embedded-participants.ts for how the link is
  // declared (explicitly, by client id — never inferred from a name).
  const canonicalKeys = canonicalKeysFor(client.id);

  const engineResult = await runFrozenEngine(
    participantKey,
    shapeLabel,
    fingerValues,
    excludedFingers,
    canonicalKeys,
  );

  await prisma.lockedPrediction.create({
    data: {
      clientId: client.id,
      snapshotId: snapshot.id,
      shape,
      engineIdentifier: engineResult.engineIdentifier,
      engineFileSha256: engineResult.engineFileSha256,
      enginePath: engineResult.enginePath,
      results: engineResult.results,
      runByArtistId: artist.id,
    },
  });

  revalidatePath(`/clients/${client.id}/locked-predictions`);
}

/** Runs all three shapes against the current approved snapshot in one action,
 * writing three separate immutable LockedPrediction rows. */
export async function runAllThreeShapes(clientId: string) {
  for (const shape of ["ALMOND", "COFFIN", "STILETTO"] as const) {
    await runEngineForCurrentSnapshot(clientId, shape);
  }
}
