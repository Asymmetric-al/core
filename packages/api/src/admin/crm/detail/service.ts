import { custodyImagePath } from "@asym/database/media-address";
import { z } from "zod";

import {
  buildCrmCommunicationTimeline,
  loadCrmCommunications,
} from "./communication-timeline";
import {
  buildCrmGiftHistoryRow,
  buildCrmPostedGiftHistoryRow,
} from "./gift-history";
import { loadCrmPersonRecord, loadRecordParty } from "./person-record";
import type { CrmPersonDonation, CrmPersonRecord } from "./person-record";
import { ApiHttpError, toApiHttpError } from "../../../shared/http-errors";
import { isText } from "../../../shared/json-coerce";
import { resolveCorrectionApprovalPolicy } from "../../contribution-operations/approval-policy";
import {
  resolveSharedDesignationLabel,
  SHARED_NO_FUND_LABEL,
  SHARED_UNNAMED_FUND_NAME,
} from "../../contribution-shared/fund-display";
import { summarizeSharedGiftDisputes } from "../../contribution-shared/gift-disputes";
import { sharedGiftStatus } from "../../contribution-shared/gift-state";
import type { SharedGiftStatus } from "../../contribution-shared/gift-state";
import { parseStaffPostedContributionRows } from "../../contribution-shared/posted-rows";
import { loadStaffReceiptDeliveryStates } from "../../contribution-shared/receipt-delivery-state";
import {
  assembleSharedContributionEffectiveState,
  assembleSharedContributionRowInputs,
  lineBasedDonationIds,
  postedLineBasedDonationIds,
} from "../../contribution-shared/row-inputs";

import type { PortalAssignment } from "../../../projection/portal";
import type { RequestSessionClient } from "../../../shared/request-session-client";
import type {
  CrmDonorDetailResponse,
  SharedContributionRefundState,
} from "@asym/database/types";

const GIFT_HISTORY_LIMIT = 100;
const TIMELINE_ACTIVITY_LIMIT = 50;
const DUPLICATE_WARNING_LIMIT = 10;

const crmNoteContent = z.object({
  title: z.string(),
  body: z.string(),
  author: z.string().optional(),
});

function readTimelineNote(row: {
  title: string | null;
  type: string | null;
  description: string | null;
}) {
  if (
    row.title !== null ||
    (row.type !== "crm_note" && row.type !== "crm_note_restricted")
  ) {
    return null;
  }

  try {
    const content = crmNoteContent.parse(JSON.parse(row.description ?? ""));

    return {
      ...content,
      visibility:
        row.type === "crm_note_restricted"
          ? ("restricted" as const)
          : ("standard" as const),
    };
  } catch {
    throw new ApiHttpError(500, "Failed to read CRM note.");
  }
}

const duplicateDonorRefSchema = z
  .object({
    id: z.string(),
    name: z
      .string()
      .nullable()
      .optional()
      .transform((value) => value ?? null),
    organization: z
      .string()
      .nullable()
      .optional()
      .transform((value) => value ?? null),
  })
  .nullable()
  .optional()
  .transform((value) => value ?? null);

const duplicateCandidateRowSchema = z.object({
  id: z.string(),
  existing: duplicateDonorRefSchema,
  incoming: duplicateDonorRefSchema,
});

const duplicateCandidateRowsSchema = z.array(duplicateCandidateRowSchema);

function assertNoError(
  error: { message?: string } | null,
  fallback: string,
): void {
  if (error) {
    throw toApiHttpError(error, error.message ?? fallback);
  }
}

function giftTimelineTitle(
  status: SharedGiftStatus,
  refundState: SharedContributionRefundState,
): string {
  switch (status) {
    case "needs_review": {
      return "Gift waiting for review";
    }

    case "ready_to_post": {
      return "Gift ready to post";
    }

    case "completed": {
      return refundState === "partial_refund"
        ? "Gift received, partly refunded"
        : "Gift received";
    }

    case "refunded": {
      return "Gift refunded";
    }

    case "reversed": {
      return "Gift reversed";
    }

    case "failed": {
      return "Gift failed";
    }

    case "pending": {
      return "Gift pending";
    }

    default: {
      return "Gift pending";
    }
  }
}

