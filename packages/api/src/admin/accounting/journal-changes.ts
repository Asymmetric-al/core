import { judgeEntries } from "./journal-judgement";
import { byEntry } from "./journal-versions";

import type { CompiledJournal, JournalReading } from "./journal-entry";
import type { ConcernedJournal, OwnJournal } from "./journal-judgement";

export type JournalChange =
  | ({
      readonly state:
        | "unchanged"
        | "edited"
        | "deleted"
        | "voided"
        | "reversed";
    } & OwnJournal)
  | { readonly state: "look"; readonly entries: readonly ConcernedJournal[] };

interface JournalNow {
  readonly id: string;
  readonly current: JournalReading | null;
  readonly others: readonly JournalReading[];
}

const STATES = {
  equal: "unchanged",
  changed: "edited",
  voided: "voided",
  deleted: "deleted",
  reversed: "reversed",
} as const;

const idOf = (reading: JournalReading) =>
  reading.state === "read" ? reading.journal.id : reading.id;

const withId = (reading: JournalReading, id: string): JournalReading =>
  reading.state === "read"
    ? { ...reading, journal: { ...reading.journal, id } }
    : { ...reading, id };

export const describeJournalChange = (
  expected: CompiledJournal,
  { current, id, others }: JournalNow,
): JournalChange => {
  const readings = [
    withId(current ?? { state: "deleted", id }, id),
    ...others.map((other) =>
      idOf(other)?.toLowerCase() === id.toLowerCase()
        ? withId(other, id)
        : other,
    ),
  ];

  const judged = judgeEntries(expected, byEntry(readings), id);

  if (judged.state === "absent") {
    return { state: "look", entries: [] };
  }

  return judged.state === "look"
    ? judged
    : { ...judged, state: STATES[judged.state] };
};
