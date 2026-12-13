/**
 * Validation rounds. Every capture session carries one of these labels, so one
 * person can keep a single profile with each round's capture labelled.
 *
 * To open a new round: set CURRENT_COHORT to the next label (add it to
 * COHORTS if it isn't there). New capture links default to CURRENT_COHORT.
 */
export const COHORTS = ["Pilot", "Cohort 1", "Cohort 2", "Cohort 3", "Cohort 4", "Cohort 5", "Cohort 6"] as const;

export const CURRENT_COHORT = "Cohort 3";

export function isKnownCohort(v: unknown): v is string {
  return typeof v === "string" && (COHORTS as readonly string[]).includes(v);
}