function optionalCents(
  value: number | string | null | undefined,
): number | null {
  if (
    value === null ||
    value === undefined ||
    (isText(value) && !value.trim())
  ) {
    return null;
  }

  const numberValue = Number(value);

  return Number.isFinite(numberValue) ? Math.round(numberValue) : null;
}

function toCents(value: number | string | null | undefined): number {
  return optionalCents(value) ?? 0;
}

function previewNotes(notes: string | null): string | null {
  if (!notes?.trim()) {
    return null;
  }

  const trimmed = notes.trim().replaceAll(/\s+/g, " ");

  return trimmed.length <= 160 ? trimmed : `${trimmed.slice(0, 157)}...`;
}

function getLabel(
  map: Map<string, string | null>,
  id: string | null,
  fallback: string,
) {
  return id ? (map.get(id) ?? fallback) : fallback;
}

function getFundLabel(
  fundsById: Map<string, string | null>,
  fundId: string | null,
) {
  return fundId
    ? (fundsById.get(fundId) ?? SHARED_UNNAMED_FUND_NAME)
    : SHARED_NO_FUND_LABEL;
}

function sumCents(
  rows: readonly (readonly [id: string | null, cents: number])[],
): Map<string | null, number> {
  const sums = new Map<string | null, number>();

  for (const [id, cents] of rows) {
    sums.set(id, (sums.get(id) ?? 0) + cents);
  }

  return sums;
}

function buildSupportSummary(input: {
  record: CrmPersonRecord;
  fundsById: Map<string, string | null>;
  missionariesById: Map<string, string | null>;
}): CrmDonorDetailResponse["support"] {
  const { commitments, last_gift_on: lastGiftOn } = input.record;

  const givingByCurrency = input.record.by_currency.map((row) => ({
    currencyCode: row.currency?.toUpperCase() ?? null,
    lifetimeCents: row.lifetime_cents,
    unlistedCents: row.unlisted_cents,
  }));

  const unlisted = givingByCurrency.filter((row) => row.unlistedCents > 0);

  const fundCents = sumCents(
    input.record.by_fund.map((row) => [row.fund_id, row.cents]),
  );

  const workerCents = sumCents(
    input.record.by_worker.map((row) => [row.missionary_id, row.cents]),
  );

  return {
    activeRecurringCommitments: commitments.active,
    atRiskCommitments: commitments.at_risk,
    byFund: [...fundCents].map(([fundId, amountCents]) => ({
      amountCents,
      fundId,
      fundName: getFundLabel(input.fundsById, fundId),
    })),
    byMissionary: [...workerCents].map(([missionaryId, amountCents]) => ({
      amountCents,
      missionaryId,
      missionaryName: getLabel(
        input.missionariesById,
        missionaryId,
        "Unassigned missionary",
      ),
    })),
    givingByCurrency,
    lapsedCommitments: commitments.lapsed,
    lastGiftAt: lastGiftOn ? `${lastGiftOn}T00:00:00.000Z` : null,
    lifetimeGivingCents: givingByCurrency.reduce(
      (total, row) => total + row.lifetimeCents,
      0,
    ),
    unlistedGivingCents: unlisted.every((row) => row.currencyCode === "USD")
      ? unlisted.reduce((total, row) => total + row.unlistedCents, 0)
      : 0,
  };
}

function giftRowInputs(record: CrmPersonRecord) {
  const { donations } = record;

  const postedRowsByDonationId = parseStaffPostedContributionRows(
    postedLineBasedDonationIds({
      donations,
      stagedGifts: record.staged_gifts,
      postedDonationIds: new Set(
        record.gifts.flatMap((gift) =>
          gift.donation_id !== null && gift.is_posted ? [gift.donation_id] : [],
        ),
      ),
    }),
    record.posted_rows,
  );

  return assembleSharedContributionRowInputs({
    donations,
    stagedGifts: record.staged_gifts,
    allocations: record.allocations,
    state: assembleSharedContributionEffectiveState({
      donations,
      corrections: record.corrections,
      correctionRequests: record.correction_requests,
      adjustments: record.adjustments,
      postedRowsByDonationId,
    }),
    funds: record.funds,
    missionaryLabelsById: new Map(
      record.workers.map((worker) => [worker.id, worker.name]),
    ),
    postedRowsByDonationId,
  });
}

