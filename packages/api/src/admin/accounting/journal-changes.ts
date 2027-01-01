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

const besides = (
  expected: CompiledJournal,
  candidates: readonly ObservedJournal[],
): JournalBeside[] =>
  candidates
    .flatMap((candidate) =>
      !GONE.has(candidate.status) &&
      namesReference(candidate.reference, expected.reference)
        ? [
            {
              id: candidate.id,
              differences: compareJournal(expected, candidate),
            },
          ]
        : [],
    )
    .sort((left, right) => compareText(left.id, right.id));

export type JournalSearch =
  | { readonly state: "not_found" }
  | { readonly state: "found"; readonly id: string }
  | {
      readonly state: "differs" | "there_twice";
      readonly found: readonly JournalBeside[];
    };

export const findSentJournal = (
  expected: CompiledJournal,
  candidates: readonly ObservedJournal[],
): JournalSearch => {
  const found = besides(expected, candidates);
  const [first, ...more] = found;

  if (first === undefined) {
    return { state: "not_found" };
  }

  if (more.length > 0) {
    return { state: "there_twice", found };
  }

  return first.differences.length === 0
    ? { state: "found", id: first.id }
    : { state: "differs", found };
};

export const describeJournalChange = (
  expected: CompiledJournal,
  { current, id, others }: JournalNow,
): JournalChange => {
  const beside = besides(
    expected,
    others.filter((other) => other.id.toLowerCase() !== id.toLowerCase()),
  );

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
