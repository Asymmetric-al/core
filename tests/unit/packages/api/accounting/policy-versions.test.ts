import { describe, expect, it } from "vitest";

import { postingSetupAnswerSchema } from "../../../../../packages/api/src/admin/accounting/answer";
import {
  nativeChoiceSchema,
  nativeChoicesSchema,
} from "../../../../../packages/api/src/admin/accounting/native-choices";
import { postingSetupRow } from "../../../../../packages/api/src/admin/accounting/policy-rows";

const firstRules = {
  rules_version: 1,
  choices: {
    refunds: "separate_reduction_line",
    lost_disputes: "separate_reduction_line",
  },
  events: {
    gift_posted: { debit: "processor_clearing", credit: "contribution_income" },
    refund: { debit: "refund", credit: "processor_clearing" },
    refund_returned: { undoes: "refund" },
    dispute_lost: { debit: "dispute", credit: "not_covered_yet" },
    dispute_won_after_loss: { undoes: "dispute_lost" },
  },
  not_covered_yet: [
    "conditional_gift",
    "gift_held_as_agent",
    "open_dispute",
    "processor_fee",
    "payout",
  ],
  acceptance: "We confirm these rules for our gifts.",
};

const setupWith = (content: typeof firstRules) => ({
  outcome: "found",
  legal_entity_id: "entity",
  version: 0,
  proposed: { content, content_sha256: "a".repeat(64) },
  versions: [],
});

describe("posting policy compatibility", () => {
  it("reads historical fee answers without asking the former question", () => {
    const { processor_fee_fund, processor_costs } = nativeChoicesSchema.shape;
    expect(nativeChoiceSchema.options).not.toContain("processor_fee_fund");
    expect(processor_fee_fund.parse(undefined)).toBeUndefined();
    expect(processor_fee_fund.parse("not_decided")).toBe("not_decided");
    expect(processor_fee_fund.parse("general_fund")).toBe("general_fund");
    expect(processor_fee_fund.parse("fund_of_the_gift")).toBe(
      "fund_of_the_gift",
    );
    expect(processor_fee_fund.safeParse("other_fund").success).toBe(false);
    expect(processor_costs.safeParse(undefined).success).toBe(true);
  });

  it("reads the first rules from a database and an API without fee funds", () => {
    const setup = postingSetupRow.parse(setupWith(firstRules));
    expect(setup.proposed.rulesVersion).toBe(1);
    expect(setup.proposed.events.map(({ event }) => event)).toEqual(
      Object.keys(firstRules.events),
    );
    expect(setup.costFunds).toEqual([]);

    const previous = {
      legalEntityId: setup.legalEntityId,
      version: setup.version,
      proposed: setup.proposed,
      versions: setup.versions,
    };

    expect(
      postingSetupAnswerSchema.parse({ state: "found", setup: previous }),
    ).toEqual({
      state: "found",
      setup,
    });
  });

  it.each([8, 9, 10])(
    "refuses version %i even with familiar entries",
    (rules_version) => {
      expect(
        postingSetupRow.safeParse(setupWith({ ...firstRules, rules_version }))
          .success,
      ).toBe(false);
    },
  );

  it("refuses a missing group of events unless the rules say it is uncovered", () => {
    const incomplete = {
      ...firstRules,
      not_covered_yet: firstRules.not_covered_yet.filter(
        (name) => name !== "processor_fee",
      ),
    };

    expect(postingSetupRow.safeParse(setupWith(incomplete)).success).toBe(
      false,
    );
  });
});
