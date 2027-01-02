import {
  PLACED_GIFTS_LIMIT,
  PLACED_GIFTS_REFUSED,
} from "@asym/api/admin/accounting/placed-gifts-answer";
import type {
  DonorLine,
  DonorLinesKind,
  PlacedFund,
  PlacedGift,
  PlacedState,
  PlacingStep,
} from "@asym/api/admin/accounting/placed-gifts-answer";

import {
  HIDDEN_REASON,
  QUESTION_WORDS,
  nameInWords,
  openInWords,
} from "./donor-terms-words";
import type { FormWords } from "./donor-terms-words";
import { inMoney } from "./release-words";
import { placedMark } from "./restrictions-words";

export const WHY_ASKED: Record<PlacedState, string> = {
  changed_in_review:
    "Your team changed where this gift goes, so what the donor accepted no longer describes this money.",
  chosen_by_staff:
    "Your team chose the fund when it took this payment in, so there are no words the donor accepted for it.",
  allocated_by_staff:
    "Your team split this payment of a monthly gift, because it wasn’t the amount the donor signed up for. What the donor accepted was for the other amount.",
  line_not_identified:
    "Asym can’t tell which part of the monthly gift this money is, so it can’t tell what the donor accepted for it.",
  terms_version_not_found:
    "Asym has no record of which version of the monthly gift this payment was for, so it can’t tell what the donor accepted for it.",
  not_recorded: "Asym has no record of what the donor accepted for this gift.",
};

export const idOf = ({
  fundId,
  towardMissionaries,
}: Pick<PlacedFund, "fundId" | "towardMissionaries">) =>
  `${fundId}/${towardMissionaries ? "missionaries" : "fund"}`;

export const versionOf = ({ decisions }: PlacedGift) =>
  decisions[0]?.version ?? 0;

const moneyIn = (amounts: readonly { currency: string; amount: number }[]) => {
  const sums = new Map<string, number>();

  for (const { currency, amount } of amounts) {
    sums.set(currency, (sums.get(currency) ?? 0) + amount);
  }

  return [...sums]
    .map(([currency, amount]) => inMoney(amount, currency))
    .join(" and ");
};

export const fundInWords = ({ toDecide, waiting, decided }: PlacedFund) =>
  [
    toDecide > 0 ? `${openInWords(toDecide)}: ${moneyIn(waiting)}.` : null,
    decided > 0 ? `${decided.toLocaleString("en-US")} decided.` : null,
  ]
    .filter(Boolean)
    .join(" ");

export const openIn = (funds: readonly PlacedFund[]) =>
  funds.reduce((total, { toDecide }) => total + toDecide, 0);

export const giftInWords = (
  { termsKey, giftDate, amount, giftAmount, currency }: PlacedGift,
  dayName: (on: string) => string,
) =>
  `${dayName(giftDate)}, ${inMoney(amount, currency)}${
    amount === giftAmount
      ? ""
      : ` of a gift of ${inMoney(giftAmount, currency)}`
  } (${placedMark(termsKey)})`;

export const GIVEN_TITLE: Record<DonorLinesKind, string> = {
  given: "What the donor gave",
  signed_up: "What the donor signed up for",
};

export function donorLineInWords(
  { amount, isFeeCover, towardMissionary, fundName }: DonorLine,
  currency: string,
) {
  const money = inMoney(amount, currency);

  if (isFeeCover) {
    return `${money} to cover fees`;
  }

  if (towardMissionary) {
    return `${money} toward a missionary`;
  }

  return `${money} to ${fundName ?? "a fund that has no name in Asym"}`;
}

export const NO_WORDS: Record<
  Exclude<DonorLine["wordsState"], "shown">,
  string
> = {
  none_saved: "Asym saved no words with it.",
  removed: "The words shown with it were removed.",
  hidden: "The donor’s words aren’t shown here.",
};

export const STEP_WORDS: Record<PlacingStep["step"], string> = {
  taken_in: "Taken in",
  changed: "Changed in review",
};

export function reasonInWords({
  step,
  byName,
  reason,
  reasonState,
}: PlacingStep) {
  if (reasonState === "hidden") {
    return HIDDEN_REASON;
  }

  if (reasonState === "shown") {
    return `Why: ${reason ?? ""}`;
  }

  if (step === "taken_in") {
    return "No reason was saved.";
  }

  return byName
    ? "Contributions doesn’t keep the reason in words. Ask the person who changed it."
    : "Check the gift in Contributions.";
}

const theTicked = (count: number) =>
  count === 1 ? "the one" : `the ${count.toLocaleString("en-US")}`;

export const placedFormWords = (
  fund: PlacedFund,
  name: string,
  count: number,
): FormWords => ({
  asked: `How should your books treat ${theTicked(count)} you ticked in ${nameInWords(fund, name)}?`,
  help: (question) => {
    if (question !== "donorRestriction") {
      return QUESTION_WORDS[question].help;
    }

    const ask =
      "Go by what the donor asked for, for example in an e-mail or on the phone. It’s restricted only if the donor asked for this purpose, for a certain time, or to keep the money for good. If your organization decided where it goes, the donor didn’t restrict it.";

    return fund.towardMissionaries
      ? `${ask} Choosing a missionary is a wish, and a wish isn’t a restriction.`
      : ask;
  },
  restriction: {
    with_donor_restrictions: "Yes, the donor asked for this",
    without_donor_restrictions: "No, your organization placed it here",
  },
  covers: [
    `It covers only ${theTicked(count)} you ticked, nothing else. ${count === 1 ? "It" : "Each keeps a decision of its own. Some"} may still wait for another reason.`,
  ],
  same: PLACED_GIFTS_REFUSED.nothing_changed,
});

export const tickedInWords = (gifts: readonly PlacedGift[]) =>
  gifts.length === 0
    ? "Tick what gets the same answer."
    : `${gifts.length.toLocaleString("en-US")} ticked: ${moneyIn(gifts)}`;

export function tickAllInWords(undecided: number, shown: number) {
  if (undecided > PLACED_GIFTS_LIMIT) {
    return `Tick the first ${PLACED_GIFTS_LIMIT} that aren’t decided`;
  }

  return `Tick ${undecided === 2 ? "both" : `all ${undecided}`} above${
    undecided === shown ? "" : " that aren’t decided"
  }`;
}

export const TOO_MANY = `You can decide up to ${PLACED_GIFTS_LIMIT} at once. Untick some of them first.`;
