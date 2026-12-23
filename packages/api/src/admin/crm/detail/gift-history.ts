import { buildContributionActionAvailability } from "../../contribution-operations/action-availability";
import { receiptStatusForAction } from "../../contribution-operations/catalog";
import { buildInlineContributionActions } from "../../contribution-operations/inline-actions";
import { buildContributionDesignationSet } from "../../contribution-shared/designation-set";
import type { DesignationFundInput } from "../../contribution-shared/designation-set";
import { sharedReceiptDisplay } from "../../contribution-shared/gift-state-labels";
import { receiptDeliveryStateForViewer } from "../../contribution-shared/receipt-delivery-state";
import {
  buildSharedContributionRowFields,
  projectCurrentReceiptFields,
} from "../../contribution-shared/row-contract";
import type {
  BuildSharedContributionRowFieldsInput,
  SharedContributionCorrectionInput,
  SharedContributionDonationInput,
  SharedContributionDonorInput,
} from "../../contribution-shared/row-contract";

import type { PersonPostedGift } from "./giving-record";
import type { CorrectionApprovalPolicy } from "../../contribution-operations/approval-policy";
import type { StaffReceiptDeliveryAnswer } from "../../contribution-shared/receipt-delivery-state";
import type {
  ContributionDesignationSet,
  CrmGiftHistoryRow,
  SharedContributionDispute,
} from "@asym/database/types";

export interface BuildCrmGiftHistoryRowInput {
  donation: SharedContributionDonationInput & { status: string | null };
  donor: SharedContributionDonorInput | null;
  fund: { id: string; name: string | null } | null;
  missionary: { id: string; display_name: string | null } | null;
  stagedGift:
    | (BuildSharedContributionRowFieldsInput["stagedGift"] & {
        twenty_record_id?: string | null;
        paid_at?: string | null;
      })
    | null;
  corrections?: SharedContributionCorrectionInput[];
  designationSet?: ContributionDesignationSet;
  /** Provider linkage drives refund availability (never exposed raw). */
  provider?: {
    stripePaymentIntentId: string | null;
    stripeChargeId: string | null;
  };
  /**
   * Refund classification and availability basis (#265). The refundable basis is the ORIGINAL
   * donation amount (what the provider charged) — never the adjusted
   * effective amount — matching the contribution detail read model and the
   * refund adapter. Callers that feed effective-adjusted values into
   * `donation.amount` (like the CRM detail service) MUST provide this;
   * when omitted, the donation amount input is used as-is.
   */
  refundBasis?: {
    originalAmountCents: number;
  };
  /** Viewer capabilities filter which operations surface inline (#270). */
  viewerCapabilities?: string[];
  approvalPolicy?: CorrectionApprovalPolicy | null;
  currentReceipt?: StaffReceiptDeliveryAnswer;
  isLineBasedGift?: boolean;
  isPostedLineBasedGift?: boolean;
  pledgeLinked?: boolean;
  dispute?: SharedContributionDispute;
}

/**
 * Adapter that maps CRM gift-history data onto the shared contribution row
 * contract (ADR-CD-032). Overlapping CRM/Hub fields are copied from the shared
 * derivation; only CRM-only workflow context is computed here.
 */
export function buildCrmGiftHistoryRow(
  input: BuildCrmGiftHistoryRowInput,
): CrmGiftHistoryRow {
  const { donation, donor, fund, missionary, stagedGift } = input;

  const canViewProviderIdentifiers = (input.viewerCapabilities ?? []).includes(
    "contributions.use_provider_actions",
  );

  const staged = buildSharedContributionRowFields({
    donation,
    donor,
    profile: null,
    fund,
    missionary,
    stagedGift: stagedGift
      ? {
          id: stagedGift.id,
          status: stagedGift.status,
          receipt_status: stagedGift.receipt_status,
          crm_post_status: stagedGift.crm_post_status,
          gift_date: stagedGift.gift_date,
        }
      : null,
    corrections: input.corrections,
    designationSet: input.designationSet,
    refundBasis: input.refundBasis,
    amountNetOfRefunds: input.isPostedLineBasedGift,
    pledgeLinked: input.pledgeLinked,
    isPosted: input.isPostedLineBasedGift,
    dispute: input.dispute,
  });

  const current = input.currentReceipt;
  const delivery = current?.delivery ?? null;

  const shared = current
    ? projectCurrentReceiptFields(staged, current.receiptStatus, delivery)
    : staged;

  const actionReceiptStatus =
    stagedGift &&
    delivery &&
    (delivery.factsVersion !== null || delivery.state === "withheld")
      ? receiptStatusForAction(shared, delivery)
      : stagedGift?.receipt_status;

  // Inline operations reuse the exact availability derivation contribution
  // detail uses, so blocked reasons and risk levels stay identical (#270).
  const availability = buildContributionActionAvailability({
    stagedGift: stagedGift
      ? {
          id: stagedGift.id,
          status: stagedGift.status,
          receiptStatus: actionReceiptStatus ?? null,
          giftDate: stagedGift.gift_date,
          paidAt: stagedGift.paid_at,
        }
      : null,
    donorId: donation.donor_id,
    paymentStatus: donation.status,
    isLineBasedGift: input.isLineBasedGift,
    isPostedLineBasedGift: input.isPostedLineBasedGift,
    refund: {
      // Original charged amount, not the effective (adjusted) amount, so the
      // CRM inline refund entry agrees with contribution detail and the
      // refund adapter after amount corrections (#265).
      amountCents: input.refundBasis?.originalAmountCents ?? shared.amountCents,
      refundedAmountCents: shared.refundedAmountCents,
      // Detail parity (#270): the detail read model treats either provider id
      // as refundable payment proof, so the CRM adapter must match or a
      // payment-intent-only gift shows different refund availability inline.
      hasProviderCharge: Boolean(
        input.provider?.stripeChargeId || input.provider?.stripePaymentIntentId,
      ),
    },
  });

  const inlineActions = buildInlineContributionActions({
    availability,
    providerPaymentIntentId: input.provider?.stripePaymentIntentId ?? null,
    providerChargeId: input.provider?.stripeChargeId ?? null,
    approvalPolicy: input.approvalPolicy,
    viewerCapabilities: input.viewerCapabilities ?? [],
    isLineBasedGift: input.isLineBasedGift,
    isPostedLineBasedGift: input.isPostedLineBasedGift,
  });

  return {
    shared,
    id: shared.donationId,
    donationId: shared.donationId,
    amountCents: shared.amountCents,
    currencyCode: shared.currencyCode,
    giftDate: shared.giftDate,
    paymentStatus: shared.paymentStatus,
    receiptStatus: shared.receiptStatus,
    crmPostStatus: shared.crmPostStatus,
    refundState: shared.refundState,
    correctionState: shared.correctionState,
    fundId: shared.designationSummary.fundId,
    fundName: shared.designationSummary.fundName,
    missionaryId: shared.designationSummary.missionaryId,
    missionaryName: shared.designationSummary.missionaryName,
    stagedGiftId: stagedGift?.id ?? null,
    twentyRecordId: canViewProviderIdentifiers
      ? (stagedGift?.twenty_record_id ?? null)
      : null,
    inlineActions,
    receiptLabel: sharedReceiptDisplay(
      shared,
      receiptDeliveryStateForViewer(delivery, false),
    ).label,
  };
}

