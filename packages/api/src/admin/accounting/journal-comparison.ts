import { decimalText } from "./journal-amounts";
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

const sameDimensions = (expected: JournalLine, found: ObservedLine) =>
  expected.dimensions.length === found.dimensions.length &&
  expected.dimensions.every((key) => found.dimensions.includes(key));

const changedParts = (
  expected: JournalLine,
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

interface Pair {
  readonly place: number;
  readonly expected: JournalLine;
  readonly found: ObservedLine;
  readonly changed: readonly LinePart[];
}

const pairLines = (
  expected: readonly JournalLine[],
  found: readonly ObservedLine[],
) => {
  const openExpected = new Set(expected);
  const openFound = new Set(found);
  const changed: Pair[] = [];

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
  lines: readonly JournalLine[],
  found: readonly ObservedLine[],
) => {
  const { added, changed, missing } = pairLines(lines, found);

  return added.length + changed.length + missing.length === 0;
};

export const isMirrorOf = (
  expected: CompiledJournal,
  found: ObservedJournal,
): boolean => {
  const isFromProvider = addedBy(expected);
  const lines = found.lines.filter((line) => !isFromProvider(line));

  return (
    !hasLines(expected.lines, lines) &&
    hasLines(
      expected.lines.map((line) => ({
        ...line,
        side: line.side === "debit" ? "credit" : "debit",
      })),
      lines,
    )
  );
};

export const compareJournal = (
  expected: CompiledJournal,
  found: ObservedJournal,
): JournalDifference[] => {
  const isFromProvider = addedBy(expected);

  const { added, changed, missing } = pairLines(
    expected.lines,
    found.lines.filter((line) => !isFromProvider(line)),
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
