import { judgeEntries } from "./journal-judgement";
import { byEntry } from "./journal-versions";

import type { CompiledJournal, JournalReading } from "./journal-entry";
import type { ConcernedJournal, OwnJournal } from "./journal-judgement";

export type JournalSearch =
  | { readonly state: "not_found" }
  | ({
      readonly state: "found" | "differs" | "voided" | "reversed";
    } & OwnJournal)
  | { readonly state: "look"; readonly entries: readonly ConcernedJournal[] };

const STATES = {
  equal: "found",
  changed: "differs",
  voided: "voided",
  deleted: "voided",
  reversed: "reversed",
} as const;

export const findSentJournal = (
  expected: CompiledJournal,
  readings: readonly JournalReading[],
): JournalSearch => {
  const judged = judgeEntries(expected, byEntry(readings), null);

  if (judged.state === "absent") {
    return { state: "not_found" };
  }

  return judged.state === "look"
    ? judged
    : { ...judged, state: STATES[judged.state] };
};
