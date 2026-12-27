import type { ApprovalPolicySettings } from "../../packages/api/src/admin/contribution-operations/approval-policy-answer";

export const SECOND_APPROVER_LIMIT = 50_000;

export type SecondApproverAction =
  | "refund"
  | "amount_correction"
  | "fund_correction"
  | "designation_correction"
  | "payment_state_correction"
  | "donor_relink";

export interface SecondApproverCase {
  name: string;
  mode: ApprovalPolicySettings["ownershipMode"];
  limit: number | null;
  action: SecondApproverAction;
  giftCents: number;
  refundedCents: number;
  proposedCents: number | null;
  currency: string;
  suppressed: SecondApproverAction[];
  approverAsks: boolean;
  preparerAsks: boolean;
}

const base = {
  limit: SECOND_APPROVER_LIMIT,
  giftCents: 100_000,
  refundedCents: 0,
  proposedCents: null,
  currency: "usd",
  suppressed: [],
} satisfies Partial<SecondApproverCase>;

const MODES = [
  { mode: "one_approver", approver: false, preparer: true },
  { mode: "no_approval_required", approver: false, preparer: false },
  { mode: "separation_of_duties", approver: true, preparer: true },
] as const;

const AMOUNTS = [
  { size: "a refund below the amount", refund: 49_999, above: false },
  { size: "a refund of exactly the amount", refund: 50_000, above: false },
  { size: "a refund one cent above the amount", refund: 50_001, above: true },
] as const;

const byModeAndSize: SecondApproverCase[] = MODES.flatMap(
  ({ mode, approver, preparer }) =>
    AMOUNTS.map(({ size, refund, above }) => ({
      ...base,
      name: `${mode}: ${size}`,
      mode,
      action: "refund",
      proposedCents: refund,
      approverAsks: above || approver,
      preparerAsks: above || preparer,
    })),
);

const direct = { mode: "no_approval_required" } as const;
const asks = { approverAsks: true, preparerAsks: true };
const acts = { approverAsks: false, preparerAsks: false };

export const SECOND_APPROVER_CASES: SecondApproverCase[] = [
  ...byModeAndSize,
  {
    ...base,
    ...direct,
    ...acts,
    name: "no amount set: a refund of the whole gift",
    limit: null,
    action: "refund",
    proposedCents: 100_000,
  },
  {
    ...base,
    ...direct,
    ...acts,
    name: "refunds of one gift that together reach the amount",
    action: "refund",
    refundedCents: 30_000,
    proposedCents: 20_000,
  },
  {
    ...base,
    ...direct,
    ...asks,
    name: "a small refund that takes the gift's refunds above the amount",
    action: "refund",
    refundedCents: 30_000,
    proposedCents: 20_001,
  },
  {
    ...base,
    ...direct,
    ...asks,
    name: "an amount corrected down from above the amount",
    action: "amount_correction",
    proposedCents: 10_000,
  },
  {
    ...base,
    ...direct,
    ...asks,
    name: "an amount corrected up to above the amount",
    action: "amount_correction",
    giftCents: 10_000,
    proposedCents: 50_001,
  },
  {
    ...base,
    ...direct,
    ...acts,
    name: "an amount corrected from exactly the amount down",
    action: "amount_correction",
    giftCents: 50_000,
    proposedCents: 40_000,
  },
  {
    ...base,
    ...direct,
    ...asks,
    name: "a fund correction of a gift above the amount",
    action: "fund_correction",
  },
  {
    ...base,
    ...direct,
    ...acts,
    name: "a fund correction of a gift of exactly the amount",
    action: "fund_correction",
    giftCents: 50_000,
  },
  {
    ...base,
    ...direct,
    ...asks,
    name: "a designation correction of a gift above the amount",
    action: "designation_correction",
  },
  {
    ...base,
    ...direct,
    ...asks,
    name: "a payment state correction of a gift above the amount",
    action: "payment_state_correction",
  },
  {
    ...base,
    ...direct,
    ...acts,
    name: "a donor relink of a gift above the amount",
    action: "donor_relink",
  },
  {
    ...base,
    ...direct,
    ...asks,
    name: "a small refund in another currency",
    action: "refund",
    proposedCents: 100,
    currency: "eur",
  },
  {
    ...base,
    ...direct,
    ...acts,
    name: "a refund in another currency with no amount set",
    limit: null,
    action: "refund",
    proposedCents: 100_000,
    currency: "eur",
  },
  {
    ...base,
    ...direct,
    ...acts,
    name: "a gate the organization suppressed stays suppressed above the amount",
    action: "refund",
    proposedCents: 100_000,
    suppressed: ["refund"],
  },
];