export async function getAdminCrmDonorDetail(input: {
  sessionClient: RequestSessionClient;
  tenantId: string;
  assignment: PortalAssignment;
  donorId: string;
  /** The staff row the request acts under carries the flag (AL-2675). */
  isTenantAdministrator: boolean;
  crmWritesEnabled?: boolean;
  /** Filters which contribution operations surface inline on gift rows (#270). */
  viewerCapabilities?: string[];
}): Promise<CrmDonorDetailResponse> {
  const [record, activityResult, duplicateResult, loaded, link] =
    await Promise.all([
      loadCrmPersonRecord(
        input.sessionClient,
        input.donorId,
        GIFT_HISTORY_LIMIT,
      ),
      input.sessionClient
        .rpc("staff_donor_activities", {
          p_donor_id: input.donorId,
          p_limit: TIMELINE_ACTIVITY_LIMIT + 1,
        })
        .select("id, type, title, description, amount, date, created_at")
        .order("date", { ascending: false })
        .order("id", { ascending: true })
        .order("title", { ascending: true, nullsFirst: true })
        .setHeader("x-asym-crm-notes", "1"),
      input.sessionClient
        .from("donor_merge_candidates")
        .select(
          "id, existing:donors!donor_merge_candidates_existing_donor_same_tenant_fk(id,name,organization), incoming:donors!donor_merge_candidates_incoming_donor_same_tenant_fk(id,name,organization)",
        )
        .eq("tenant_id", input.tenantId)
        .eq("status", "open")
        .not("incoming_donor_id", "is", null)
        .or(
          `existing_donor_id.eq.${input.donorId},incoming_donor_id.eq.${input.donorId}`,
        )
        .order("id")
        .limit(DUPLICATE_WARNING_LIMIT + 1),
      loadCrmCommunications(input),
      input.sessionClient
        .from("donors")
        .select("party_id")
        .eq("tenant_id", input.tenantId)
        .eq("id", input.donorId)
        .maybeSingle(),
    ]);

  if (!record) {
    throw new ApiHttpError(404, "CRM donor record not found.");
  }

  assertNoError(activityResult.error, "Failed to load donor activities.");
  assertNoError(duplicateResult.error, "Failed to load duplicate warnings.");
  assertNoError(link.error, "Failed to load the CRM party.");

  if (!link.data || record.donor.id !== input.donorId.toLowerCase()) {
    throw new ApiHttpError(404, "CRM donor record not found.");
  }

  const { donor, donations, staged_gifts: stagedGifts } = record;
  const messages = buildCrmCommunicationTimeline({ ...input, loaded });

  const [party, receiptStates] = await Promise.all([
    loadRecordParty(
      input.sessionClient,
      input.tenantId,
      link.data.party_id,
      donor.id,
    ),
    loadStaffReceiptDeliveryStates(
      input.sessionClient,
      donations.map((donation) => donation.id),
    ),
  ]);

  if (!party) {
    throw new ApiHttpError(404, "CRM donor record not found.");
  }

  const named = party.donor_id === donor.id;
  const activityRows = named ? (activityResult.data ?? []) : [];

  const timelineActivityTruncated =
    activityRows.length > TIMELINE_ACTIVITY_LIMIT;

  const duplicateRows = duplicateResult.data ?? [];

  const duplicateWarningsTruncated =
    duplicateRows.length > DUPLICATE_WARNING_LIMIT;

  const sharedInputs = giftRowInputs(record);

  const {
    correctionsByDonationId,
    effectiveByDonationId,
    designationSetByDonationId,
    fundsById: designationFundsById,
    fundNamesById: fundsById,
    missionaryLabelsById: missionariesById,
  } = sharedInputs;

  const lineBasedIds = new Set(lineBasedDonationIds(donations));

  const disputes = summarizeSharedGiftDisputes(
    record.disputes.filter((dispute) => lineBasedIds.has(dispute.donation_id)),
  );

  const approvalPolicy = resolveCorrectionApprovalPolicy(
    record.approval_policy,
  );

  const ownerKey = donor.ministry_assignment_id;

  const ownerAssignmentId =
    ownerKey && missionariesById.has(ownerKey) ? ownerKey : null;

  const donationsById = new Map(
    donations.map((donation) => [donation.id, donation]),
  );

  const stagedByDonationId = new Map(
    stagedGifts.map((gift) => [gift.donation_id, gift]),
  );

  const giftDonor = {
    id: donor.id,
    name: party.display_name,
    email: party.email,
  };

  const importedRowsById =
    record.imported_rows &&
    parseStaffPostedContributionRows(
      record.gifts.flatMap((gift) =>
        gift.donation_id === null ? [gift.id] : [],
      ),
      record.imported_rows,
    );

  const buildIntakeRow = (donation: CrmPersonDonation) => {
    const stagedGift = stagedByDonationId.get(donation.id) ?? null;
    const effectiveResult = effectiveByDonationId.get(donation.id);

    const effective = effectiveResult?.effective ?? {
      amountCents: toCents(donation.amount),
      fundId: donation.fund_id,
      missionaryId: donation.missionary_id,
      paymentStatus: donation.status ?? "pending",
    };

    return buildCrmGiftHistoryRow({
      designationSet: designationSetByDonationId.get(donation.id),
      donation: {
        id: donation.id,
        donor_id: donation.donor_id,
        missionary_id: effective.missionaryId,
        fund_id: effective.fundId,
        amount: effective.amountCents,
        currency: donation.currency ?? "usd",
        status: effective.paymentStatus,
        gift_date: donation.gift_date,
        refund_amount: toCents(donation.refund_amount),
        refunded_at: donation.refunded_at,
        created_at: donation.created_at ?? "",
        updated_at: donation.updated_at ?? donation.created_at ?? "",
        is_recurring: donation.is_recurring,
        recurring_interval: donation.recurring_interval,
        pledge_id: donation.pledge_id,
        intake_format: donation.intake_format,
      },
      donor: giftDonor,
      fund: effective.fundId
        ? {
            id: effective.fundId,
            name: fundsById.get(effective.fundId) ?? null,
          }
        : null,
      missionary: effective.missionaryId
        ? {
            id: effective.missionaryId,
            display_name: missionariesById.get(effective.missionaryId) ?? null,
          }
        : null,
      stagedGift: stagedGift
        ? {
            id: stagedGift.id,
            status: stagedGift.status,
            receipt_status: stagedGift.receipt_status,
            crm_post_status: stagedGift.crm_post_status,
            twenty_record_id: stagedGift.twenty_record_id,
            gift_date: stagedGift.gift_date,
            paid_at: stagedGift.paid_at,
          }
        : null,
      corrections: correctionsByDonationId.get(donation.id),
      hasProviderCharge: donation.has_provider_charge,
      // The donation input above carries EFFECTIVE values for display; the
      // refund basis must stay the raw original charged amount (#265).
      refundBasis: {
        originalAmountCents: toCents(donation.amount),
        correctionCents: sharedInputs.correctionCentsByDonationId.get(
          donation.id,
        ),
      },
      viewerCapabilities: input.viewerCapabilities ?? [],
      approvalPolicy,
      currentReceipt: receiptStates.get(donation.id),
      dispute: disputes.get(donation.id),
      isLineBasedGift: donation.intake_format === "line_based",
      isPostedLineBasedGift:
        sharedInputs.postedDonationIds.has(donation.id) ||
        (donation.intake_format === "line_based" &&
          stagedGift?.status === "posted"),
    });
  };

  const giftHistory = record.gifts.map((gift) => {
    if (gift.donation_id === null) {
      return buildCrmPostedGiftHistoryRow({
        gift,
        posted: importedRowsById?.get(gift.id),
        donor: giftDonor,
        funds: designationFundsById,
        missionaries: missionariesById,
      });
    }

    const donation = donationsById.get(gift.donation_id);

    if (!donation) {
      throw new ApiHttpError(500, "A gift's intake row is missing.");
    }

    return buildIntakeRow(donation);
  });

  const timeline = [
    ...giftHistory.map((gift) => {
      const status =
        gift.shared.refundState === "refunded"
          ? ("refunded" as const)
          : sharedGiftStatus(gift.shared);

      const paymentStatus =
        status === "needs_review" || status === "ready_to_post"
          ? ("pending" as const)
          : status;

      return {
        amountCents: gift.amountCents,
        currencyCode: gift.currencyCode,
        description: resolveSharedDesignationLabel(
          gift.shared.designationSummary,
        ),
        id: `gift:${gift.id}`,
        kind: "gift" as const,
        occurredAt: gift.shared.giftDate,
        dateKind:
          gift.shared.giftDatePending && gift.shared.giftDate
            ? ("started" as const)
            : undefined,
        paymentStatus,
        source: "platform" as const,
        title: giftTimelineTitle(status, gift.shared.refundState),
        visibility: "standard" as const,
      };
    }),
    ...activityRows.slice(0, TIMELINE_ACTIVITY_LIMIT).map((activity) => {
      const note = readTimelineNote(activity);

      return {
        authorName: note?.author,
        amountCents: note ? null : optionalCents(activity.amount),
        currencyCode: null,
        paymentStatus: null,
        description: note?.body ?? activity.description,
        id: `${note ? "note" : "activity"}:${activity.id}`,
        kind: note ? ("note" as const) : ("activity" as const),
        occurredAt:
          activity.date ?? activity.created_at ?? new Date(0).toISOString(),
        source: "platform" as const,
        title:
          note?.title ?? activity.title ?? activity.type ?? "Donor activity",
        visibility: note?.visibility ?? ("standard" as const),
      };
    }),
    ...messages.entries,
  ].sort(
    (left, right) =>
      new Date(right.occurredAt || 0).getTime() -
      new Date(left.occurredAt || 0).getTime(),
  );

  const parsedDuplicates =
    duplicateCandidateRowsSchema.safeParse(duplicateRows);

  if (!parsedDuplicates.success) {
    throw new ApiHttpError(500, "Failed to load duplicate warnings.");
  }

  const duplicateWarnings = parsedDuplicates.data.flatMap((candidate) => {
    const other =
      candidate.existing?.id === donor.id
        ? candidate.incoming
        : candidate.existing;

    if (!other) {
      return [];
    }

    const label = other.name || other.organization || "Unnamed donor";

    return [
      {
        id: candidate.id,
        candidateId: other.id,
        candidateLabel: label,
        confidence: null,
        score: null,
        reason: `Possible duplicate of ${label}`,
      },
    ];
  });

  return {
    donor: {
      avatarUrl:
        named && donor.avatar_url && !custodyImagePath(donor.avatar_url)
          ? donor.avatar_url
          : null,
      createdAt: donor.created_at,
      email: party.email,
      id: donor.id,
      location: party.location,
      missionaryName: ownerAssignmentId
        ? (missionariesById.get(ownerAssignmentId) ?? null)
        : null,
      ownerAssignmentId,
      name: party.display_name,
      notesPreview: named ? previewNotes(donor.notes) : null,
      kind: party.party_kind,
      orgType: party.org_type,
      primaryOrganization: party.primaryOrganization,
      phone: party.phone,
      profileId: named ? donor.profile_id : null,
      status: donor.status,
      tags: party.tags ?? [],
      title: named ? donor.title : null,
      updatedAt: donor.updated_at,
    },
    duplicateWarnings: duplicateWarnings.slice(0, DUPLICATE_WARNING_LIMIT),
    duplicateWarningsTruncated,
    giftHistory,
    giftHistoryTruncated: record.gifts_truncated,
    privacy: {
      missionaryContactDataExposed: false,
      restrictedNotesVisible: input.isTenantAdministrator,
      roleGate: input.isTenantAdministrator ? "admin" : "staff",
    },
    reconciliation: {
      crmWriteMode: input.crmWritesEnabled === false ? "disabled" : "enabled",
      platformPaymentTruth: true,
    },
    support: buildSupportSummary({ record, fundsById, missionariesById }),
    timeline,
    timelineActivityTruncated,
    timelineCommunicationTruncated: messages.truncated,
  };
}
