import { claimOf } from "./journal-claims";
import {
  accountSums,
  compareJournal,
  hasSameLines,
  isBooked,
  isExactReversal,
} from "./journal-comparison";
import { compareText } from "./journal-order";

import type { JournalClaim } from "./journal-claims";
import type { AccountSum, JournalDifference } from "./journal-comparison";
import type { CompiledJournal, ObservedJournal } from "./journal-entry";
import type { EntryReadings } from "./journal-versions";

export interface ListedJournal {
  readonly id: string | null;
  readonly number: string | null;
  readonly date: string | null;
  readonly status: string;
  readonly accounts: readonly AccountSum[];
}

export interface ConcernedJournal extends ListedJournal {
  readonly because: JournalClaim;
}

export interface OwnJournal {
  readonly id: string | null;
  readonly archived: boolean;
  readonly differences: readonly JournalDifference[];
  readonly alsoNamed: readonly ListedJournal[];
}

export type JournalJudgement =
  | { readonly state: "absent" }
  | ({
      readonly state: "equal" | "changed" | "voided" | "deleted" | "reversed";
    } & OwnJournal)
  | { readonly state: "look"; readonly entries: readonly ConcernedJournal[] };

interface ClaimedEntry {
  readonly entry: EntryReadings;
  readonly claim: JournalClaim;
}

const OURS: ReadonlySet<JournalClaim> = new Set<JournalClaim>([
  "is_the_sent_entry",
  "carries_our_number",
  "carries_our_link",
]);

const statusOf = ({ copies, isDeleted, journal }: EntryReadings) => {
  if (isDeleted) {
    return "deleted";
  }

  return (
    journal?.status ??
    (copies.some(({ state }) => state === "read") ? "uncertain" : "unreadable")
  );
};

const isGone = (entry: EntryReadings) =>
  ["deleted", "voided"].includes(statusOf(entry));

const liveJournalOf = (entry: EntryReadings) =>
  entry.journal !== null && !isGone(entry) && isBooked(entry.journal)
    ? entry.journal
    : null;

const listed = (entry: EntryReadings): ListedJournal => {
  const { copies, id, journal } = entry;

  const numbers = copies.flatMap(
    (copy) => (copy.state === "read" ? copy.journal : copy).reference ?? [],
  );

  return {
    id,
    number: journal === null ? (numbers[0] ?? null) : journal.reference,
    date: journal?.date ?? null,
    status: statusOf(entry),
    accounts: journal === null ? [] : accountSums(journal.lines),
  };
};

const byId = (left: { id: string | null }, right: { id: string | null }) =>
  compareText(left.id ?? "", right.id ?? "");

const lookAt = (claimed: readonly ClaimedEntry[]): JournalJudgement => ({
  state: "look",
  entries: claimed
    .map(({ claim, entry }) => ({ ...listed(entry), because: claim }))
    .sort(byId),
});

const mayBeCopy = (
  expected: CompiledJournal,
  own: ObservedJournal | null,
  entry: EntryReadings,
) => {
  if (isGone(entry)) {
    return false;
  }

  return (
    entry.journal === null ||
    (isBooked(entry.journal) && hasSameLines(expected, own, entry.journal))
  );
};

const stateOfOwn = (
  entry: EntryReadings,
  differences: readonly JournalDifference[],
) => {
  const status = statusOf(entry);

  if (status === "deleted" || status === "voided") {
    return status;
  }

  return differences.length > 0 ? "changed" : "equal";
};

export const judgeEntries = (
  expected: CompiledJournal,
  entries: readonly EntryReadings[],
  sentId: string | null,
): JournalJudgement => {
  const claimed = entries.flatMap((entry): ClaimedEntry[] => {
    const claim =
      sentId !== null && entry.id === sentId
        ? "is_the_sent_entry"
        : claimOf(expected, entry);

    return claim === null ? [] : [{ entry, claim }];
  });

  const [own, ...more] = claimed.filter(({ claim }) => OURS.has(claim));
  const named = claimed.filter(({ claim }) => claim === "names_our_number");

  const perhaps = claimed.filter(
    (one) => !OURS.has(one.claim) && !named.includes(one),
  );

  if (claimed.length === 0) {
    return { state: "absent" };
  }

  if (own === undefined || more.length > 0) {
    return lookAt(claimed);
  }

  const { entry } = own;
  const { id, isDeleted, journal } = entry;

  if (
    (journal === null && !isDeleted) ||
    perhaps.some((one) => !isGone(one.entry)) ||
    named.some((one) => mayBeCopy(expected, journal, one.entry))
  ) {
    return lookAt(claimed);
  }

  const differences =
    journal === null || isGone(entry) ? [] : compareJournal(expected, journal);

  const facts: OwnJournal = {
    id,
    archived: statusOf(entry) === "archived",
    differences,
    alsoNamed: named.map((one) => listed(one.entry)).sort(byId),
  };

  const now = liveJournalOf(entry);
  const others = named.flatMap((one) => liveJournalOf(one.entry) ?? []);

  if (now === null && others.length > 0) {
    return lookAt(claimed);
  }

  if (
    now !== null &&
    others.some((other) => isExactReversal(expected, now, other))
  ) {
    return named.length === 1
      ? { state: "reversed", ...facts }
      : lookAt(claimed);
  }

  return { state: stateOfOwn(entry, differences), ...facts };
};
