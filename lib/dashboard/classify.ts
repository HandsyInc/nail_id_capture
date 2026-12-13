/**
 * Dashboard grouping rules (display only: nothing here changes or deletes data).
 *
 * Test and dev profiles are recognised by their name or email so they can be
 * folded away. Real profiles that share an email are shown as one person
 * ("bucket"); each person's newest profile is where new capture links go.
 * Rounds come from the label on each capture session (see lib/cohort.ts).
 */

const TEST_NAME = /(\btest\b|walkthru|pilot|\bdev\b|outline test|cohort 3 prep|^d4\.|^zz\b)/i;
const TEST_EMAIL = /(@gethandsy\.com$|^staceywelton@gmail\.com$|^tester@|^test@)/i;

export function isTestProfile(name: string, email: string | null): boolean {
  return TEST_NAME.test(name || "") || TEST_EMAIL.test((email || "").trim());
}

export type DashProfile = {
  id: string;
  name: string;
  cohorts: string[];
  captures: number;
  lastLinkAt: string | null;
};

export type DashPerson = {
  key: string;
  name: string;
  email: string | null;
  /** Newest profile: open this one to make a new capture link. */
  primaryId: string;
  profiles: DashProfile[];
  cohorts: string[];
  captures: number;
  lastLinkAt: string | null;
  /** Link created, Photos in, Sized, Feedback in (or Needs retake). */
  stage: string | null;
  /** The same steps, for the current round only (null if no link this round). */
  currentStage: string | null;
  needsReview: boolean;
  isTest: boolean;
  group: "current" | "earlier" | "test";
};
