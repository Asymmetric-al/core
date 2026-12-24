import { describe, expect, it } from "vitest";

import {
  correctionRequiresApproval,
  isAboveSecondApproverAmount,
  resolveCorrectionApprovalPolicy,
} from "../../../../../packages/api/src/admin/contribution-operations/approval-policy";
import { SECOND_APPROVER_CASES } from "../../../../fixtures/second-approver-cases";

const PREPARER = [
  "contributions.request_corrections",
  "contributions.apply_corrections",
];

const APPROVER = [
  ...PREPARER,
  "contributions.approve_corrections",
  "contributions.run_refunds",
];

const HIGH_RISK_REQUESTABLE = [
  "refund",
  "amount_correction",
  "designation_correction",
  "fund_correction",
  "payment_state_correction",
] as const;

describe("admin/contribution-operations/approval-policy", () => {
  it("defaults to one approver with no suppression when no policy is saved", () => {
    for (const nothingSaved of [null, undefined]) {
      const policy = resolveCorrectionApprovalPolicy(nothingSaved);

      expect(policy.ownershipMode).toBe("one_approver");
      expect(policy.suppressedGates).toEqual([]);
      expect(policy.strongerApprovalCategories).toEqual([]);
    }
  });

  it.each([
    ["one_approver", "one_approver"],
    ["separation_of_duties", "separation_of_duties"],
    ["no_approval_required", "no_approval_required"],
    ["an unreadable mode", "separation_of_duties"],
    [null, "separation_of_duties"],
  ])("reads the saved mode %s as %s", (saved, mode) => {
    expect(
      resolveCorrectionApprovalPolicy({ ownership_mode: saved }).ownershipMode,
    ).toBe(mode);
  });

  it.each(HIGH_RISK_REQUESTABLE)(
    "lets one approver apply %s directly and sends everyone else to a request",
    (actionType) => {
      for (const policy of [
        resolveCorrectionApprovalPolicy(null),
        resolveCorrectionApprovalPolicy({ ownership_mode: "one_approver" }),
      ]) {
        expect(
          correctionRequiresApproval({
            actionType,
            policy,
            actorCapabilities: APPROVER,
          }),
        ).toBe(false);
        expect(
          correctionRequiresApproval({
            actionType,
            policy,
            actorCapabilities: PREPARER,
          }),
        ).toBe(true);
      }
    },
  );

  it("sends an approver to a request for a stronger category under one approver", () => {
    const policy = resolveCorrectionApprovalPolicy({
      ownership_mode: "one_approver",
      stronger_approval_categories: ["refund"],
    });

    expect(
      correctionRequiresApproval({
        actionType: "refund",
        policy,
        actorCapabilities: APPROVER,
      }),
    ).toBe(true);
    expect(
      correctionRequiresApproval({
        actionType: "fund_correction",
        policy,
        actorCapabilities: APPROVER,
      }),
    ).toBe(false);
  });

  it("requires approval from everyone under separation of duties unless the gate is suppressed", () => {
    const policy = resolveCorrectionApprovalPolicy({
      ownership_mode: "separation_of_duties",
    });

    for (const actorCapabilities of [PREPARER, APPROVER]) {
      expect(
        correctionRequiresApproval({
          actionType: "amount_correction",
          policy,
          actorCapabilities,
        }),
      ).toBe(true);
    }

    expect(
      correctionRequiresApproval({
        actionType: "allocation_correction",
        policy,
        actorCapabilities: PREPARER,
      }),
    ).toBe(false);

    const suppressed = resolveCorrectionApprovalPolicy({
      ownership_mode: "separation_of_duties",
      suppressed_gates: ["amount_correction"],
      stronger_approval_categories: [],
    });

    expect(
      correctionRequiresApproval({
        actionType: "amount_correction",
        policy: suppressed,
        actorCapabilities: PREPARER,
      }),
    ).toBe(false);
  });

  it("keeps stronger approval categories gated even when suppressed or relaxed", () => {
    const policy = resolveCorrectionApprovalPolicy({
      ownership_mode: "no_approval_required",
      suppressed_gates: ["amount_correction", "fund_correction"],
      stronger_approval_categories: ["amount_correction"],
    });

    expect(
      correctionRequiresApproval({
        actionType: "amount_correction",
        policy,
        actorCapabilities: APPROVER,
      }),
    ).toBe(true);
    expect(
      correctionRequiresApproval({
        actionType: "fund_correction",
        policy,
        actorCapabilities: APPROVER,
      }),
    ).toBe(false);
  });

  it("never requires approval for donor_relink under any approval policy", () => {
    for (const policy of [
      resolveCorrectionApprovalPolicy(null),
      resolveCorrectionApprovalPolicy({
        ownership_mode: "one_approver",
        suppressed_gates: [],
        stronger_approval_categories: [],
      }),
      resolveCorrectionApprovalPolicy({
        ownership_mode: "no_approval_required",
        suppressed_gates: [],
        stronger_approval_categories: [],
      }),
      resolveCorrectionApprovalPolicy({
        ownership_mode: "separation_of_duties",
        suppressed_gates: [],
        stronger_approval_categories: ["donor_relink"],
      }),
    ]) {
      expect(
        correctionRequiresApproval({
          actionType: "donor_relink",
          policy,
          actorCapabilities: PREPARER,
        }),
      ).toBe(false);
    }
  });

  it("ignores unknown configured action types", () => {
    const policy = resolveCorrectionApprovalPolicy({
      ownership_mode: "separation_of_duties",
      suppressed_gates: ["not_a_real_action", "amount_correction"],
      stronger_approval_categories: [
        "unknown_stronger_action",
        "fund_correction",
      ],
    });

    expect(policy.suppressedGates).toEqual(["amount_correction"]);
    expect(policy.strongerApprovalCategories).toEqual(["fund_correction"]);
  });

  it.each(SECOND_APPROVER_CASES)("second approver amount, $name", (example) => {
    const policy = resolveCorrectionApprovalPolicy({
      ownership_mode: example.mode,
      suppressed_gates: example.suppressed,
    });

    const above = isAboveSecondApproverAmount({
      actionType: example.action,
      policy: {
        secondApproverAmountCents: example.limit,
        suppressedGates: example.suppressed,
      },
      money: {
        giftCents: example.giftCents,
        refundedCents: example.refundedCents,
        proposedCents: example.proposedCents,
        currency: example.currency,
      },
    });

    for (const [actorCapabilities, expected] of [
      [APPROVER, example.approverAsks],
      [PREPARER, example.preparerAsks],
    ] as const) {
      expect(
        above ||
          correctionRequiresApproval({
            actionType: example.action,
            policy,
            actorCapabilities,
          }),
      ).toBe(expected);
    }
  });

  it.each([
    { giftCents: 50_000, above: false },
    { giftCents: 50_001, above: true },
  ])(
    "judges the void of an imported gift of $giftCents cents by the gift",
    ({ above, giftCents }) => {
      expect(
        isAboveSecondApproverAmount({
          actionType: "imported_void",
          policy: { secondApproverAmountCents: 50_000, suppressedGates: [] },
          money: {
            giftCents,
            refundedCents: 0,
            proposedCents: null,
            currency: "usd",
          },
        }),
      ).toBe(above);
    },
  );
});
