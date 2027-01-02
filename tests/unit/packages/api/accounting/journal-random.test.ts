import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { compileQuickBooksJournals } from "../../../../../packages/api/src/admin/accounting/quickbooks-journal";
import { compileXeroJournals } from "../../../../../packages/api/src/admin/accounting/xero-journal";

import {
  GENERAL,
  WATER,
  compiled,
  credit,
  debit,
  effect,
  quickBooks,
  release,
  xero,
} from "./journal-fixture";

import type { JournalEffect } from "../../../../../packages/api/src/admin/accounting/journal-input";

interface WrittenLine {
  entry: string;
  date: string;
  account: string;
  fund: string;
  cents: bigint;
}

const exact = (text: string): bigint => {
  const [whole = "", part = ""] = text.replace("-", "").split(".");

  if (part.length !== 2) {
    throw new Error(`${text} has no two decimals`);
  }

  return (
    (BigInt(whole) * 100n + BigInt(part)) * (text.startsWith("-") ? -1n : 1n)
  );
};

const quickBooksLines = (body: string): WrittenLine[] => {
  const date = /"TxnDate":"(?<date>[^"]+)"/u.exec(body)?.groups?.date ?? "";

  const entry =
    /"DocNumber":"(?<entry>[^"]+)"/u.exec(body)?.groups?.entry ?? "";

  return body
    .split('{"Description"')
    .slice(1)
    .map((text) => ({
      entry,
      date,
      account:
        /"AccountRef":\{"value":"(?<id>\d+)"/u.exec(text)?.groups?.id ?? "",
      fund: /"ClassRef":\{"value":"(?<id>\d+)"/u.exec(text)?.groups?.id ?? "",
      cents:
        exact(/"Amount":(?<amount>[-\d.]+)/u.exec(text)?.groups?.amount ?? "") *
        (text.includes('"PostingType":"Debit"') ? 1n : -1n),
    }));
};

const xeroLines = (body: string): WrittenLine[] => {
  const date = /"Date":"(?<date>[^"]+)"/u.exec(body)?.groups?.date ?? "";
  const entry = /"Narration":"(?<entry>[^ ]+)/u.exec(body)?.groups?.entry ?? "";

  return body
    .split('{"LineAmount":')
    .slice(1)
    .map((text) => ({
      entry,
      date,
      account: /"AccountCode":"(?<code>\d+)"/u.exec(text)?.groups?.code ?? "",
      fund: /"Option":"(?<name>[^"]+)"/u.exec(text)?.groups?.name ?? "",
      cents: exact(/^(?<amount>[-\d.]+)/u.exec(text)?.groups?.amount ?? ""),
    }));
};

const sums = (
  lines: readonly WrittenLine[],
  keyOf: (line: WrittenLine) => string,
) => {
  const all = new Map<string, bigint>();

  for (const line of lines) {
    all.set(keyOf(line), (all.get(keyOf(line)) ?? 0n) + line.cents);
  }

  return [...all]
    .flatMap(([key, cents]) => (cents === 0n ? [] : [`${key}=${cents}`]))
    .toSorted();
};

const ACCOUNTS = new Map<string, readonly [string, string]>([
  ["processor_clearing", ["90", "900"]],
  ["contribution_income", ["40", "400"]],
  ["refund", ["41", "410"]],
  ["processor_fee", ["60", "600"]],
  ["dispute", ["42", "420"]],
]);

const CLASSES = new Map<string, readonly [string, string]>([
  [WATER, ["501", "Clean Water"]],
  [GENERAL, ["502", "General"]],
]);

const INSIDE = new Set([
  "processor_clearing",
  "processor_dispute_receivable",
  "payout_in_transit",
]);

const held = (effects: readonly JournalEffect[]) =>
  effects
    .flatMap(({ lines }) => lines)
    .filter(({ accountRole }) => INSIDE.has(accountRole))
    .reduce(
      (sum, { side, amount }) =>
        sum + BigInt(side === "debit" ? amount : -amount),
      0n,
    );

const byKind = (effects: readonly JournalEffect[]) =>
  [
    effects.filter(({ event }) => event === "gift_posted"),
    effects.filter(({ event }) => event.startsWith("processor_cost")),
    effects.filter(
      ({ event }) =>
        event !== "gift_posted" && !event.startsWith("processor_cost"),
    ),
  ].flatMap((some, index) =>
    some.length === 0 ? [] : [release(some, index + 1)],
  );

const given = (effects: readonly JournalEffect[], provider: 0 | 1) => {
  const all = new Map<string, bigint>();

  for (const { accountingDate, lines } of effects) {
    for (const { side, accountRole, fundId, amount } of lines) {
      if (!INSIDE.has(accountRole)) {
        const key = [
          accountingDate.slice(0, 7),
          ACCOUNTS.get(accountRole)?.[provider],
          CLASSES.get(fundId ?? "")?.[provider],
        ].join("|");

        all.set(
          key,
          (all.get(key) ?? 0n) + BigInt(side === "debit" ? amount : -amount),
        );
      }
    }
  }

  return [...all]
    .flatMap(([key, cents]) => (cents === 0n ? [] : [`${key}=${cents}`]))
    .toSorted();
};

const amount = fc.integer({ min: 1, max: 9_999_999_999 });

const day = fc.constantFrom("01", "17", "28", "29");

const month = fc.constantFrom("2027-11", "2027-12", "2028-01", "2028-02");

