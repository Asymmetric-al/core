import {
  KIND_WORDS,
  inOrder,
  monthOf,
  placeOf,
  wordsOf,
} from "./journal-draft";
import { compareText, compareTexts } from "./journal-order";
import { monthWords } from "./journal-reference";
import { CLEARING, netOf } from "./journal-shares";
import { COST_EVENTS } from "./processor-costs";

import type { FundPresentation, OpenBooks } from "./journal-books";
import type { DraftLine, ProviderRules, WrittenJournal } from "./journal-draft";
import type { JournalKind } from "./journal-entry";
import type { ActivityEffect, JournalRole } from "./journal-input";
import type { FundLine } from "./journal-shares";

const RESTRICTION_WORDS = {
  with_donor_restrictions: ", with donor restrictions",
  without_donor_restrictions: ", without donor restrictions",
  not_applicable: "",
} as const;

const RESTRICTED_ROLES: ReadonlySet<JournalRole> = new Set<JournalRole>([
  "contribution_income",
  "refund",
  "dispute",
]);

const COSTS: ReadonlySet<string> = new Set(COST_EVENTS);

const kindOf = ({ event }: ActivityEffect): JournalKind => {
  if (event === "gift_posted") {
    return "gifts";
  }

  return COSTS.has(event) ? "fees" : "refunds";
};

const pushTo = <Value>(
  groups: Map<string, Value[]>,
  key: string,
  value: Value,
) => {
  const group = groups.get(key);

  if (group === undefined) {
    groups.set(key, [value]);
  } else {
    group.push(value);
  }
};

export interface SharedEffect {
  readonly effect: ActivityEffect;
  readonly lines: readonly FundLine[];
}

interface FundGroup {
  readonly fundId: string;
  readonly label: string;
  readonly lines: readonly DraftLine[];
}

const restrictionOf = ({ accountRole, donorRestriction }: FundLine) =>
  RESTRICTED_ROLES.has(accountRole)
    ? (donorRestriction ?? "not_applicable")
    : "not_applicable";

const groupOfFund = (
  fundId: string,
  lines: readonly FundLine[],
  { accountOf }: OpenBooks,
  fund: FundPresentation,
): FundGroup => {
  const groups = new Map<string, FundLine[]>();

  for (const line of lines) {
    pushTo(
      groups,
      [
        line.side === "debit" ? "0" : "1",
        placeOf(line.accountRole),
        restrictionOf(line),
      ].join("|"),
      line,
    );
  }

  return {
    fundId,
    label: fund.label,
    lines: [...groups]
      .sort(([left], [right]) => compareText(left, right))
      .flatMap(([, grouped]): DraftLine[] => {
        const [first] = grouped;

        if (first === undefined) {
          return [];
        }

        const role = first.accountRole;
        const account = accountOf(role, role === CLEARING ? null : fundId);

        return account === null
          ? []
          : [
              {
                side: first.side,
                role,
                fundId,
                account,
                dimensions: fund.dimensions,
                cents: Math.abs(netOf(grouped)),
                description: `${wordsOf(role)}: ${fund.label}${RESTRICTION_WORDS[restrictionOf(first)]}`,
              },
            ];
      }),
  };
};

const inOneLine = (lines: readonly DraftLine[]): DraftLine[] => {
  const [first] = lines;

  return first === undefined
    ? []
    : [
        {
          ...first,
          fundId: null,
          dimensions: [],
          cents: lines.reduce((sum, { cents }) => sum + cents, 0),
          description: wordsOf(CLEARING),
        },
      ];
};

const linesOfPart = (
  funds: readonly FundGroup[],
  stripeBalanceByFund: boolean,
): DraftLine[] => {
  const lines = funds.flatMap((fund) => fund.lines);

  if (stripeBalanceByFund) {
    return inOrder(lines);
  }

  const balance = lines.filter(({ role }) => role === CLEARING);

  return inOrder([
    ...inOneLine(balance.filter(({ side }) => side === "debit")),
    ...inOneLine(balance.filter(({ side }) => side === "credit")),
    ...lines.filter(({ role }) => role !== CLEARING),
  ]);
};

const STRIPE_BALANCE_LINES = 2;

const partsOf = (
  funds: readonly FundGroup[],
  { linesPerJournal, stripeBalanceByFund }: ProviderRules,
): FundGroup[][] => {
  const room =
    linesPerJournal - (stripeBalanceByFund ? 0 : STRIPE_BALANCE_LINES);

  const parts: FundGroup[][] = [];
  let used = room;

  for (const fund of funds) {
    const needed = stripeBalanceByFund
      ? fund.lines.length
      : fund.lines.filter(({ role }) => role !== CLEARING).length;

    const part = parts.at(-1);

    if (part === undefined || used + needed > room) {
      parts.push([fund]);
      used = needed;
    } else {
      part.push(fund);
      used += needed;
    }
  }

  return parts;
};

export const activityJournals = (
  shared: readonly SharedEffect[],
  books: OpenBooks,
  rules: ProviderRules,
): WrittenJournal[] => {
  const groups = new Map<string, SharedEffect[]>();

  for (const one of shared) {
    pushTo(groups, kindOf(one.effect), one);
  }

  const presented = new Map<string, FundPresentation | null>();

  const fundOf = (fundId: string) => {
    const known = presented.get(fundId);

    if (known !== undefined) {
      return known;
    }

    const fund = books.fundOf(fundId);

    presented.set(fundId, fund);

    return fund;
  };

  return [...groups.values()].flatMap((group): WrittenJournal[] => {
    const byFund = new Map<string, FundLine[]>();

    const dates = group
      .map(({ effect }) => effect.accountingDate)
      .sort(compareText);

    const date = dates.at(-1);
    const [first] = group;

    if (date === undefined || first === undefined) {
      return [];
    }

    for (const { lines } of group) {
      for (const line of lines) {
        pushTo(byFund, line.fundId, line);
      }
    }

    const funds = [...byFund]
      .map(([fundId, lines]) =>
        groupOfFund(
          fundId,
          lines,
          books,
          fundOf(fundId) ?? { label: fundId, dimensions: [] },
        ),
      )
      .sort((left, right) =>
        compareTexts([left.label, left.fundId], [right.label, right.fundId]),
      );

    const parts = partsOf(funds, rules);
    const kind = kindOf(first.effect);
    const month = monthOf(date);

    return parts.map((part, index) => {
      const inPart = new Set(part.map(({ fundId }) => fundId));

      const place =
        parts.length > 1 ? `, part ${index + 1} of ${parts.length}` : "";

      return {
        kind,
        month,
        number: index + 1,
        part: index + 1,
        parts: parts.length,
        title: `${KIND_WORDS[kind]}, ${monthWords(month)}${place}`,
        date,
        lines: linesOfPart(part, rules.stripeBalanceByFund),
        sources: group
          .filter(({ lines }) => lines.some(({ fundId }) => inPart.has(fundId)))
          .map(({ effect }) => effect.factId)
          .sort(compareText),
      };
    });
  });
};
