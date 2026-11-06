/**
 * Which shots a recapture link asks for.
 *
 * A RECAPTURE session stores the founder's ticks as recaptureTargets:
 * [{ hand: 'LEFT', finger: 'INDEX', views: ['TOP', 'FRONT', 'SIDE'] }, ...].
 * This turns them into positions in CAPTURE_SEQUENCE. The original
 * positions are kept (not renumbered), so every photo is stored with the
 * same sequenceNumber, image type, hand and finger it would have had in a
 * full capture, and the measuring tools read it the same way.
 *
 * Returns null for a normal capture (all 30 shots).
 */
import { CAPTURE_SEQUENCE, type ShotType } from './shot-spec';

const VIEW_TO_SHOT: Record<string, ShotType> = {
  TOP: 'top-down',
  FRONT: 'transverse',
  SIDE: 'longitudinal',
};

export function shotIndexesForTargets(targets: unknown): number[] | null {
  if (!Array.isArray(targets) || targets.length === 0) return null;
  const wanted = new Set<string>();
  for (const t of targets) {
    if (!t || typeof t !== 'object') continue;
    const { hand, finger, views } = t as { hand?: unknown; finger?: unknown; views?: unknown };
    if (typeof hand !== 'string' || typeof finger !== 'string' || !Array.isArray(views)) continue;
    for (const v of views) {
      const shotType = VIEW_TO_SHOT[String(v)];
      if (shotType) wanted.add(`${shotType}|${hand.toLowerCase()}|${finger.toLowerCase()}`);
    }
  }
  const indexes = CAPTURE_SEQUENCE.flatMap((s, i) =>
    wanted.has(`${s.shotType}|${s.hand}|${s.finger}`) ? [i] : []
  );
  return indexes.length ? indexes : null;
}
