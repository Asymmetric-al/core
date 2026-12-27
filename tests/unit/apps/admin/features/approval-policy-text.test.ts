import { describe, expect, it } from "vitest";

import {
  approvalPreview,
  currentRuleText,
  giftRuleSentence,
} from "../../../../../apps/admin/features/approval-policy/approval-policy-text";

import type { ApprovalRule } from "../../../../../apps/admin/features/approval-policy/approval-policy-text";

const rule = (part: Partial<ApprovalRule>): ApprovalRule => ({
  ownershipMode: "one_approver",
  stronger: [],
  suppressed: [],
  secondApproverAmountCents: null,
  ...part,
});

function preview(
  part: Partial<ApprovalRule>,
  { approvers = 2, waiting = 0 } = {},
) {
  return approvalPreview({ draft: rule(part), approvers, waiting });
}

function shown(...given: Parameters<typeof preview>) {
  return preview(...given).rows.map(({ text, title }) => [title, text]);
}

function textOf(title: string, ...given: Parameters<typeof preview>) {
  return preview(...given).rows.find((row) => row.title === title)?.text;
}

describe("what the approval policy would do, before it is saved", () => {
  it("says who acts alone when one approver is enough", () => {
    expect(shown({})).toEqual([
      [
        "Refunds",
        "Someone who may approve can make a refund alone. Anyone else needs an approver’s decision.",
      ],
      [
        "Donor relinks",
        "A relink moves no money. It needs no approval, whatever you choose here.",
      ],
      [
        "Designation corrections",
        "Someone who may approve can make a designation correction alone. Anyone else needs an approver’s decision.",
      ],
      [
        "Fund corrections",
        "Someone who may approve can make a fund correction alone. Anyone else needs an approver’s decision.",
      ],
      [
        "Amount corrections",
        "Someone who may approve can make an amount correction alone. Anyone else needs an approver’s decision.",
      ],
      [
        "Voids of imported gifts",
        "Someone who may approve can make a void alone. Anyone else needs an approver’s decision.",
      ],
      [
        "Anonymity corrections",
        "Someone who may approve can make an anonymity correction alone. Anyone else needs an approver’s decision.",
      ],
      [
        "Requests already waiting",
        "No request is waiting now. Saving never approves, refuses or carries out a request.",
      ],
      [
        "History",
        "Every refund and correction still needs a reason and a confirmation, and stays in the history. Core also records who saved this policy, when, and what it says. Past changes stay as they are.",
      ],
    ]);
  });

  it("says what an amount adds for each kind of change and for other currencies", () => {
    expect(shown({ secondApproverAmountCents: 50_000 })).toEqual(
      expect.arrayContaining([
        [
          "Refunds",
          "Above $500.00, a second person must approve a refund, even when an approver asks for it. What was already refunded on the gift, and what is waiting to be refunded, counts too. Up to $500.00, someone who may approve can make a refund alone. Anyone else needs an approver’s decision.",
        ],
        [
          "Amount corrections",
          "Above $500.00, a second person must approve an amount correction, even when an approver asks for it. The larger of the old and the new amount counts. Up to $500.00, someone who may approve can make an amount correction alone. Anyone else needs an approver’s decision.",
        ],
        [
          "Fund corrections",
          "Above $500.00, a second person must approve a fund correction, even when an approver asks for it. The amount of the gift counts. Up to $500.00, someone who may approve can make a fund correction alone. Anyone else needs an approver’s decision.",
        ],
        [
          "Donor relinks",
          "A relink moves no money. It needs no approval, whatever you choose here.",
        ],
        [
          "Anonymity corrections",
          "Someone who may approve can make an anonymity correction alone. Anyone else needs an approver’s decision.",
        ],
        [
          "Gifts in another currency",
          "Core compares this amount in US dollars only. For a gift in another currency, every change that follows the amount needs a second person.",
        ],
      ]),
    );
  });

  it("says that an amount still asks for a second person when nobody else has to approve", () => {
    expect(
      textOf("Refunds", {
        ownershipMode: "no_approval_required",
        secondApproverAmountCents: 1,
      }),
    ).toBe(
      "Above $0.01, a second person must approve a refund, even when an approver asks for it. What was already refunded on the gift, and what is waiting to be refunded, counts too. Up to $0.01, anyone who may make a refund can make it alone.",
    );
    expect(textOf("Refunds", { ownershipMode: "no_approval_required" })).toBe(
      "Anyone who may make a refund can make it alone.",
    );
  });

  it("says that two people are needed for every amount, with no amount rule beside it", () => {
    const twoPeople = {
      ownershipMode: "separation_of_duties",
      secondApproverAmountCents: 50_000,
    } as const;

    expect(textOf("Refunds", twoPeople)).toBe(
      "A second person must approve every refund, whatever the amount.",
    );
    expect(textOf("Gifts in another currency", twoPeople)).toBeUndefined();
  });

  it("keeps the exceptions stored for one kind of change", () => {
    const exceptions = {
      stronger: ["refund"],
      suppressed: ["fund_correction"],
      secondApproverAmountCents: 50_000,
    };

    expect(textOf("Refunds", exceptions)).toBe(
      "A second person must approve every refund, whatever the amount.",
    );
    expect(textOf("Fund corrections", exceptions)).toBe(
      "Anyone who may make a fund correction can make it alone.",
    );
  });

  it.each([
    [1, "1 request is waiting now."],
    [3, "3 requests are waiting now."],
  ])("says that %i waiting requests stay as they are", (waiting, start) => {
    expect(textOf("Requests already waiting", {}, { waiting })).toBe(
      `${start} Saving never approves, refuses or carries out a request. Each one still needs a decision by someone other than the person who asked.`,
    );
  });

  const ONE =
    "Only 1 person in your organization may approve. When that person asks for a change that needs a second person, nobody could approve it.";

  const NONE =
    "Your organization has 0 people who may approve. Nobody could approve a request, so it would wait until someone may.";

  it.each<[string, Partial<ApprovalRule>, number, string | null]>([
    ["two people", { ownershipMode: "separation_of_duties" }, 1, ONE],
    ["an amount", { secondApproverAmountCents: 100 }, 1, ONE],
    ["a stored exception", { stronger: ["refund"] }, 1, ONE],
    ["one approver", {}, 1, null],
    ["two people", { ownershipMode: "separation_of_duties" }, 2, null],
    ["one approver", {}, 0, NONE],
    ["no approval", { ownershipMode: "no_approval_required" }, 0, null],
  ])(
    "warns for %s %j when %i people may approve",
    (_name, part, approvers, warning) => {
      expect(preview(part, { approvers }).warning).toBe(warning);
    },
  );
});

