import type {
  POLICY_ANSWERS,
  POLICY_NOT_COVERED,
  PolicyChoices,
  PolicyRules,
} from "@asym/api/admin/accounting/answer";

export type Choice = Exclude<keyof PolicyChoices, "nativeBooks">;

export type Answer = (typeof POLICY_ANSWERS)[number];

export const CHOICES = [
  "refunds",
  "lostDisputes",
] as const satisfies readonly Choice[];

export const CHOICE_WORDS: Record<Choice, { title: string; question: string }> =
  {
    refunds: {
      title: "Refunds",
      question: "How should your books show refunds?",
    },
    lostDisputes: {
      title: "Lost disputes",
      question: "How should your books show disputes you lose?",
    },
  };

export const ANSWERS: Record<Answer, { title: string; description: string }> = {
  within_contribution_income: {
    title: "Inside contribution income",
    description: "Contribution income goes down by the amount.",
  },
  separate_reduction_line: {
    title: "On a line of their own",
    description:
      "Contribution income stays as it was. A separate line under it goes down by the amount, and it’s never an expense.",
  },
};

export const NOT_COVERED: Record<(typeof POLICY_NOT_COVERED)[number], string> =
  {
    gift_toward_missionary: "Gifts toward a missionary",
    gift_outside_online_processor:
      "Gifts that didn’t come through your online payment processor, such as checks and cash",
    gift_in_other_currency: "Gifts in another currency",
    gift_dated_before_the_books: "Gifts dated before your books begin",
    gift_dated_in_a_closed_period:
      "Gifts dated in a period you’ve already closed",
    gift_in_kind: "Gifts that aren’t money",
    conditional_gift: "Gifts with a condition that isn’t met yet",
    gift_held_as_agent: "Money you hold for someone else",
    exchange_payment: "Payments for goods or services",
    gift_correction: "Corrected gifts",
    gift_void: "Voided gifts",
    gift_write_off: "Written-off gifts",
    open_dispute: "Disputes that are still open",
    processor_fee: "Processing fees",
    dispute_fee: "Dispute fees",
    payout: "Payouts to your bank",
  };

const REDUCTIONS: Record<Choice, Record<Answer, string>> = {
  refunds: {
    within_contribution_income: "A refund lowers contribution income.",
    separate_reduction_line:
      "A refund goes on a line of its own under contribution income. It’s never an expense.",
  },
  lostDisputes: {
    within_contribution_income:
      "A dispute you lose lowers contribution income.",
    separate_reduction_line:
      "A dispute you lose goes on a line of its own under contribution income. It’s never an expense.",
  },
};

const SECOND_RULES =
  "Gifts with a condition and money you hold for someone else now go into your books as money you owe, not as income. Before, they waited. What a donor adds for fees now has no donor restrictions.";

const THIRD_RULES =
  "Gifts toward a missionary now go into your books, in the fund your team chose for the missionary. Before, they waited.";

const FOURTH_RULES =
  "Refunds now go into your books, on the date your rules under “When something changes later” give them. Before, they weren’t recorded.";

const FIFTH_RULES =
  "What your payment processor charges now goes into your books, as a cost in the fund you chose. Before, it waited.";

const SIXTH_RULES =
  "Disputes now go into your books. While one is open, they show the money as owed by your payment processor. If you lose it, the gift gets smaller. Before, disputes weren’t recorded.";

const SEVENTH_RULES =
  "Payouts from your payment processor to your bank now go into your books, each one divided by fund. Before, they waited.";

type Rules = Pick<PolicyRules, "choices" | "rulesVersion">;

const recordsCosts = ({ choices, rulesVersion }: Rules) =>
  rulesVersion >= 5 &&
  Boolean(choices.nativeBooks?.processor_costs) &&
  choices.nativeBooks?.processor_fee_fund !== "fund_of_the_gift";

const recordsPayouts = (rules: Rules) =>
  rules.rulesVersion >= 7 && recordsCosts(rules);