export interface BuildCrmPostedGiftHistoryRowInput {
  gift: PersonPostedGift;
  donor: SharedContributionDonorInput;
  funds: Map<string, DesignationFundInput>;
  fundNames: Map<string, string | null>;
  missionaries: Map<string, string | null>;
}

export function buildCrmPostedGiftHistoryRow(
  input: BuildCrmPostedGiftHistoryRowInput,
): CrmGiftHistoryRow {
  const { gift } = input;
  const voided = gift.currentCents <= 0;
  const amountCents = voided ? gift.postedCents : gift.currentCents;
  const [firstLine] = gift.lines;
  const fundId = firstLine?.fund_id ?? null;
  const missionaryId = firstLine?.missionary_id ?? null;

  const donation: SharedContributionDonationInput = {
    id: gift.id,
    donor_id: input.donor.id,
    missionary_id: missionaryId,
    fund_id: fundId,
    amount: amountCents,
    currency: gift.currency,
    status: "completed",
    gift_date: gift.giftDate,
    refund_amount: 0,
    refunded_at: null,
    created_at: gift.postedAt,
    updated_at: gift.postedAt,
  };

  const designationSet =
    gift.lines.length > 1
      ? buildContributionDesignationSet({
          donation: {
            id: gift.id,
            amount: amountCents,
            currency: gift.currency,
            fund_id: fundId,
            missionary_id: missionaryId,
          },
          effectiveAmountCents: gift.currentCents,
          allocations: gift.lines.map((line, index) => ({
            id: `${gift.id}:${index + 1}`,
            line_number: index + 1,
            amount: Math.max(0, line.effective_amount_cents),
            fund_id: line.fund_id,
            missionary_id: line.missionary_id,
            memo: null,
            is_fee_cover: false,
          })),
          funds: input.funds,
          missionaries: input.missionaries,
        })
      : undefined;

  const built = buildSharedContributionRowFields({
    donation,
    donor: input.donor,
    profile: null,
    fund: fundId
      ? { id: fundId, name: input.fundNames.get(fundId) ?? null }
      : null,
    missionary: missionaryId
      ? {
          id: missionaryId,
          display_name: input.missionaries.get(missionaryId) ?? null,
        }
      : null,
    stagedGift: null,
    designationSet,
    amountNetOfRefunds: true,
  });

  const shared = voided
    ? { ...built, paymentStatus: "reversed" as const }
    : built;

  if (gift.recordedOutsideAsym) {
    shared.receiptStatus = "not_sent";
    shared.receiptSuppressed = true;
  }

  const row: CrmGiftHistoryRow = {
    shared,
    id: shared.donationId,
    donationId: shared.donationId,
    amountCents: shared.amountCents,
    currencyCode: shared.currencyCode,
    giftDate: shared.giftDate,
    paymentStatus: shared.paymentStatus,
    receiptStatus: shared.receiptStatus,
    crmPostStatus: shared.crmPostStatus,
    refundState: shared.refundState,
    correctionState: shared.correctionState,
    fundId: shared.designationSummary.fundId,
    fundName: shared.designationSummary.fundName,
    missionaryId: shared.designationSummary.missionaryId,
    missionaryName: shared.designationSummary.missionaryName,
    stagedGiftId: null,
    twentyRecordId: null,
    inlineActions: { nextBestActionType: null, entries: [] },
    postedOnly: true,
  };

  if (gift.recordedOutsideAsym) {
    row.recordedOutsideAsym = true;
  }

  if (voided) {
    row.voided = true;
  }

  return row;
}
