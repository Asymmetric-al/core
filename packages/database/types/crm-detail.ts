import type { PartyListRow } from "./crm-parties";
import type {
  SharedContributionCorrectionState,
  SharedContributionPaymentStatus,
  SharedContributionReceiptStatus,
  SharedContributionRefundState,
  SharedContributionRowFields,
} from "./contribution-shared";

export type CrmTimelineEntryKind =
  | "gift"
  | "receipt"
  | "note"
  | "task"
  | "activity"
  | "support"
  | "communication";

/**
 * Contribution operations that can be surfaced inline from CRM gift rows.
 * Inline operations are alternate UI affordances over the same shared
 * operation contracts as contribution detail, never separate business logic.
 */
export type CrmGiftInlineActionType =
  | "approve_staged_gift"
  | "resend_receipt"
  | "refund"
  | "amount_correction"
  | "fund_correction";

export interface CrmGiftInlineActionEntry {
  actionType: CrmGiftInlineActionType;
  available: boolean;
  blockedReason: string | null;
  nextStep: string | null;
  riskLevel: "low" | "medium" | "high";
}

export interface CrmGiftInlineActions {
  /**
   * Server-computed single next-best action for the row. Only low-risk
   * workflow actions are ever promoted; high-risk operations stay behind the
   * grouped menu. Null when nothing is actionable for this viewer.
   */
  nextBestActionType: CrmGiftInlineActionType | null;
  /** Capability-filtered entries; blocked ones keep their server reasons. */
  entries: CrmGiftInlineActionEntry[];
}

export interface CrmGiftHistoryRow {
  /**
   * Shared contribution row contract fields (ADR-CD-032 display parity).
   * Populated by the CRM/detail service for every gift-history row.
   */
  shared: SharedContributionRowFields;
  id: string;
  donationId: string;
  stagedGiftId: string | null;
  amountCents: number;
  currencyCode: string;
  giftDate: string | null;
  paymentStatus: string | null;
  receiptStatus: string | null;
  crmPostStatus: string | null;
  refundState?: SharedContributionRefundState;
  correctionState?: SharedContributionCorrectionState;
  twentyRecordId: string | null;
  fundId: string | null;
  fundName: string | null;
  missionaryId: string | null;
  missionaryName: string | null;
  /** Inline operation parity with contribution detail (issue #270). */
  inlineActions?: CrmGiftInlineActions;
  postedOnly?: true;
  isAnonymous?: boolean;
  recordedOutsideAsym?: true;
  voided?: true;
  receiptLabel?: string;
  receiptDisplayStatus?: SharedContributionReceiptStatus;
}

export interface CrmTimelineEntry {
  id: string;
  kind: CrmTimelineEntryKind;
  occurredAt: string;
  dateKind?: "started";
  title: string;
  description: string | null;
  authorName?: string;
  amountCents: number | null;
  currencyCode: string | null;
  /** A gift's payment state; only "completed" is money received. Null otherwise. */
  paymentStatus: SharedContributionPaymentStatus | null;
  source: "platform" | "twenty" | "queued";
  visibility: "standard" | "restricted";
}

export interface CrmDuplicateWarning {
  id: string;
  candidateId: string | null;
  candidateLabel: string | null;
  confidence: string | null;
  score: number | null;
  reason: string;
}

export interface CrmSupportSummary {
  lifetimeGivingCents: number;
  unlistedGivingCents?: number;
  givingByCurrency?: {
    currencyCode: string | null;
    lifetimeCents: number;
    unlistedCents: number;
  }[];
  lastGiftAt: string | null;
  activeRecurringCommitments: number;
  lapsedCommitments: number;
  atRiskCommitments: number;
  byFund: {
    fundId: string | null;
    fundName: string;
    amountCents: number;
  }[];
  byMissionary: {
    missionaryId: string | null;
    missionaryName: string;
    amountCents: number;
  }[];
}

export interface CrmDonorDetailResponse {
  donor: {
    id: string;
    name: string | null;
    title: string | null;
    email: string | null;
    phone: string | null;
    kind: PartyListRow["kind"];
    orgType: PartyListRow["orgType"];
    primaryOrganization: string | null;
    location: string | null;
    status: string | null;
    hasLogin: boolean;
    detailsWithheld: boolean;
    profileId: string | null;
    /** The owner's name when the organization can supply it. */
    missionaryName?: string | null;
    /** The worker key from `donors.ministry_assignment_id` when visible in this organization. */
    ownerAssignmentId?: string | null;
    notesPreview: string | null;
    tags: string[];
    avatarUrl: string | null;
    createdAt: string | null;
    updatedAt: string | null;
  };
  giftHistory: CrmGiftHistoryRow[];
  giftHistoryTruncated: boolean;
  timeline: CrmTimelineEntry[];
  timelineActivityTruncated: boolean;
  timelineCommunicationTruncated: boolean;
  duplicateWarnings: CrmDuplicateWarning[];
  duplicateWarningsTruncated?: boolean;
  support: CrmSupportSummary;
  privacy: {
    roleGate: "staff" | "admin";
    restrictedNotesVisible: boolean;
    missionaryContactDataExposed: false;
  };
  reconciliation: {
    crmWriteMode: "disabled" | "enabled";
    platformPaymentTruth: true;
  };
}
