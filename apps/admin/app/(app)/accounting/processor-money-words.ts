import { MOVEMENT_WAITS } from "@asym/api/admin/accounting/payout-releases-answer";
import type { MovementWait } from "@asym/api/admin/accounting/payout-releases-answer";
import type { PayoutDetail } from "@asym/api/admin/accounting/payouts-answer";
import type {
  MoneyCause,
  MoneySide,
} from "@asym/api/admin/accounting/processor-money-answer";
import type { PayoutInBooks } from "@asym/api/admin/accounting/processor-payouts";

import { inDollars } from "./amounts";
import { movementInWords, payoutName } from "./payout-release-words";

import type { LeftOutWords } from "./release-words";

export const MONEY_PLACES = ["there", "onItsWay"] as const;

export type MoneyPlace = (typeof MONEY_PLACES)[number];

interface CauseWords {
  title: (count: number) => string;
  who: string;
}

const NEVER_FILLED_IN = "Asym never fills in a difference. Contact support.";

const UNDER_PAYOUTS =
  "Your team releases payouts under “Payouts to your bank”.";

const some = (one: string, many: string) => (count: number) =>
  count === 1 ? `1 ${one}` : `${count.toLocaleString("en-US")} ${many}`;

const CAUSES: Record<
  Exclude<MoneyCause, MovementWait> | "payout_not_released",
  CauseWords
> = {
  payout_not_released: {
    title: some(
      "payout step isn’t released yet",
      "payout steps aren’t released yet",
    ),
    who: UNDER_PAYOUTS,
  },
  arrival_not_released: {
    title: some(
      "payout arrived at your bank, and that isn’t released yet",
      "payouts arrived at your bank, and that isn’t released yet",
    ),
    who: UNDER_PAYOUTS,
  },
  return_not_released: {
    title: some(
      "payout came back, and that isn’t released yet",
      "payouts came back, and that isn’t released yet",
    ),
    who: UNDER_PAYOUTS,
  },
  left_behind: {
    title: some(
      "transaction has another amount in your books than in its payout",
      "transactions have another amount in your books than in their payouts",
    ),
    who: NEVER_FILLED_IN,
  },
  not_at_the_processor: {
    title: some(
      "entry has money your payment processor never counted",
      "entries have money your payment processor never counted",
    ),
    who: NEVER_FILLED_IN,
  },
  opening_differs: {
    title: () =>
      "Your opening balances aren’t what your payment processor held then",
    who: NEVER_FILLED_IN,
  },
};

const ON_ITS_WAY = new Map<MoneyCause, CauseWords>([
  [
    "amount_differs",
    {
      title: some(
        "payout has another amount in your books",
        "payouts have another amount in your books",
      ),
      who: NEVER_FILLED_IN,
    },
  ],
  [
    "opening_differs",
    {
      title: () =>
        "Your opening balances aren’t what was on its way to your bank then",
      who: NEVER_FILLED_IN,
    },
  ],
]);

const isMovement = (cause: MoneyCause): cause is MovementWait =>
  MOVEMENT_WAITS.some((one) => one === cause);

export function causeInWords(
  place: MoneyPlace,
  { cause, count, amount }: MoneySide["explained"][number],
): LeftOutWords {
  const says = ({ title, who }: CauseWords) => ({
    title: `${title(count)}, ${inDollars(amount)}`,
    who,
  });

  const own = place === "onItsWay" ? ON_ITS_WAY.get(cause) : undefined;

  if (own) {
    return says(own);
  }

  return isMovement(cause) && cause !== "payout_not_released"
    ? movementInWords({ reason: cause, count, amount })
    : says(CAUSES[cause]);
}

const OPENINGS: Record<NonNullable<PayoutInBooks["opening"]>, string> = {
  bank: "It had arrived at your bank before your books opened, so it’s in your opening balances.",
  processor_clearing:
    "It had left and come back before your books opened, so its money is in your opening balances.",
  payout_in_transit:
    "It was on its way to your bank when your books opened, so it’s in your opening balances.",
};

export function booksInWords(
  { payout, inBooks }: Pick<PayoutDetail, "payout" | "inBooks">,
  dayName: (day: string) => string,
): string[] {
  if (!inBooks) {
    return ["Asym doesn’t enter payouts or their fees in your books yet."];
  }

  if (payout.amountMinor === 0) {
    return ["No money moved, so there’s nothing to enter."];
  }

  if (payout.currency !== "usd") {
    return [
      `Asym can’t enter payouts in ${payout.currency.toUpperCase()} in your books yet.`,
    ];
  }

  const { opening, steps } = inBooks;

  if (!payout.livemode && steps.length === 0) {
    return ["Test payments don’t go into your books."];
  }

  const told = [
    ...(opening ? [OPENINGS[opening]] : []),
    ...steps.map(
      ({ event, entryDate, byHand }) =>
        `${payoutName({ event, amount: payout.amountMinor })}: ${dayName(entryDate)}${
          byHand ? ", with the funds a person gave" : ""
        }.`,
    ),
  ];

  return told.length > 0
    ? told
    : [
        "Not in your books yet. Release it on the Accounting page, under “Payouts to your bank”.",
      ];
}
