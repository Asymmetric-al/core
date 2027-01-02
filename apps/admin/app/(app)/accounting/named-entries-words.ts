import type {
  AskedNamedEntry,
  GiftPart,
  HistoryGift,
  NamedRefusal,
  Standing,
} from "@asym/api/admin/accounting/named-entries-answer";
import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import type {
  NamedAct,
  NamedFact,
} from "@asym/api/admin/accounting/named-facts";

import { inDollars } from "./amounts";
import { saidOf } from "./entries-words";
import { NAMELESS_FUND } from "./restrictions-words";

export type GiftAct = GiftPart["act"];

export const NAMES_NOTE =
  "Don’t write the names of donors or workers, or anything about their care or safety.";

interface ActWords {
  title: string;
  description: string;
  reasonLabel: string;
  records: string;
}

export const ACT_WORDS: Record<NamedAct, ActWords> = {
  condition_met: {
    title: "A condition was met",
    description:
      "Until its condition is met, your books hold this gift as money you may have to give back. What you enter here becomes income, in the same fund and with the same donor terms.",
    reasonLabel: "How do you know the condition was met?",
    records: "A condition was met",
  },
  agent_money_passed_on: {
    title: "This money was passed on",
    description:
      "Your organization holds this money for someone else. Record here what you sent on from your bank account. It’s never your income or your expense.",
    reasonLabel: "What shows that the money was passed on?",
    records: "Money was passed on",
  },
  gift_in_kind: {
    title: "Record a gift in kind",
    description:
      "For things or services that someone gave instead of money. Asym can’t see yet whether a gift in kind is also in Contributions, so check first that nobody recorded it before.",
    reasonLabel: "Why are you making this entry?",
    records: "A gift in kind",
  },
  gift_from_history: {
    title: "Record gifts from another system",
    description:
      "These gifts came in outside Asym, so no release brings them into your books. Choose the gifts that one deposit paid, or gifts in kind on their own. Asym knows their amounts, funds and donor terms.",
    reasonLabel: "Why are you making this entry?",
    records: "Gifts from another system",
  },
};

export const UNDONE = {
  before: "An entry that names a gift can’t be changed.",
  once: "Then record it again the right way.",
  after:
    "This took an entry about a gift back, and it can’t be reversed itself. To bring it back, record the gift again.",
};

export const partKey = ({
  giftLineId,
  openingLine,
}: Pick<GiftPart, "giftLineId" | "openingLine">) =>
  giftLineId ?? `opening-${openingLine}`;

const openingLineWords = (line: number) =>
  `line ${line} of your opening balances`;

export const partName = (
  { reference, fundName, towardMissionary, giftDate, openingLine }: GiftPart,
  dayName: (on: string) => string,
) =>
  [
    reference,
    fundName ?? NAMELESS_FUND,
    towardMissionary ? "toward a missionary’s support" : null,
    giftDate ? `gift of ${dayName(giftDate)}` : null,
    openingLine === null || reference ? null : openingLineWords(openingLine),
  ]
    .filter(Boolean)
    .join(", ");

export const giftName = (
  {
    date,
    amountCents,
    state,
    inKind,
  }: Pick<HistoryGift, "date" | "amountCents" | "state" | "inKind">,
  dayName: (on: string) => string,
) =>
  [
    `${inKind ? "Gift in kind" : "Gift"} of ${dayName(date)}`,
    state === "gift_in_other_currency"
      ? "in another currency"
      : inDollars(amountCents),
  ].join(", ");

export const giftsTogether = (count: number, cents: number) =>
  count === 1
    ? `1 gift, ${inDollars(cents)}.`
    : `${count} gifts, ${inDollars(cents)} together.`;

export interface GiftFund {
  fundId: string;
  fundName: string | null;
  amountCents: number;
}

export const fundWords = ({
  fundName,
  amountCents,
}: Pick<GiftFund, "fundName" | "amountCents">) =>
  `${fundName ?? NAMELESS_FUND} · ${inDollars(amountCents)}`;

export function fundsOfGifts(gifts: readonly HistoryGift[]) {
  const found = new Map<string, GiftFund>();

  for (const { fundId, fundName, amountCents } of gifts.flatMap(
    ({ funds }) => funds,
  )) {
    if (fundId !== null) {
      const before = found.get(fundId)?.amountCents ?? 0;
      found.set(fundId, {
        fundId,
        fundName,
        amountCents: before + amountCents,
      });
    }
  }

  return [...found.values()];
}

export const undecidedOf = (gifts: readonly HistoryGift[]) => [
  ...new Map(
    gifts.flatMap(({ funds }) =>
      funds.flatMap(({ fundId, fundName, termsKey, termsDecided }) =>
        fundId === null || termsDecided
          ? []
          : [
              [
                `${fundId}/${termsKey}`,
                { fundId, fundName, termsKey },
              ] as const,
            ],
      ),
    ),
  ).values(),
];

export function namedGiftWords(
  { date, amountCents, openingLine, reference }: NamedFact["gifts"][number],
  dayName: (on: string) => string,
) {
  const opening = openingLine === null ? null : openingLineWords(openingLine);

  return [
    date === null ? "Gift" : `Gift of ${dayName(date)}`,
    reference ?? (date === null ? opening : null),
    inDollars(amountCents),
  ]
    .filter(Boolean)
    .join(", ");
}

export function whyNotNow({ state, funds }: HistoryGift) {
  switch (state) {
    case "gift_recorded_outside_asym": {
      return funds.some(({ fundId }) => fundId === null)
        ? ENTRY_REFUSED.gift_fund_not_settled
        : null;
    }

    case "history_entry_differs": {
      return "This gift changed after its entry was posted. Reverse that entry, then record the gift again.";
    }

    case "gift_in_other_currency":
    case "gift_before_opening":
    case "gift_void":
    case "gift_already_booked":
    case "gift_has_release": {
      return ENTRY_REFUSED[state];
    }

    default: {
      return state satisfies never;
    }
  }
}

function subjectOf(
  { part, giftId }: Pick<NamedRefusal, "part" | "giftId">,
  asked: AskedNamedEntry,
  names: ReadonlyMap<string, string>,
) {
  if (part !== null && "parts" in asked) {
    const named = asked.parts[part - 1];

    return named && names.get(partKey(named));
  }

  return giftId === null ? undefined : names.get(giftId);
}

export function namedRefusalWords(
  refusal: NamedRefusal,
  asked: AskedNamedEntry,
  names: ReadonlyMap<string, string>,
) {
  const subject =
    subjectOf(refusal, asked, names) ??
    (refusal.fundId === null ? undefined : names.get(refusal.fundId));

  const words = saidOf(refusal);

  return subject ? `${subject}: ${words}` : words;
}

export const STANDING_TITLES: Record<Standing["kind"], string> = {
  conditional_gift_liability: "What still waits for its condition",
  agent_gift_liability: "What you still hold for someone else",
};

export function standingWords(
  { part, fundName, nowCents, afterCents }: Standing,
  asked: AskedNamedEntry,
  names: ReadonlyMap<string, string>,
) {
  const name =
    subjectOf({ part, giftId: null }, asked, names) ??
    fundName ??
    NAMELESS_FUND;

  return `${name}: ${inDollars(nowCents)} now, ${inDollars(afterCents)} after this entry`;
}
