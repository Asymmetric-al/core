import { nativeChoiceSchema } from "@asym/api/admin/accounting/native-choices";
import type {
  NativeChoice,
  NativeChoices,
} from "@asym/api/admin/accounting/native-choices";

import { centsOf, inDollars, plainAmount, rateOf } from "./amounts";

type Named<Choice extends NativeChoice> = Extract<
  NativeChoices[Choice],
  string
>;

interface Words<Choice extends NativeChoice> {
  title: string;
  question: string;
  description?: string;
  answers: Record<Named<Choice>, string>;
}

type AmountChoice = {
  [Choice in NativeChoice]: number extends NativeChoices[Choice]
    ? Choice
    : never;
}[NativeChoice];

export const NATIVE_CHOICES = nativeChoiceSchema.options;

const LATER = "Not decided yet";

const EACH = "Finance decides each time";

type NativeWords = { [Choice in NativeChoice]: Words<Choice> };

export const NATIVE_WORDS: NativeWords = {
  opening_restriction_evidence: {
    title: "Proof for opening restrictions",
    question: "What proves a donor restriction in an opening balance?",
    answers: {
      donor_terms: "The terms the donors accepted",
      accountant_schedule: "A schedule from your accountant",
      not_decided: LATER,
    },
  },
  processor_fee_fund: {
    title: "Processing fees",
    question: "Which fund pays the payment processor’s fees?",
    answers: {
      fund_of_the_gift: "The fund each gift goes to",
      general_fund: "The general fund",
      not_decided: LATER,
    },
  },
  shared_cash: {
    title: "Cash that funds share",
    question: "How is cash divided when several funds share a bank account?",
    answers: {
      by_fund_balance: "Each fund has its own share, by what it holds",
      not_decided: LATER,
    },
  },
  loans_between_funds: {
    title: "Loans between funds",
    question: "May one fund borrow from another?",
    answers: {
      each_authorized: "Yes, when somebody authorizes each loan",
      none_allowed: "No",
      not_decided: LATER,
    },
  },
  donor_preference: {
    title: "A donor’s preference",
    question: "When is a donor’s preference a restriction?",
    answers: {
      accepted_terms_decide: "Only when the terms the donor accepted say so",
      not_decided: LATER,
    },
  },
  earlier_expense: {
    title: "Expenses before the gift",
    question: "Can an expense that came before a gift release its restriction?",
    answers: {
      can_release: "Yes, when it served the same purpose",
      cannot_release: "No",
      not_decided: LATER,
    },
  },
  gifts_held_as_agent: {
    title: "Money held for somebody else",
    question: "Who decides that you only hold a gift for somebody else?",
    answers: {
      accepted_terms_decide: "The terms the donor accepted",
      finance_decides_each: EACH,
      not_decided: LATER,
    },
  },
  support_deficits_and_refunds: {
    title: "Support deficits and refunds",
    question: "Who covers a missionary’s support deficit or a late refund?",
    answers: {
      general_fund_bears: "The general fund",
      finance_decides_each: EACH,
      not_decided: LATER,
    },
  },
  promise_discount_rate: {
    title: "Discount rate for promises",
    question: "Which yearly rate discounts promises that are paid over years?",
    answers: { not_decided: LATER },
  },
  wire_fee: {
    title: "Wire fees",
    question: "How is the fee for a wire abroad recorded?",
    answers: {
      bank_expense: "As a bank expense",
      part_of_the_grant: "As part of the grant",
      not_decided: LATER,
    },
  },
  partial_return: {
    title: "Money a partner sends back",
    question: "How is it recorded when a partner sends part of a grant back?",
    answers: {
      reduces_the_grant: "It lowers the grant",
      finance_decides_each: EACH,
      not_decided: LATER,
    },
  },
  control_over_foreign_grants: {
    title: "Control over foreign grants",
    question: "How do you keep control over grants to partners abroad?",
    answers: {
      approved_before_sending: "You approve each one before money is sent",
      not_decided: LATER,
    },
  },
  operations_in_usd: {
    title: "U.S. dollars only",
    question: "Does every operation work in U.S. dollars only?",
    description:
      "Offices and field work count too. Your books can’t start in Asym until you confirm this. If you take it back later, every posting waits until you confirm it again.",
    answers: { confirmed: "Yes, every one of them", not_decided: LATER },
  },
  field_and_partner_advances: {
    title: "Advances",
    question: "How is an advance to the field or to a partner recorded?",
    answers: {
      asset_until_reported: "As an asset, until they report what they spent",
      not_decided: LATER,
    },
  },
  foreign_items: {
    title: "Items in another currency",
    question: "What happens to an item in another currency?",
    answers: {
      held_until_known_in_usd:
        "It waits until its amount in U.S. dollars is known",
      not_decided: LATER,
    },
  },
  foreign_activity_location: {
    title: "Where foreign activity took place",
    question: "Which place counts for activity abroad?",
    answers: {
      where_the_work_was_done: "Where the work was done",
      where_the_money_was_sent: "Where the money was sent",
      not_decided: LATER,
    },
  },
  cash_definition: {
    title: "What counts as cash",
    question: "Do you accept what Asym counts as cash?",
    description:
      "Asym also counts money at the payment processor, undeposited funds and payouts on their way. If you don’t accept that, it can’t issue a cash flow statement for you.",
    answers: {
      accepted: "Yes",
      not_accepted: "No",
      not_decided: LATER,
    },
  },
  liquidity_order: {
    title: "Order of liquidity",
    question:
      "How does your statement of financial position order assets and liabilities?",
    description:
      "This statement is also called the balance sheet. The order says nothing about what you may spend.",
    answers: {
      nearness_to_cash: "By how soon they become cash or are due",
      current_and_noncurrent: "As current and noncurrent",
      not_decided: LATER,
    },
  },
  part_year_statements: {
    title: "A first year that isn’t full",
    question: "Do you issue statements for a first year that isn’t full?",
    answers: {
      issued_for_the_part_year: "Yes, for the part of the year in these books",
      not_issued: "No",
      not_decided: LATER,
    },
  },
  year_end_exception: {
    title: "Unexplained differences at year end",
    question:
      "May a year close while a bank or card account has an unexplained difference?",
    answers: { none: "No, every cent must be explained" },
  },
  uncorrected_differences_referral: {
    title: "Uncorrected differences",
    question:
      "Above which total do differences you leave uncorrected go to your accountant?",
    description: "Asym never decides what is material. You set the amount.",
    answers: { not_decided: LATER },
  },
};

