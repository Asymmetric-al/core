import { compareJournal } from "./journal-comparison";
import { compareText } from "./journal-order";

import type { JournalDifference } from "./journal-comparison";
import type { CompiledJournal, ObservedJournal } from "./journal-entry";

export interface JournalBeside {
  readonly id: string;
  readonly differences: readonly JournalDifference[];
}

export interface JournalChange {
  readonly state:
    | "unchanged"
    | "edited"
    | "deleted"
    | "voided"
    | "replaced"
    | "there_twice";
  readonly differences: readonly JournalDifference[];
  readonly beside: readonly JournalBeside[];
}

interface JournalNow {
  readonly id: string;
  readonly current: ObservedJournal | null;
  readonly others: readonly ObservedJournal[];
}

const GONE: ReadonlySet<string> = new Set(["voided", "deleted"]);

const namesReference = (text: string | null, reference: string) =>
  text?.split(/\s+/u).includes(reference) ?? false;

export const describeJournalChange = (
  expected: CompiledJournal,
  { current, id, others }: JournalNow,
): JournalChange => {
  const beside = others
    .filter(
      (other) =>
        other.id.toLowerCase() !== id.toLowerCase() &&
        !GONE.has(other.status) &&
        namesReference(other.reference, expected.reference),
    )
    .map((other) => ({
      id: other.id,
      differences: compareJournal(expected, other),
    }))
    .sort((left, right) => compareText(left.id, right.id));

  if (current === null || GONE.has(current.status)) {
    const gone = current?.status === "voided" ? "voided" : "deleted";

    return {
      state: beside.length > 0 ? "replaced" : gone,
      differences: [],
      beside,
    };
  }

  const differences = compareJournal(expected, current);
  const kept = differences.length > 0 ? "edited" : "unchanged";

  return {
    state: beside.length > 0 ? "there_twice" : kept,
    differences,
    beside,
  };
};
