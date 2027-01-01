import { decimalText } from "./journal-amounts";
import { compareText, isSameCurrency } from "./journal-order";
import { NO_TAX } from "./journal-reading";

import type {
  CompiledJournal,
  JournalLine,
  ObservedJournal,
  ObservedLine,
} from "./journal-entry";

export type JournalFact =
  | "date"
  | "currency"
  | "status"
  | "reference"
  | "tax"
  | "cash_basis"
  | "line_amounts";

const BOOKED: ReadonlySet<string> = new Set(["posted", "archived"]);

export const isBooked = ({ status }: ObservedJournal) => BOOKED.has(status);

export type LinePart = "side" | "account" | "dimensions" | "amount";

export type JournalDifference =
  | {
      readonly what: "fact";
      readonly fact: JournalFact;
      readonly expected: string;
      readonly found: string;
    }
  | {
      readonly what: "line_changed";
      readonly changed: readonly LinePart[];
      readonly expected: JournalLine;
      readonly found: ObservedLine;
    }
  | { readonly what: "line_missing"; readonly expected: JournalLine }
  | {
      readonly what: "line_added";
      readonly by: "provider" | "unknown";
      readonly found: ObservedLine;
    };

const sameDimensions = (expected: ObservedLine, found: ObservedLine) =>
  expected.dimensions.length === found.dimensions.length &&
  expected.dimensions.every((key) => found.dimensions.includes(key));

const changedParts = (
  expected: ObservedLine,
  found: ObservedLine,
): LinePart[] => [
  ...(expected.side === found.side ? [] : ["side" as const]),
  ...(expected.accountId === found.accountId ? [] : ["account" as const]),
  ...(sameDimensions(expected, found) ? [] : ["dimensions" as const]),
  ...(expected.cents === found.cents ? [] : ["amount" as const]),
];

const CLOSEST_FIRST: readonly ((changed: readonly LinePart[]) => boolean)[] = [
  (changed) => changed.length === 0,
  (changed) => changed.length === 1 && changed.includes("amount"),
  (changed) => changed.length === 1,
  (changed) => changed.length === 2,
];

interface Pair<Line> {
  readonly place: number;
  readonly expected: Line;
  readonly found: ObservedLine;
  readonly changed: readonly LinePart[];
}

const pairLines = <Line extends ObservedLine>(
  expected: readonly Line[],
  found: readonly ObservedLine[],
) => {
  const openExpected = new Set(expected);
  const openFound = new Set(found);
  const changed: Pair<Line>[] = [];

  for (const isClose of CLOSEST_FIRST) {
    for (const line of openExpected) {
      const match = [...openFound].find((candidate) =>
        isClose(changedParts(line, candidate)),
      );

      if (match !== undefined) {
        openExpected.delete(line);
        openFound.delete(match);

        const parts = changedParts(line, match);

        if (parts.length > 0) {
          changed.push({
            place: expected.indexOf(line),
            expected: line,
            found: match,
            changed: parts,
          });
        }
      }
    }
  }

  return {
    changed: changed.sort((left, right) => left.place - right.place),
    missing: [...openExpected],
    added: [...openFound],
  };
};

const comparedFacts = (
  expected: CompiledJournal,
  found: ObservedJournal,
): JournalDifference[] => {
  const unstated = expected.currencyStated ? "" : expected.currency;

  const facts: [JournalFact, string, string][] = [
    ["date", expected.date, found.date],
    ["currency", expected.currency, found.currency?.toUpperCase() ?? unstated],
    ["status", "posted", isBooked(found) ? "posted" : found.status],
    ["reference", expected.lookup, found.reference ?? ""],
    ["tax", decimalText(0), decimalText(found.taxCents)],
    ["cash_basis", "shown", found.cashBasis],
    ["line_amounts", NO_TAX, found.lineAmounts],
  ];

  return facts.flatMap(([fact, before, now]): JournalDifference[] =>
    before === now
      ? []
      : [{ what: "fact", fact, expected: before, found: now }],
  );
};

const addedBy =
  ({ linesAddedByProvider }: CompiledJournal) =>
  ({ accountId }: ObservedLine) =>
    accountId !== null && accountId === linesAddedByProvider;

const hasLines = (
  lines: readonly ObservedLine[],
  found: readonly ObservedLine[],
) => {
  const { added, changed, missing } = pairLines(lines, found);

  return added.length + changed.length + missing.length === 0;
};

const withSidesSwapped = (lines: readonly ObservedLine[]): ObservedLine[] =>
  lines.map((line) => ({
    ...line,
    side: line.side === "debit" ? "credit" : "debit",
  }));

export interface AccountSum {
  readonly accountId: string | null;
  readonly cents: number;
}

export const accountSums = (lines: readonly ObservedLine[]): AccountSum[] => {
  const sums = new Map<string | null, number>();

  for (const { accountId, cents, side } of lines) {
    const before = sums.get(accountId) ?? 0;

    sums.set(accountId, before + (side === "debit" ? cents : -cents));
  }

  return [...sums]
    .map(([accountId, cents]) => ({ accountId, cents }))
    .sort((left, right) =>
      compareText(left.accountId ?? "", right.accountId ?? ""),
    );
};

const ownLines = (expected: CompiledJournal, { lines }: ObservedJournal) => {
  const isFromProvider = addedBy(expected);

  return lines.filter((line) => !isFromProvider(line));
};

export const hasSameLines = (
  expected: CompiledJournal,
  own: ObservedJournal | null,
  found: ObservedJournal,
): boolean => {
  const lines = ownLines(expected, found);

  return (
    hasLines(expected.lines, lines) ||
    (own !== null && hasLines(ownLines(expected, own), lines))
  );
};

export const isExactReversal = (
  expected: CompiledJournal,
  own: ObservedJournal | null,
  found: ObservedJournal,
): boolean =>
  isSameCurrency(
    own?.currency ?? expected.currency,
    found.currency ?? expected.currency,
  ) &&
  hasLines(
    withSidesSwapped(own === null ? expected.lines : ownLines(expected, own)),
    ownLines(expected, found),
  );

export const isSameEntry = (
  expected: CompiledJournal,
  found: ObservedJournal,
): boolean =>
  found.date === expected.date &&
  (found.currency === null ||
    isSameCurrency(found.currency, expected.currency)) &&
  hasSameLines(expected, null, found);

export const compareJournal = (
  expected: CompiledJournal,
  found: ObservedJournal,
): JournalDifference[] => {
  const isFromProvider = addedBy(expected);

  const { added, changed, missing } = pairLines(
    expected.lines,
    ownLines(expected, found),
  );

  return [
    ...comparedFacts(expected, found),
    ...changed.map((pair) => ({
      what: "line_changed" as const,
      changed: pair.changed,
      expected: pair.expected,
      found: pair.found,
    })),
    ...missing.map((line) => ({
      what: "line_missing" as const,
      expected: line,
    })),
    ...added.map((line) => ({
      what: "line_added" as const,
      by: "unknown" as const,
      found: line,
    })),
    ...found.lines.flatMap((line): JournalDifference[] =>
      isFromProvider(line)
        ? [{ what: "line_added", by: "provider", found: line }]
        : [],
    ),
  ];
};
