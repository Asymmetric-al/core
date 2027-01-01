import { journalsBeside } from "./journal-beside";

import type { JournalBeside, JournalStanding } from "./journal-beside";
import type { CompiledJournal, ObservedJournal } from "./journal-entry";

export type JournalSearch =
  | { readonly state: "not_found" }
  | {
      readonly state: "found";
      readonly id: string;
      readonly archived: boolean;
      readonly beside: readonly JournalBeside[];
    }
  | {
      readonly state: "differs" | "there_twice" | "reversed" | "voided";
      readonly found: readonly JournalBeside[];
    };

export const findSentJournal = (
  expected: CompiledJournal,
  candidates: readonly ObservedJournal[],
): JournalSearch => {
  const found = journalsBeside(expected, candidates);

  const has = (standing: JournalStanding) =>
    found.some((one) => one.standing === standing);

  const [booked, ...more] = found.filter(({ standing }) => standing === "same");

  if (found.length === 0) {
    return { state: "not_found" };
  }

  if (more.length > 0) {
    return { state: "there_twice", found };
  }

  if (booked === undefined && has("gone")) {
    return { state: "voided", found };
  }

  if (has("reversal")) {
    return { state: "reversed", found };
  }

  if (booked === undefined || booked.differences.length > 0) {
    return { state: "differs", found };
  }

  return {
    state: "found",
    id: booked.id,
    archived: booked.archived,
    beside: found.filter((one) => one !== booked),
  };
};