const fund = fc.constantFrom(WATER, GENERAL);

const drawnFacts = fc.array(
  fc.oneof(
    fc.record({
      kind: fc.constant("gift" as const),
      date: day,
      water: amount,
      general: amount,
      whole: fc.boolean(),
    }),
    fc.record({
      kind: fc.constant("refund" as const),
      date: day,
      fund,
      amount,
    }),
    fc.record({ kind: fc.constant("fee" as const), date: day, fund, amount }),
    fc.record({
      kind: fc.constant("opened" as const),
      date: day,
      fund,
      amount,
    }),
    fc.record({ kind: fc.constant("lost" as const), date: day, fund, amount }),
    fc.record({
      kind: fc.constantFrom(
        "refund_returned" as const,
        "processor_cost_returned" as const,
        "dispute_won_after_loss" as const,
      ),
      date: day,
      fund,
      amount,
    }),
  ),
  { minLength: 1, maxLength: 25 },
);

const facts = fc
  .tuple(month, drawnFacts)
  .map(([start, drawn]) =>
    drawn.map((fact) => ({ ...fact, date: `${start}-${fact.date}` })),
  );

type Fact = typeof facts extends fc.Arbitrary<(infer One)[]> ? One : never;

const effectOf = (fact: Fact, index: number): JournalEffect => {
  const id = `fact-${index}`;

  switch (fact.kind) {
    case "gift": {
      return effect("gift_posted", id, fact.date, [
        ...(fact.whole
          ? [debit("processor_clearing", null, fact.water + fact.general)]
          : [
              debit("processor_clearing", WATER, fact.water),
              debit("processor_clearing", GENERAL, fact.general),
            ]),
        credit("contribution_income", WATER, fact.water),
        credit("contribution_income", GENERAL, fact.general),
      ]);
    }

    case "refund": {
      return effect("refund", id, fact.date, [
        debit("refund", fact.fund, fact.amount),
        credit("processor_clearing", fact.fund, fact.amount),
      ]);
    }

    case "fee": {
      return effect("processor_cost", id, fact.date, [
        debit("processor_fee", fact.fund, fact.amount),
        credit("processor_clearing", fact.fund, fact.amount),
      ]);
    }

    case "opened": {
      return effect("dispute_opened", id, fact.date, [
        debit("processor_dispute_receivable", fact.fund, fact.amount),
        credit("processor_clearing", fact.fund, fact.amount),
      ]);
    }

    case "lost": {
      return effect("dispute_lost", id, fact.date, [
        debit("dispute", fact.fund, fact.amount),
        credit("processor_dispute_receivable", fact.fund, fact.amount),
      ]);
    }

    case "refund_returned":
    case "processor_cost_returned":
    case "dispute_won_after_loss": {
      const role = {
        refund_returned: "refund" as const,
        processor_cost_returned: "processor_fee" as const,
        dispute_won_after_loss: "dispute" as const,
      }[fact.kind];

      return effect(fact.kind, id, fact.date, [
        debit("processor_clearing", fact.fund, fact.amount),
        credit(role, fact.fund, fact.amount),
      ]);
    }

    default: {
      return fact satisfies never;
    }
  }
};

const OPTIONS = { seed: 1068, numRuns: 300 };

describe("any month", () => {
  it("balances in every entry and keeps the sums of every Fund", () => {
    fc.assert(
      fc.property(facts, (drawn) => {
        const effects = drawn.map((fact, index) => effectOf(fact, index));

        const written = [
          byKind(effects).flatMap((one) =>
            compiled(
              compileQuickBooksJournals(one, quickBooks()),
            ).journals.flatMap(({ body }) => quickBooksLines(body)),
          ),
          byKind(effects).flatMap((one) =>
            compiled(compileXeroJournals(one, xero())).journals.flatMap(
              ({ body }) => xeroLines(body),
            ),
          ),
        ] as const;

        for (const provider of [0, 1] as const) {
          const lines = written[provider];
          const clearing = ACCOUNTS.get("processor_clearing")?.[provider];

          expect(sums(lines, ({ entry }) => entry)).toEqual([]);
          expect(
            sums(
              lines.filter(({ account }) => account !== clearing),
              ({ date, account, fund: shown }) =>
                [date.slice(0, 7), account, shown].join("|"),
            ),
          ).toEqual(given(effects, provider));
          expect(
            lines
              .filter(({ account }) => account === clearing)
              .reduce((sum, { cents }) => sum + cents, 0n),
          ).toBe(held(effects));
        }

        expect(
          sums(written[1], ({ entry, fund: shown }) => `${entry}|${shown}`),
        ).toEqual([]);
      }),
      OPTIONS,
    );
  });

  it("gives the same bytes in any order", () => {
    fc.assert(
      fc.property(
        facts.chain((drawn) => {
          const effects = drawn.map((fact, index) => effectOf(fact, index));

          return fc.tuple(
            fc.constant(byKind(effects)),
            fc.shuffledSubarray(effects, {
              minLength: effects.length,
              maxLength: effects.length,
            }),
          );
        }),
        ([effects, shuffled]) => {
          const written = (releases: typeof effects) =>
            JSON.stringify(
              releases.map((one) => [
                compileQuickBooksJournals(one, quickBooks()),
                compileXeroJournals(one, xero()),
              ]),
            );

          expect(written(byKind(shuffled))).toBe(written(effects));
        },
      ),
      OPTIONS,
    );
  });
});
