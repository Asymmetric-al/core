import { isArchived, isGone, journalsBeside } from "./journal-beside";
import { compareJournal, isBooked } from "./journal-comparison";

import type { JournalBeside } from "./journal-beside";
import type { JournalDifference } from "./journal-comparison";
import type { CompiledJournal, ObservedJournal } from "./journal-entry";

export interface JournalChange {
  readonly state:
    | "unchanged"
    | "edited"
    | "deleted"
    | "voided"
    | "replaced"
    | "reversed"
    | "there_twice";
  readonly archived: boolean;
  readonly differences: readonly JournalDifference[];
  readonly beside: readonly JournalBeside[];
}

interface JournalNow {
  readonly id: string;
  readonly current: ObservedJournal | null;
  readonly others: readonly ObservedJournal[];
}

const stateOf = (
  current: ObservedJournal | null,
  differences: readonly JournalDifference[],
  beside: readonly JournalBeside[],
): JournalChange["state"] => {
  const isCopied = beside.some(({ standing }) => standing === "same");

  if (current === null || !isBooked(current)) {
    if (isCopied) {
      return "replaced";
    }

    if (current !== null && !isGone(current)) {
      return "edited";
    }

    return current?.status === "voided" ? "voided" : "deleted";
  }

  if (isCopied) {
    return "there_twice";
  }

  if (beside.some(({ standing }) => standing === "reversal")) {
    return "reversed";
  }

  return differences.length > 0 ? "edited" : "unchanged";
};

export const describeJournalChange = (
  expected: CompiledJournal,
  { current, id, others }: JournalNow,
): JournalChange => {
  const beside = journalsBeside(
    expected,
    others.filter((other) => other.id.toLowerCase() !== id.toLowerCase()),
  ).filter(({ standing }) => standing !== "gone");

  const differences =
    current === null || isGone(current)
      ? []
      : compareJournal(expected, current);

  return {
    state: stateOf(current, differences, beside),
    archived: current !== null && isArchived(current),
    differences,
    beside,
  };
};
