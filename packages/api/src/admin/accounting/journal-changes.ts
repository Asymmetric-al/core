import {
  isArchived,
  isGone,
  journalsBeside,
  perhapsOurs,
} from "./journal-beside";
import { compareJournal, isBooked } from "./journal-comparison";
import { sortReadings } from "./journal-copies";

import type { JournalBeside, JournalStanding } from "./journal-beside";
import type { JournalDifference } from "./journal-comparison";
import type {
  CompiledJournal,
  JournalReading,
  ObservedJournal,
  UnreadableJournal,
} from "./journal-entry";

export interface JournalChange {
  readonly state:
    | "unchanged"
    | "edited"
    | "deleted"
    | "voided"
    | "replaced"
    | "reversed"
    | "reversed_differently"
    | "there_twice"
    | "unclear";
  readonly archived: boolean;
  readonly differences: readonly JournalDifference[];
  readonly beside: readonly JournalBeside[];
  readonly unreadable: readonly UnreadableJournal[];
}

interface JournalNow {
  readonly id: string;
  readonly current: JournalReading | null;
  readonly others: readonly JournalReading[];
}

const stateOf = (
  current: ObservedJournal | null,
  differences: readonly JournalDifference[],
  beside: readonly JournalBeside[],
): JournalChange["state"] => {
  const has = (standing: JournalStanding) =>
    beside.some((one) => one.standing === standing);

  if (current === null || !isBooked(current)) {
    if (has("same")) {
      return "replaced";
    }

    if (current !== null && !isGone(current)) {
      return "edited";
    }

    return current?.status === "voided" ? "voided" : "deleted";
  }

  if (has("same")) {
    return "there_twice";
  }

  if (has("changed_reversal")) {
    return "reversed_differently";
  }

  if (has("reversal")) {
    return "reversed";
  }

  return differences.length > 0 ? "edited" : "unchanged";
};

const idOf = (reading: JournalReading) =>
  reading.state === "read" ? reading.journal.id : reading.id;

const withId = (reading: JournalReading | null, id: string): JournalReading => {
  if (reading === null) {
    return { state: "deleted", id };
  }

  return reading.state === "read"
    ? { ...reading, journal: { ...reading.journal, id } }
    : { ...reading, id };
};

export const describeJournalChange = (
  expected: CompiledJournal,
  { current: answer, id, others }: JournalNow,
): JournalChange => {
  const isOwn = (reading: JournalReading) =>
    idOf(reading)?.toLowerCase() === id.toLowerCase();

  const own = sortReadings([
    withId(answer, id),
    ...others.filter((other) => isOwn(other)).map((other) => withId(other, id)),
  ]);

  const apart = sortReadings(others.filter((other) => !isOwn(other)));
  const [current = null] = own.journals;

  const beside = journalsBeside(
    expected,
    current !== null && isBooked(current) ? current : null,
    apart.journals,
  ).filter(({ standing }) => standing !== "gone");

  const differences =
    current === null || isGone(current)
      ? []
      : compareJournal(expected, current);

  const unreadable = [
    ...own.unreadable,
    ...perhapsOurs(expected, apart.unreadable),
  ];

  return {
    state:
      unreadable.length > 0 ? "unclear" : stateOf(current, differences, beside),
    archived: current !== null && isArchived(current),
    differences,
    beside,
    unreadable,
  };
};
