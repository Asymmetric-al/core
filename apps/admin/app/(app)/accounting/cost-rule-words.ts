import type { CostFund } from "@asym/api/admin/accounting/answer";
import {
  ACTIVITY_REGIONS,
  EXPENSE_FUNCTIONS,
} from "@asym/api/admin/accounting/expense-answers";
import type {
  CostRule,
  FormerFeeAnswer,
  NativeChoices,
} from "@asym/api/admin/accounting/native-choices";

import { PURPOSE_WORDS, REGION_WORDS } from "./entries-words";

import type { Choice } from "./choice-field";

export const COST_QUESTION =
  "Which fund pays what your payment processor charges?";

export const COST_RULE_TITLE = "Fund for processing fees";

const LATER = "Not decided yet";

export const LATER_FUND = { value: "later", label: LATER };

export const BOOKS_WAIT_FOR_FUND =
  "Your books can’t start in Asym until you choose one.";

export const NO_FUND_FITS =
  "You have no fund that can pay these fees. It has to be open, without a donor purpose, and not for a missionary, a project or a campaign.";

export const ADDED_FEES_PAY =
  "What donors pay in fees pays the payment processor first. If it isn’t enough, this fund goes below zero until you move money into it.";

export const FORMER_FEE_RULE = {
  title: "Processing fees",
  answers: {
    fund_of_the_gift: "The fund each gift goes to",
    general_fund: "The general fund",
    not_decided: LATER,
  } satisfies Record<FormerFeeAnswer, string>,
};

export const COST_PURPOSES: readonly Choice[] = EXPENSE_FUNCTIONS.flatMap(
  (value) =>
    value === "shared_cost_pool"
      ? []
      : [{ value, label: PURPOSE_WORDS[value].question }],
);

export const COST_REGIONS: readonly Choice[] = ACTIVITY_REGIONS.map(
  (value) => ({
    value,
    label: REGION_WORDS[value].title,
    note: REGION_WORDS[value].note,
  }),
);

export const addedFeesFund = (funds: readonly CostFund[]) =>
  funds.find(({ holdsAddedFees }) => holdsAddedFees)?.name;

export function costQuestionHelp(funds: readonly CostFund[]) {
  const name = addedFeesFund(funds);
  const fund = name ? `${name}, a fund of its own` : "a fund of its own";

  return `Gifts stay whole in their own funds. The processing fee a donor pays goes into ${fund}. You can move that money to another fund whenever you like.`;
}

const NAMED_WITH_THE = new Set<CostRule["activity_region"]>([
  "united_states",
  "middle_east_and_north_africa",
]);

export function bookedAs({
  expense_function: purpose,
  activity_region: region,
}: Pick<CostRule, "expense_function" | "activity_region">) {
  const place = REGION_WORDS[region].title;
  const where = NAMED_WITH_THE.has(region) ? `the ${place}` : place;

  return `Booked as ${PURPOSE_WORDS[purpose].title.toLowerCase()} in ${where}.`;
}

const nameOf = (rule: CostRule, funds: readonly CostFund[]) =>
  funds.find(({ fundId }) => fundId === rule.fund_id)?.name;

const purposeAndPlace = (rule: CostRule) =>
  [
    PURPOSE_WORDS[rule.expense_function].title,
    REGION_WORDS[rule.activity_region].title,
  ].join(" · ");

export const costRuleInWords = (
  rule: CostRule | undefined,
  funds: readonly CostFund[],
) =>
  rule
    ? `${nameOf(rule, funds) ?? "A fund that isn’t here anymore"} · ${purposeAndPlace(rule)}`
    : LATER;

export function costFundProblem(
  { processor_costs: rule, processor_fee_fund: former }: NativeChoices,
  funds: readonly CostFund[],
) {
  if (!rule || former === "fund_of_the_gift") {
    return "Your rules don’t say yet which fund pays what your payment processor charges. Your books can’t start in Asym until they do, and the fees wait. Change your rules to choose a fund.";
  }

  const fund = funds.find(({ fundId }) => fundId === rule.fund_id);

  return fund?.usable === false
    ? `${fund.name} can’t pay what your payment processor charges any more, so the fees wait. Change your rules to choose another fund.`
    : null;
}

export function costChangesInWords(
  { processor_costs: before }: NativeChoices,
  { processor_costs: after }: NativeChoices,
  funds: readonly CostFund[],
) {
  if (!after) {
    return before
      ? ["No fund pays what your payment processor charges, so the fees wait."]
      : [];
  }

  const payer = nameOf(after, funds) ?? "another fund";
  const earlier = before && nameOf(before, funds);
  const stays = earlier ? ` What is already booked stays in ${earlier}.` : "";

  return [
    ...(before?.fund_id === after.fund_id
      ? []
      : [
          `From now on ${payer} pays what your payment processor charges.${stays}`,
        ]),
    ...(before && purposeAndPlace(before) !== purposeAndPlace(after)
      ? [
          `Processing fees: from “${purposeAndPlace(before)}” to “${purposeAndPlace(after)}”.`,
        ]
      : []),
  ];
}
