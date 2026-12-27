import { AMOUNT_GOVERNED_ACTIONS } from "@asym/api/admin/contribution-operations/approval-policy";
import type {
  ApprovalPolicySettings,
  PostedApprovalFacts,
} from "@asym/api/admin/contribution-operations/approval-policy-answer";
import { formatCents } from "@asym/missionary/components/money-units";

export type ApprovalRule = Pick<
  PostedApprovalFacts,
  "ownershipMode" | "stronger" | "suppressed" | "secondApproverAmountCents"
>;

export const APPROVAL_MODE_LABELS: Record<
  ApprovalRule["ownershipMode"],
  string
> = {
  one_approver: "One approver",
  separation_of_duties: "Two people, every time",
  no_approval_required: "No approval",
};

export const APPROVAL_MODE_HINTS: Record<
  ApprovalRule["ownershipMode"],
  string
> = {
  one_approver:
    "Someone who may approve can refund or correct a gift alone. Anyone else sends a request.",
  separation_of_duties:
    "Every refund and correction waits until a second person approves it.",
  no_approval_required:
    "Anyone who may refund or correct a gift can do it alone.",
};

const REFUND_COUNTS = "What was already refunded";

const GIFT_COUNTS = "The amount of the gift counts.";

const CHANGES = {
  refund: {
    title: "Refunds",
    one: "a refund",
    every: "refund",
    counts: `${REFUND_COUNTS} on the gift, and what is waiting to be refunded, counts too.`,
    countsHere: `${REFUND_COUNTS} or is waiting to be refunded on this gift counts too.`,
  },
  designation_correction: {
    title: "Designation corrections",
    one: "a designation correction",
    every: "designation correction",
    counts: GIFT_COUNTS,
  },
  fund_correction: {
    title: "Fund corrections",
    one: "a fund correction",
    every: "fund correction",
    counts: GIFT_COUNTS,
  },
  amount_correction: {
    title: "Amount corrections",
    one: "an amount correction",
    every: "amount correction",
    counts: "The larger of the old and the new amount counts.",
  },
  imported_void: {
    title: "Voids of imported gifts",
    one: "a void",
    every: "void",
    counts: GIFT_COUNTS,
  },
  anonymity_correction: {
    title: "Anonymity corrections",
    one: "an anonymity correction",
    every: "anonymity correction",
    counts: "",
  },
} satisfies Record<
  string,
  {
    title: string;
    one: string;
    every: string;
    counts: string;
    countsHere?: string;
  }
>;

type Change = keyof typeof CHANGES;

const CHANGE_ORDER: readonly Change[] = [
  "refund",
  "designation_correction",
  "fund_correction",
  "amount_correction",
  "imported_void",
  "anonymity_correction",
];

const usd = (cents: number) => formatCents(cents, "usd");

type Deciders = "second_person" | "approver" | "nobody";

const MODE_DECIDERS: Record<ApprovalRule["ownershipMode"], Deciders> = {
  one_approver: "approver",
  separation_of_duties: "second_person",
  no_approval_required: "nobody",
};

function ruleFor(rule: ApprovalRule, action: Change) {
  if (rule.stronger.includes(action)) {
    return { decides: "second_person", limit: null } as const;
  }

  if (rule.suppressed.includes(action)) {
    return { decides: "nobody", limit: null } as const;
  }

  const decides = MODE_DECIDERS[rule.ownershipMode];

  return {
    decides,
    limit:
      decides !== "second_person" && AMOUNT_GOVERNED_ACTIONS.has(action)
        ? rule.secondApproverAmountCents
        : null,
  };
}

function consequence(rule: ApprovalRule, action: Change): string {
  const { decides, limit } = ruleFor(rule, action);
  const { counts, every, one } = CHANGES[action];

  if (decides === "second_person") {
    return `A second person must approve every ${every}, whatever the amount.`;
  }

  if (limit === null) {
    return decides === "approver"
      ? `Someone who may approve can make ${one} alone. Anyone else needs an approver’s decision.`
      : `Anyone who may make ${one} can make it alone.`;
  }

  const alone =
    decides === "approver"
      ? `someone who may approve can make ${one} alone. Anyone else needs an approver’s decision.`
      : `anyone who may make ${one} can make it alone.`;

  return `Above ${usd(limit)}, a second person must approve ${one}, even when an approver asks for it. ${counts} Up to ${usd(limit)}, ${alone}`;
}

