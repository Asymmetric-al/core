import { compareJournal, directionOf, isBooked } from "./journal-comparison";
import { compareText } from "./journal-order";

import type { JournalDifference } from "./journal-comparison";
import type {
  CompiledJournal,
  ObservedJournal,
  UnreadableJournal,
} from "./journal-entry";

export type JournalStanding =
  | "same"
  | "reversal"
  | "changed_reversal"
  | "draft"
  | "gone"
  | "other";

export interface JournalBeside {
  readonly id: string;
  readonly standing: JournalStanding;
  readonly archived: boolean;
  readonly differences: readonly JournalDifference[];
}

const GONE: ReadonlySet<string> = new Set(["voided", "deleted"]);

export const isGone = ({ status }: ObservedJournal) => GONE.has(status);

export const isArchived = ({ status }: ObservedJournal) =>
  status === "archived";

const holds = (text: string, reference: string) =>
  new RegExp(
    String.raw`(?<![\p{L}\p{N}])${reference}(?![\p{L}\p{N}])`,
    "iu",
  ).test(text);

const numberIn = (
  { provider, reference }: CompiledJournal,
  text: string | null,
): "own" | "reversing" | null => {
  if (text === null) {
    return null;
  }

  if (provider === "quickbooks" && holds(text, `${reference}R`)) {
    return "reversing";
  }

  return holds(text, reference) ? "own" : null;
};

const standingOf = (
  expected: CompiledJournal,
  current: ObservedJournal | null,
  candidate: ObservedJournal,
): JournalStanding | null => {
  const number = numberIn(expected, candidate.reference);

  if (number === null) {
    return null;
  }

  if (isGone(candidate)) {
    return "gone";
  }

  if (!isBooked(candidate)) {
    return "draft";
  }

  if (candidate.id === current?.id) {
    return "same";
  }

  const direction = directionOf(expected, current, candidate);

  if (direction === "along") {
    return number === "own" ? "same" : "other";
  }

  return direction === "mirror" ? "reversal" : "changed_reversal";
};

export const journalsBeside = (
  expected: CompiledJournal,
  current: ObservedJournal | null,
  candidates: readonly ObservedJournal[],
): JournalBeside[] =>
  candidates
    .flatMap((candidate): JournalBeside[] => {
      const standing = standingOf(expected, current, candidate);

      return standing === null
        ? []
        : [
            {
              id: candidate.id,
              standing,
              archived: isArchived(candidate),
              differences: compareJournal(expected, candidate),
            },
          ];
    })
    .sort((left, right) => compareText(left.id, right.id));

export const perhapsOurs = (
  expected: CompiledJournal,
  unreadable: readonly UnreadableJournal[],
): UnreadableJournal[] =>
  unreadable.filter(
    ({ reference }) =>
      reference === null || numberIn(expected, reference) !== null,
  );
