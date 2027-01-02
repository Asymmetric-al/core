import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { describeJournalChange } from "../../../../../packages/api/src/admin/accounting/journal-changes";
import { findSentJournal } from "../../../../../packages/api/src/admin/accounting/journal-search";

import {
  inQuickBooks,
  inXero,
  qboReading,
  sentToQuickBooks,
  sentToXero,
  xeroReading,
} from "./journal-answers";

import type {
  JournalProvider,
  JournalReading,
} from "../../../../../packages/api/src/admin/accounting/journal-entry";

const NUMBER = "QNV6-12-2712G1";

const { link: LINK } = sentToXero;

const drawnCopy = fc.record({
  mark: fc.constantFrom("number", "number", "memo", "link", "none"),
  times: fc.constantFrom(1, 1, 1, 2),
  isLive: fc.constantFrom(true, true, true, false),
  isReadable: fc.constantFrom(true, true, true, true, false),
});

const drawnEntry = fc.record({
  origin: fc.constantFrom("ours", "ours", "reversal", "correction", "part"),
  first: fc.option(fc.constantFrom("number", "link")),
  last: drawnCopy,
});

type Drawn = typeof drawnEntry extends fc.Arbitrary<infer One> ? One : never;

type Copy = Drawn["last"];

const numberOf = (
  provider: JournalProvider,
  origin: string,
  mark: string,
): string => {
  const isXero = provider === "xero";

  if (mark === "memo" && origin !== "part") {
    return isXero ? `Again ${NUMBER}` : "1046";
  }

  if (origin === "reversal") {
    return isXero ? `Reversal: ${inXero.Narration}` : `${NUMBER}R`;
  }

  if (origin === "correction") {
    return isXero ? `Correction of ${NUMBER}` : `${NUMBER} ADJ`;
  }

  if (origin === "part") {
    return "QNV6-12-2712G2";
  }

  if (mark !== "number") {
    return "JE-7";
  }

  return isXero ? inXero.Narration : NUMBER;
};

const memoOf = (mark: string, isLinked: boolean) => {
  if (mark === "memo") {
    return `Again ${NUMBER}`;
  }

  return isLinked ? `Gifts. ${LINK}` : null;
};

const factorOf = (origin: string, times: number) => {
  if (origin === "correction") {
    return 0.1;
  }

  return origin === "reversal" ? -times : times;
};

const readingOf = (
  provider: JournalProvider,
  origin: string,
  place: number,
  version: number,
  { isLive, isReadable, mark, times }: Copy,
): JournalReading => {
  const factor = factorOf(origin, times);
  const number = numberOf(provider, origin, mark);
  const isLinked = mark === "link" || origin === "part";

  if (provider === "xero") {
    return xeroReading({
      ManualJournalID: `ffffffff-0000-4000-8000-00000000000${place}`,
      UpdatedDateUTC: `/Date(${1_830_297_600_000 + version}+0000)/`,
      Status: isLive ? "POSTED" : "VOIDED",
      Narration: number,
      Url: isLinked ? LINK : null,
      JournalLines: isReadable
        ? inXero.JournalLines.map((line) => ({
            ...line,
            LineAmount: Number((line.LineAmount * factor).toFixed(2)),
          }))
        : [{}],
    });
  }

  if (!isLive) {
    return { state: "deleted", id: `${place}` };
  }

  return qboReading({
    Id: `${place}`,
    SyncToken: `${version}`,
    DocNumber: number,
    PrivateNote: memoOf(origin === "part" ? "link" : mark, isLinked),
    Line: isReadable
      ? inQuickBooks.Line.map((line) => ({
          ...line,
          Amount: Number((line.Amount * Math.abs(factor)).toFixed(2)),
          JournalEntryLineDetail: {
            ...line.JournalEntryLineDetail,
            PostingType:
              (line.JournalEntryLineDetail.PostingType === "Debit") ===
              factor > 0
                ? "Debit"
                : "Credit",
          },
        }))
      : [{}],
  });
};

const FIRST = { times: 1, isLive: true, isReadable: true } as const;

const readingsOf = (
  provider: JournalProvider,
  { first, last, origin }: Drawn,
  place: number,
) => [
  ...(first === null
    ? []
    : [readingOf(provider, origin, place, 0, { ...FIRST, mark: first })]),
  readingOf(provider, origin, place, 1, last),
];

const isTraceable = ({ first, last, origin }: Drawn) =>
  origin !== "ours" ||
  first === "number" ||
  (first === "link" && last.mark !== "memo") ||
  ["number", "link"].includes(last.mark) ||
  (last.isReadable && last.times === 1);

const inBooks = (entries: readonly Drawn[]) => {
  const ours = entries.filter(({ origin }) => origin === "ours");
  const live = entries.filter(({ last }) => last.isLive);
  const [own, ...more] = live.filter(({ origin }) => origin === "ours");

  return {
    isKnown: ours.length > 0,
    isEmpty: own === undefined,
    once: more.length === 0 ? own?.last : undefined,
    reversals: live.filter(({ origin }) => origin === "reversal"),
    isNamed: live.some(({ origin }) =>
      ["reversal", "correction"].includes(origin),
    ),
  };
};

const isEqual = ({ isReadable, mark, times }: Copy) =>
  isReadable && times === 1 && mark === "number";

const isTrue = (state: string, entries: readonly Drawn[]): boolean => {
  const { isEmpty, isKnown, isNamed, once, reversals } = inBooks(entries);

  switch (state) {
    case "not_found": {
      return !isKnown;
    }

    case "found":
    case "unchanged": {
      return once !== undefined && isEqual(once);
    }

    case "differs":
    case "edited": {
      return once !== undefined && once.isReadable && !isEqual(once);
    }

    case "voided":
    case "deleted": {
      return isKnown && isEmpty && !isNamed;
    }

    case "reversed": {
      return (
        once !== undefined &&
        reversals.length === 1 &&
        reversals[0]?.last.times === once.times
      );
    }

    default: {
      return state === "look" && entries.length > 0;
    }
  }
};

describe("any state of the books", () => {
  it.each(["quickbooks", "xero"] as const)(
    "is never called what it is not (%s)",
    (provider) => {
      const expected = provider === "xero" ? sentToXero : sentToQuickBooks;
      const seen = new Set<string>();

      fc.assert(
        fc.property(
          fc.array(drawnEntry.filter(isTraceable), { maxLength: 3 }),
          fc.boolean(),
          (entries, isTurned) => {
            const readings = entries.map((entry, place) =>
              readingsOf(provider, entry, place + 1),
            );

            const given = readings.flat();

            const { state } = findSentJournal(
              expected,
              isTurned ? given.toReversed() : given,
            );

            seen.add(state);
            expect([state, isTrue(state, entries)]).toEqual([state, true]);

            const place = entries.findIndex(({ origin }) => origin === "ours");
            const own = readings[place]?.at(-1);

            fc.pre(own !== undefined);

            const change = describeJournalChange(expected, {
              id:
                provider === "xero"
                  ? `ffffffff-0000-4000-8000-00000000000${place + 1}`
                  : `${place + 1}`,
              current: own ?? null,
              others: given.filter((reading) => reading !== own),
            });

            expect([change.state, isTrue(change.state, entries)]).toEqual([
              change.state,
              true,
            ]);
          },
        ),
        { seed: 286, numRuns: 1500 },
      );
      expect([...seen].sort()).toEqual([
        "differs",
        "found",
        "look",
        "not_found",
        "reversed",
        "voided",
      ]);
    },
  );
});