function approverWarning(rules: ReturnType<typeof ruleFor>[], count: number) {
  if (count === 0) {
    return rules.some(
      ({ decides, limit }) => decides !== "nobody" || limit !== null,
    )
      ? "Your organization has 0 people who may approve. Nobody could approve a request, so it would wait until someone may."
      : null;
  }

  return count === 1 &&
    rules.some(
      ({ decides, limit }) => decides === "second_person" || limit !== null,
    )
    ? "Only 1 person in your organization may approve. When that person asks for a change that needs a second person, nobody could approve it."
    : null;
}

function waitingText(waiting: number) {
  const still = "Saving never approves, refuses or carries out a request.";

  if (waiting === 0) {
    return `No request is waiting now. ${still}`;
  }

  return `${waiting === 1 ? "1 request is" : `${waiting} requests are`} waiting now. ${still} Each one still needs a decision by someone other than the person who asked.`;
}

export function approvalPreview({
  approvers,
  draft,
  waiting,
}: {
  draft: ApprovalRule;
  approvers: number;
  waiting: number;
}) {
  const rules = CHANGE_ORDER.map((action) => ruleFor(draft, action));

  const [refunds, ...corrections] = CHANGE_ORDER.map((action) => ({
    title: CHANGES[action].title,
    text: consequence(draft, action),
  }));

  return {
    warning: approverWarning(rules, approvers),
    rows: [
      ...(refunds ? [refunds] : []),
      {
        title: "Donor relinks",
        text: "A relink moves no money. It needs no approval, whatever you choose here.",
      },
      ...corrections,
      ...(rules.some(({ limit }) => limit !== null)
        ? [
            {
              title: "Gifts in another currency",
              text: "Core compares this amount in US dollars only. For a gift in another currency, every change that follows the amount needs a second person.",
            },
          ]
        : []),
      { title: "Requests already waiting", text: waitingText(waiting) },
      {
        title: "History",
        text: "Every refund and correction still needs a reason and a confirmation, and stays in the history. Core also records who saved this policy, when, and what it says. Past changes stay as they are.",
      },
    ],
  };
}

const SOURCE_TEXT: Record<ApprovalPolicySettings["source"], string> = {
  default: "This is Core’s default. Your organization has not chosen this.",
  not_chosen:
    "Core set this up for your organization. Your organization has not chosen this.",
  chosen: "Your organization chose this.",
};

const EXCEPTION_RULES: Record<Deciders, string> = {
  second_person: "always need two people",
  approver: "need one approver",
  nobody: "need no approval",
};

function exceptionsText(rule: ApprovalRule): string {
  const plain = { ...rule, stronger: [], suppressed: [] };

  const exceptions = CHANGE_ORDER.flatMap((action) => {
    const own = ruleFor(rule, action);
    const ordinary = ruleFor(plain, action);

    return own.decides === ordinary.decides && own.limit === ordinary.limit
      ? []
      : [
          ` Exception: ${CHANGES[action].title.toLowerCase()} ${EXCEPTION_RULES[own.decides]}.`,
        ];
  });

  return exceptions.length > 0
    ? `${exceptions.join("")} Saving here keeps exceptions as they are.`
    : "";
}

export function currentRuleText(
  rule: ApprovalRule,
  source: ApprovalPolicySettings["source"],
): string {
  const limit =
    rule.ownershipMode === "separation_of_duties"
      ? null
      : rule.secondApproverAmountCents;

  const second = rule.ownershipMode === "one_approver" ? "a second one" : "one";

  return `${APPROVAL_MODE_LABELS[rule.ownershipMode]}${limit === null ? "" : `, and ${second} above ${usd(limit)}`}. ${SOURCE_TEXT[source]}${exceptionsText(rule)}`;
}

function isChange(action: string): action is Change {
  return action in CHANGES;
}

export function giftRuleSentence(
  rule: ApprovalRule,
  action: string,
  currency: string,
): string | null {
  if (!isChange(action)) {
    return null;
  }

  const { decides, limit } = ruleFor(rule, action);
  const change = CHANGES[action];

  if (decides === "second_person") {
    return `${change.title} always need a second approver.`;
  }

  if (limit !== null) {
    return currency.toLowerCase() === "usd"
      ? `${change.title} above ${usd(limit)} need a second approver. ${"countsHere" in change ? change.countsHere : change.counts} Up to ${usd(limit)}, ${decides === "approver" ? "one approver is enough" : "no approver is needed"}.`
      : `${change.title} in ${currency.toUpperCase()} always need a second approver, because your organization’s amount is in US dollars.`;
  }

  return `${change.title} need ${decides === "approver" ? "one approver" : "no approver"}.`;
}