interface AmountWords {
  option: string;
  label: string;
  problem: string;
  read: (text: string) => number | null;
  say: (amount: number) => string;
}

const DOLLARS = {
  problem: "Enter an amount, such as 250.00.",
  read: centsOf,
};

export const AMOUNTS: Record<AmountChoice, AmountWords> = {
  promise_discount_rate: {
    option: "A yearly rate",
    label: "Percent a year",
    problem: "Enter a rate below 100, such as 4.25.",
    read: rateOf,
    say: (rate) => `${plainAmount(rate)}% a year`,
  },
  year_end_exception: {
    ...DOLLARS,
    option: "Yes, up to an amount",
    label: "Largest difference in U.S. dollars",
    say: (cents) => `Yes, up to ${inDollars(cents)}`,
  },
  uncorrected_differences_referral: {
    ...DOLLARS,
    option: "An amount",
    label: "Total in U.S. dollars",
    say: (cents) => `Above ${inDollars(cents)}`,
  },
};

const isAmountChoice = (choice: NativeChoice): choice is AmountChoice =>
  choice in AMOUNTS;

export const amountWords = (choice: NativeChoice) =>
  isAmountChoice(choice) ? AMOUNTS[choice] : null;

export const namedAnswers = (choice: NativeChoice) =>
  Object.entries<string>(NATIVE_WORDS[choice].answers).map(
    ([value, title]) => ({ value, title }),
  );

export const namedAnswer = (
  choice: NativeChoice,
  given: NativeChoices[NativeChoice],
) => namedAnswers(choice).find(({ value }) => value === given);

export function nativeAnswer(choices: NativeChoices, choice: NativeChoice) {
  const given = choices[choice];

  return (
    namedAnswer(choice, given)?.title ??
    amountWords(choice)?.say(Number(given)) ??
    String(given)
  );
}

export const undecided = (choices: NativeChoices) =>
  NATIVE_CHOICES.filter((choice) => choices[choice] === "not_decided");

export const nativeChanges = (from: NativeChoices, to: NativeChoices) =>
  NATIVE_CHOICES.filter((choice) => from[choice] !== to[choice]);
