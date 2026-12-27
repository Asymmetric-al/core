import { buildContributionGridRow } from "../../../../../packages/api/src/admin/contributions/model";
import { shownGiver } from "../../../packages/api/admin/contribution-giver-fixture";

import type { ContributionGridRow } from "@asym/api/admin/contributions/types";
import type { SharedContributionDispute } from "@asym/database/types";

export const GIFT_STARTED = "2026-12-22T12:00:00.000Z";

export interface GiftStateFacts {
  id?: string;
  donorName?: string;
  amount?: number;
  payment?: string;
  refunded?: number;
  staged?: string | null;
  stagedDate?: string | null;
  reason?: string | null;
  posted?: boolean;
  dispute?: SharedContributionDispute;
  intakeFormat?: string | null;
  recordedOutsideAsym?: boolean;
  giver?: Partial<ReturnType<typeof shownGiver>>;
}

export function giftWithState({
  id = "00000000-0000-4000-8000-0000000000a1",
  donorName = "Ada Giver",
  amount = 5000,
  payment = "completed",
  refunded = 0,
  staged = null,
  stagedDate = null,
  reason = null,
  posted = false,
  dispute,
  intakeFormat = "line_based",
  recordedOutsideAsym,
  giver,
}: GiftStateFacts): ContributionGridRow {
  return buildContributionGridRow({
    giver: { ...shownGiver(), ...giver },
    donation: {
      id,
      donor_id: "donor-1",
      missionary_id: null,
      fund_id: "fund-1",
      amount,
      currency: "usd",
      status: payment,
      donation_type: "one_time",
      payment_method: "card",
      is_recurring: false,
      recurring_interval: null,
      notes: null,
      stripe_payment_intent_id: null,
      gift_date: GIFT_STARTED,
      campaign_id: null,
      pledge_id: null,
      processed_at: null,
      completed_at: null,
      failed_at: null,
      error_code: null,
      error_message: null,
      stripe_charge_id: null,
      refunded_at: null,
      refund_amount: refunded,
      source: "online",
      intake_format: intakeFormat,
      recorded_outside_asym: recordedOutsideAsym,
      created_at: GIFT_STARTED,
      updated_at: GIFT_STARTED,
    },
    donor: {
      id: "donor-1",
      name: donorName,
      email: "ada@example.invalid",
      phone: null,
      type: null,
      location: null,
      organization: null,
      notes: null,
    },
    profile: null,
    fund: { id: "fund-1", name: "General Fund" },
    missionary: null,
    refundBasis: { originalAmountCents: posted ? 5000 : amount },
    amountNetOfRefunds: posted,
    isPosted: posted,
    dispute,
    stagedGift: staged
      ? {
          id: "00000000-0000-4000-8000-0000000000b1",
          status: staged,
          review_reason: reason,
          receipt_status: "pending",
          crm_post_status: null,
          gift_date: stagedDate,
        }
      : null,
  });
}

export const WAITING = { staged: "needs_review", reason: "awaiting_review" };

export const READY = { staged: "ready_to_post", stagedDate: "2026-12-21" };

export const POSTED = {
  staged: "posted",
  stagedDate: "2026-12-21",
  posted: true,
};

export const IMPORTED = {
  posted: true,
  stagedDate: "2026-12-21",
  recordedOutsideAsym: true,
};
