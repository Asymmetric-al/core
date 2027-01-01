import { compareJournal, isBooked, isMirrorOf } from "./journal-comparison";
import { compareText } from "./journal-order";

import type { JournalDifference } from "./journal-comparison";
import type { CompiledJournal, ObservedJournal } from "./journal-entry";

export type JournalStanding = "same" | "reversal" | "draft" | "gone" | "other";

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

const wordsIn = (text: string | null) => text?.split(/\s+/u) ?? [];

const standingOf = (
  expected: CompiledJournal,
  candidate: ObservedJournal,
): JournalStanding | null => {
  const words = wordsIn(candidate.reference);

  const isReversingNumber =
    expected.provider === "quickbooks" &&
    words.includes(`${expected.reference}R`);

  if (!isReversingNumber && !words.includes(expected.reference)) {
    return null;
  }

  if (isGone(candidate)) {
    return "gone";
  }

  if (!isBooked(candidate)) {
    return "draft";
  }

  if (isMirrorOf(expected, candidate)) {
    return "reversal";
  }

  return isReversingNumber ? "other" : "same";
};

export const journalsBeside = (
  expected: CompiledJournal,
  candidates: readonly ObservedJournal[],
): JournalBeside[] =>
  candidates
    .flatMap((candidate): JournalBeside[] => {
      const standing = standingOf(expected, candidate);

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
