import { journalsBeside, perhapsOurs } from "./journal-beside";
import { sortReadings } from "./journal-copies";

import type { JournalBeside, JournalStanding } from "./journal-beside";
import type {
  CompiledJournal,
  JournalReading,
  ObservedJournal,
  UnreadableJournal,
} from "./journal-entry";

export type JournalSearch =
  | { readonly state: "not_found" }
  | {
      readonly state: "found";
      readonly id: string;
      readonly archived: boolean;
      readonly beside: readonly JournalBeside[];
    }
  | {
      readonly state: "unclear";
      readonly found: readonly JournalBeside[];
      readonly unreadable: readonly UnreadableJournal[];
    }
  | {
      readonly state:
        | "differs"
        | "there_twice"
        | "reversed"
        | "reversed_differently"
        | "only_reversal"
        | "voided";
      readonly found: readonly JournalBeside[];
    };

const copiesIn = (found: readonly JournalBeside[]) =>
  found.filter(({ standing }) => standing === "same");

const journalsFound = (
  expected: CompiledJournal,
  journals: readonly ObservedJournal[],
) => {
  const found = journalsBeside(expected, null, journals);
  const [own, ...more] = copiesIn(found);

  return own === undefined || more.length > 0
    ? found
    : journalsBeside(
        expected,
        journals.find(({ id }) => id === own.id) ?? null,
        journals,
      );
};

const stateOf = (
  found: readonly JournalBeside[],
  [booked, ...more]: readonly JournalBeside[],
) => {
  const has = (standing: JournalStanding) =>
    found.some((one) => one.standing === standing);

  if (more.length > 0) {
    return "there_twice";
  }

  if (booked === undefined) {
    if (has("gone")) {
      return "voided";
    }

    return has("reversal") || has("changed_reversal")
      ? "only_reversal"
      : "differs";
  }

  if (has("changed_reversal")) {
    return "reversed_differently";
  }

  if (has("reversal")) {
    return "reversed";
  }

  return booked.differences.length > 0 ? "differs" : "found";
};

export const findSentJournal = (
  expected: CompiledJournal,
  readings: readonly JournalReading[],
): JournalSearch => {
  const { deleted, journals, unreadable } = sortReadings(readings);
  const found = journalsFound(expected, journals);
  const perhaps = perhapsOurs(expected, unreadable);

  if (perhaps.length > 0) {
    return { state: "unclear", found, unreadable: perhaps };
  }

  if (found.length === 0) {
    return deleted.length === 0
      ? { state: "not_found" }
      : {
          state: "unclear",
          found,
          unreadable: deleted.map((id) => ({
            id,
            reference: null,
            revision: null,
            at: ["status"],
          })),
        };
  }

  const copies = copiesIn(found);
  const [booked] = copies;
  const state = stateOf(found, copies);

  if (state !== "found") {
    return { state, found };
  }

  return booked === undefined
    ? { state: "differs", found }
    : {
        state,
        id: booked.id,
        archived: booked.archived,
        beside: found.filter((one) => one !== booked),
      };
};