describe("whose choice the present rule is", () => {
  it.each([
    [
      "default",
      "One approver. This is Core’s default. Your organization has not chosen this.",
    ],
    [
      "not_chosen",
      "One approver. Core set this up for your organization. Your organization has not chosen this.",
    ],
    ["chosen", "One approver. Your organization chose this."],
  ] as const)("tells %s apart", (source, text) => {
    expect(currentRuleText(rule({}), source)).toBe(text);
  });

  it("names the amount", () => {
    expect(
      currentRuleText(rule({ secondApproverAmountCents: 50_000 }), "chosen"),
    ).toBe(
      "One approver, and a second one above $500.00. Your organization chose this.",
    );
  });
});

describe("the exceptions stored for one kind of change", () => {
  const KEPT = "Saving here keeps exceptions as they are.";

  it.each<[string, Partial<ApprovalRule>, string]>([
    [
      "a suppressed one",
      { ownershipMode: "separation_of_duties", suppressed: ["refund"] },
      `Two people, every time. Your organization chose this. Exception: refunds need no approval. ${KEPT}`,
    ],
    [
      "a stronger one",
      { stronger: ["refund"] },
      `One approver. Your organization chose this. Exception: refunds always need two people. ${KEPT}`,
    ],
    [
      "one of each",
      { stronger: ["fund_correction"], suppressed: ["refund"] },
      `One approver. Your organization chose this. Exception: refunds need no approval. Exception: fund corrections always need two people. ${KEPT}`,
    ],
    [
      "one that only the amount makes different",
      {
        ownershipMode: "no_approval_required",
        secondApproverAmountCents: 50_000,
        suppressed: ["refund"],
      },
      `No approval, and one above $500.00. Your organization chose this. Exception: refunds need no approval. ${KEPT}`,
    ],
    [
      "a redundant one",
      { ownershipMode: "separation_of_duties", stronger: ["refund"] },
      "Two people, every time. Your organization chose this.",
    ],
    [
      "one for a change this page does not list",
      { stronger: ["receipt_correction"], suppressed: ["metadata_update"] },
      "One approver. Your organization chose this.",
    ],
  ])("names %s only when it changes the rule", (_name, part, text) => {
    expect(currentRuleText(rule(part), "chosen")).toBe(text);
  });
});

describe("the rule as a contribution screen says it", () => {
  const above = { secondApproverAmountCents: 50_000 };

  it.each<[Partial<ApprovalRule>, string, string, string]>([
    [
      above,
      "refund",
      "USD",
      "Refunds above $500.00 need a second approver. What was already refunded or is waiting to be refunded on this gift counts too. Up to $500.00, one approver is enough.",
    ],
    [
      { ...above, ownershipMode: "no_approval_required" },
      "refund",
      "usd",
      "Refunds above $500.00 need a second approver. What was already refunded or is waiting to be refunded on this gift counts too. Up to $500.00, no approver is needed.",
    ],
    [
      above,
      "amount_correction",
      "usd",
      "Amount corrections above $500.00 need a second approver. The larger of the old and the new amount counts. Up to $500.00, one approver is enough.",
    ],
    [
      above,
      "fund_correction",
      "usd",
      "Fund corrections above $500.00 need a second approver. The amount of the gift counts. Up to $500.00, one approver is enough.",
    ],
    [
      above,
      "refund",
      "eur",
      "Refunds in EUR always need a second approver, because your organization’s amount is in US dollars.",
    ],
    [
      above,
      "anonymity_correction",
      "usd",
      "Anonymity corrections need one approver.",
    ],
    [{}, "refund", "usd", "Refunds need one approver."],
    [
      { ownershipMode: "separation_of_duties" },
      "refund",
      "usd",
      "Refunds always need a second approver.",
    ],
    [
      { ownershipMode: "no_approval_required" },
      "refund",
      "usd",
      "Refunds need no approver.",
    ],
    [
      { ...above, suppressed: ["refund"] },
      "refund",
      "usd",
      "Refunds need no approver.",
    ],
  ])("%j, %s in %s", (part, action, currency, sentence) => {
    expect(giftRuleSentence(rule(part), action, currency)).toBe(sentence);
  });
});