export function newerRulesInWords(inForce: Rules, proposed: Rules) {
  const isNew = (version: number) =>
    version > inForce.rulesVersion && version <= proposed.rulesVersion;

  return [
    { added: isNew(2), words: SECOND_RULES },
    { added: isNew(3), words: THIRD_RULES },
    { added: isNew(4), words: FOURTH_RULES },
    {
      added: recordsCosts(proposed) && !recordsCosts(inForce),
      words: FIFTH_RULES,
    },
    { added: isNew(6), words: SIXTH_RULES },
    {
      added: recordsPayouts(proposed) && !recordsPayouts(inForce),
      words: SEVENTH_RULES,
    },
  ].flatMap(({ added, words }) => (added ? [words] : []));
}

const OWED = [
  {
    title: "Gifts with a condition",
    description:
      "Until its condition is met, the gift counts as money you owe, not as income. Asym can’t record yet that a condition was met.",
  },
  {
    title: "Money you hold for someone else",
    description: "It counts as money you owe them, never as income.",
  },
];

const TOWARD_MISSIONARIES = {
  title: "Gifts toward a missionary",
  description:
    "A gift toward a missionary goes into the fund your team chose under “Funds for your missionaries”. Choosing a missionary is a preference, and by itself it restricts nothing. What your team decided under “Donor terms” counts.",
};

const PROCESSING_FEES = {
  title: "Processing fees",
  description:
    "What your payment processor charges is a cost of your organization, in the fund you chose. It never lowers the income from a gift. Fees for disputes go to an account of their own. If your payment processor gives a fee back, the cost goes down again.",
};

const PAYOUTS = {
  title: "Payouts to your bank",
  description:
    "A payout moves money you already have. Any fee is recorded separately. After an instant payout, the next automatic payout takes only what’s available. When it leaves your payment processor, each fund’s part of it counts as on its way. When the payment processor says it arrived, it counts as in your bank account. If it comes back, each fund gets its part back at the payment processor.",
};

const OPEN_DISPUTES = {
  title: "Open disputes",
  description:
    "While a dispute is open, your books show the money as owed by your payment processor, and income stays as it was. If you win it or it’s called off, the money is back with your payment processor.",
};

function recordedThisWay(rulesVersion: number) {
  if (rulesVersion >= 6) {
    return "Asym records refunds and lost disputes this way.";
  }

  return rulesVersion >= 4
    ? "Asym records refunds this way. Lost disputes wait."
    : "Only the income part is covered so far. Anything else waits.";
}

export function rulesInWords(rules: Rules, feeFund: string | undefined) {
  const { choices, rulesVersion } = rules;

  return [
    {
      title: "Gifts",
      description:
        "A gift adds to contribution income, on the date Giving shows for it. The money counts as held by your payment processor.",
    },
    {
      title: "Processing fees that donors pay",
      description: `The fee is contribution income on a line of its own, in ${feeFund ?? "a fund of its own"}${rulesVersion === 1 ? "" : ", without donor restrictions"}. The gift itself stays whole in its own fund.`,
    },
    ...(rulesVersion === 1 ? [] : OWED),
    ...(rulesVersion >= 3 ? [TOWARD_MISSIONARIES] : []),
    {
      title: "Refunds",
      description: `${REDUCTIONS.refunds[choices.refunds]} If a refund fails and the money comes back, what it lowered goes back up.`,
    },
    ...(rulesVersion >= 6 ? [OPEN_DISPUTES] : []),
    {
      title: "Lost disputes",
      description: `${REDUCTIONS.lostDisputes[choices.lostDisputes]} If you win it later, what it lowered goes back up.`,
    },
    {
      title: "What a refund or lost dispute lowers first",
      description: `A refund or a lost dispute first lowers what you still owe on that gift, then income, and last a promise it had paid, which the donor then owes again. ${recordedThisWay(rulesVersion)}`,
    },
    ...(recordsCosts(rules) ? [PROCESSING_FEES] : []),
    ...(recordsPayouts(rules) ? [PAYOUTS] : []),
    {
      title: "Donor restrictions",
      description:
        "A restriction comes only from the terms the donor accepted. A fund you set up yourself never counts as one. A gift whose terms aren’t decided waits.",
    },
    {
      title: "What stays separate",
      description:
        "Asym never works out one of these from the other: a gift or a payment for something, a gift with or without a condition, a donor’s restriction or your own designation, an expense’s type or its purpose.",
    },
  ];
}

export const changesBetween = (from: PolicyChoices, to: PolicyChoices) =>
  CHOICES.filter((choice) => from[choice] !== to[choice]);
