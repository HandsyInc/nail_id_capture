"use server";

import { revalidatePath } from "next/cache";
import { getOrCreateArtist } from "@/lib/artist";
import { prisma } from "@/lib/prisma";
import { runFrozenEngine, type EngineFingerValues } from "@/lib/engine-runner";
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

/**
 * Saves the ten-finger form values onto the current DRAFT snapshot. A field
 * keeps its PREFILLED_* provenance if the founder left it exactly as
 * prefilled; any field whose value the founder actually set or changed is
 * marked FOUNDER_ENTERED. Only ever touches a DRAFT row — an APPROVED
 * snapshot is immutable (call startNewDraftVersion first).
 */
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
        (prevEntry.provenance === "PREFILLED_CHORD" || prevEntry.provenance === "PREFILLED_TRANSVERSE")
      ) {
        // Untouched prefilled value — keep attributing it to the tool.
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
export async function startNewDraftVersion(clientId: string) {
  const { client } = await requireOwnedClient(clientId);

  const current = await getCurrentSnapshot(client.id);
  if (!current) throw new Error("No snapshot exists yet.");
  if (current.status !== "APPROVED") {
    throw new Error("Current snapshot is still a draft — edit it directly instead.");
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
  const engineResult = await runFrozenEngine(participantKey, shapeLabel, fingerValues, excludedFingers);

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
