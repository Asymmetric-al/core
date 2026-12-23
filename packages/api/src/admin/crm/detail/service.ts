import { custodyImagePath } from "@asym/database/media-address";
import { z } from "zod";

import {
  buildCrmGiftHistoryRow,
  buildCrmPostedGiftHistoryRow,
} from "./gift-history";
import { loadPersonGivingRecord } from "./giving-record";
import type { PersonGivingRecord, PersonPostedGift } from "./giving-record";
import { ApiHttpError, toApiHttpError } from "../../../shared/http-errors";
import { isText } from "../../../shared/json-coerce";
import { linkedLoginsByParty } from "../../../shared/queries";
import { loadCorrectionApprovalPolicy } from "../../contribution-operations/operations";
import {
  resolveSharedDesignationLabel,
  SHARED_NO_FUND_LABEL,
  SHARED_UNNAMED_FUND_NAME,
} from "../../contribution-shared/fund-display";
import { loadSharedGiftDisputes } from "../../contribution-shared/gift-disputes";
import { sharedGiftStatus } from "../../contribution-shared/gift-state";
import type { SharedGiftStatus } from "../../contribution-shared/gift-state";
import { loadStaffReceiptDeliveryStates } from "../../contribution-shared/receipt-delivery-state";
import { loadSharedContributionRowInputs } from "../../contribution-shared/row-inputs";
import { loadCrmMissionaryLabels } from "../member-labels";

import type { RequestSessionClient } from "../../../shared/request-session-client";
import type {
  CrmDonorDetailResponse,
  SharedContributionRefundState,
} from "@asym/database/types";

const GIFT_HISTORY_LIMIT = 100;
const TIMELINE_ACTIVITY_LIMIT = 50;
const DONOR_PLEDGE_LIMIT = 50;

interface DonorRow {
  id: string;
  party_id: string | null;
  profile_id: string | null;
  ministry_assignment_id: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  avatar_url: string | null;
  location: string | null;
  organization: string | null;
  title: string | null;
  type: string | null;
  status: string | null;
  last_gift_date: string | null;
  tags: string[] | null;
  notes: string | null;
  created_at: string | null;
  updated_at: string | null;
}

interface DonationRow {
  id: string;
  donor_id: string | null;
  missionary_id: string | null;
  fund_id: string | null;
  amount: number | string | null;
  currency: string | null;
  status: string | null;
  intake_format?: string | null;
  is_recurring: boolean | null;
  recurring_interval: string | null;
  pledge_linked: boolean;
  donation_type: string | null;
  gift_date: string | null;
  refund_amount: number | string | null;
  refunded_at: string | null;
  stripe_payment_intent_id: string | null;
  stripe_charge_id: string | null;
  created_at: string | null;
  updated_at: string | null;
}

interface DonationCrmLinkRow {
  id: string;
  donation_id: string | null;
  staged_gift_id: string | null;
  link_status: string | null;
  twenty_record_id: string | null;
}

interface PledgeRow {
  id: string;
  amount: number | string | null;
  frequency: string | null;
  status: string | null;
  missionary_id: string | null;
  fund_id: string | null;
  next_payment_date: string | null;
  updated_at: string | null;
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

function mergeUniqueIds(ids: (string | null | undefined)[]): string[] {
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

type HistoryCandidate =
  | {
      kind: "posted";
      id: string;
      date: string;
      sequence: string;
      gift: PersonPostedGift;
    }
  | {
      kind: "intake";
      id: string;
      date: string;
      sequence: string;
      donation: DonationRow;
    };

async function loadUnpostedIntake(
  client: RequestSessionClient,
  donorId: string,
): Promise<DonationRow[]> {
  const { data, error } = await client
    .rpc("staff_donor_gifts", { p_donor_id: donorId })
    .select(
      "id, missionary_id, fund_id, amount, currency, status, intake_format, is_recurring, recurring_interval, donation_type, gift_date, refund_amount, refunded_at, stripe_payment_intent_id, stripe_charge_id, created_at, updated_at, pledge_linked",
    )
    .eq("is_posted", false)
    .order("gift_date", { ascending: false })
    .order("created_at", { ascending: false, nullsFirst: false })
    .order("id", { ascending: false })
    .limit(GIFT_HISTORY_LIMIT + 1);

  assertNoError(error, "Failed to load donor gifts.");

  return (data ?? []).map((gift) => ({ ...gift, donor_id: donorId }));
}

async function loadIntakeOfPostedGifts(
  client: RequestSessionClient,
  tenantId: string,
  donorId: string,
  donationIds: string[],
): Promise<DonationRow[]> {
  if (donationIds.length === 0) {
    return [];
  }

  const [gifts, givers] = await Promise.all([
    client
      .from("donations")
      .select(
        "id, missionary_id, fund_id, amount, currency, status, intake_format, is_recurring, recurring_interval, donation_type, gift_date, refund_amount, refunded_at, stripe_payment_intent_id, stripe_charge_id, created_at, updated_at",
      )
      .eq("tenant_id", tenantId)
      .in("id", donationIds),
    client
      .rpc("staff_contribution_list", { p_donation_ids: donationIds })
      .select("id, donor_id, pledge_linked"),
  ]);

  assertNoError(gifts.error, "Failed to load donor gifts.");
  assertNoError(givers.error, "Failed to load donor gifts.");

  const giverByGift = new Map(
    (givers.data ?? []).map((giver) => [giver.id, giver]),
  );

  return (gifts.data ?? []).map((gift) => {
    const giver = giverByGift.get(gift.id);

    return {
      ...gift,
      donor_id: giver?.donor_id ?? donorId,
      pledge_linked: giver?.pledge_linked ?? false,
    };
  });
}

async function loadDonorPledges(
  client: RequestSessionClient,
  tenantId: string,
  donorId: string,
): Promise<PledgeRow[]> {
  const givers = await client
    .rpc("staff_pledge_givers", { p_donor_id: donorId })
    .select("pledge_id, updated_at")
    .order("updated_at", { ascending: false })
    .limit(DONOR_PLEDGE_LIMIT);

  assertNoError(givers.error, "Failed to load donor commitments.");
  const pledgeIds = (givers.data ?? []).map((giver) => giver.pledge_id);

  if (pledgeIds.length === 0) {
    return [];
  }

  const pledges = await client
    .from("donor_pledges")
    .select(
      "id, amount, frequency, status, missionary_id, fund_id, next_payment_date, updated_at",
    )
    .eq("tenant_id", tenantId)
    .in("id", pledgeIds)
    .order("updated_at", { ascending: false });

  assertNoError(pledges.error, "Failed to load donor commitments.");

  return pledges.data ?? [];
}

function dayOf(value: string | null | undefined): string {
  return (value ?? "").slice(0, 10);
}

function compareCandidates(left: HistoryCandidate, right: HistoryCandidate) {
  if (left.date !== right.date) {
    return left.date < right.date ? 1 : -1;
  }

  if (left.sequence !== right.sequence) {
    return left.sequence < right.sequence ? 1 : -1;
  }

  if (left.id === right.id) {
    return 0;
  }

  return left.id < right.id ? 1 : -1;
}

function buildSupportSummary(input: {
  donor: DonorRow;
  giving: PersonGivingRecord;
  listedPostedGiftIds: ReadonlySet<string>;
  listedDonationIds: ReadonlySet<string>;
  fundsById: Map<string, string | null>;
  missionariesById: Map<string, string | null>;
  pledges: PledgeRow[];
}): CrmDonorDetailResponse["support"] {
  const byFund = new Map<string, { label: string; amountCents: number }>();

  const byMissionary = new Map<
    string,
    { label: string; amountCents: number }
  >();

  let lifetimeGivingCents = 0;
  let unlistedGivingCents = 0;
  let unlistedHasNonUsd = false;

  for (const gift of input.giving.legacyGifts) {
    lifetimeGivingCents += gift.netCents;

    if (!input.listedDonationIds.has(gift.id)) {
      if (gift.currency === "usd") {
        unlistedGivingCents += gift.netCents;
      } else {
        unlistedHasNonUsd = true;
      }
    }

    for (const line of gift.lines) {
      const fundKey = line.fundId ?? "unassigned";

      const fund = byFund.get(fundKey) ?? {
        amountCents: 0,
        label: getFundLabel(input.fundsById, line.fundId),
      };

      fund.amountCents += line.amountCents;
      byFund.set(fundKey, fund);

      const missionaryKey = line.missionaryId ?? "unassigned";

      const missionary = byMissionary.get(missionaryKey) ?? {
        amountCents: 0,
        label: getLabel(
          input.missionariesById,
          line.missionaryId,
          "Unassigned missionary",
        ),
      };

      missionary.amountCents += line.amountCents;
      byMissionary.set(missionaryKey, missionary);
    }
  }

  let latestPostedGiftDate: string | null = null;

  for (const gift of input.giving.postedGifts) {
    lifetimeGivingCents += gift.currentCents;

    if (!input.listedPostedGiftIds.has(gift.id)) {
      if ((gift.currency || "usd").toLowerCase() === "usd") {
        unlistedGivingCents += gift.currentCents;
      } else {
        unlistedHasNonUsd = true;
      }
    }
  }

  for (const line of input.giving.postedGifts.flatMap((gift) => gift.lines)) {
    const amountCents = Math.max(0, line.effective_amount_cents);

    if (amountCents <= 0) {
      continue;
    }

    if (
      line.gift_date &&
      (!latestPostedGiftDate || line.gift_date > latestPostedGiftDate)
    ) {
      latestPostedGiftDate = line.gift_date;
    }

    if (line.fund_id || !line.missionary_id) {
      const fundKey = line.fund_id ?? "unassigned";

      const fund = byFund.get(fundKey) ?? {
        amountCents: 0,
        label: getFundLabel(input.fundsById, line.fund_id),
      };

      fund.amountCents += amountCents;
      byFund.set(fundKey, fund);
    }

    if (line.missionary_id) {
      const missionaryKey = line.missionary_id;

      const missionary = byMissionary.get(missionaryKey) ?? {
        amountCents: 0,
        label: getLabel(
          input.missionariesById,
          line.missionary_id,
          "Unassigned missionary",
        ),
      };

      missionary.amountCents += amountCents;
      byMissionary.set(missionaryKey, missionary);
    }
  }

  const activeRecurringCommitments = input.pledges.filter(
    (pledge) => pledge.status === "active",
  ).length;

  const lapsedCommitments = input.pledges.filter(
    (pledge) => pledge.status === "lapsed" || pledge.status === "cancelled",
  ).length;

  const now = Date.now();

  const atRiskCommitments = input.pledges.filter((pledge) => {
    if (pledge.status !== "active" || !pledge.next_payment_date) {
      return false;
    }

    const nextPaymentAt = new Date(pledge.next_payment_date).getTime();

    return Number.isFinite(nextPaymentAt) && nextPaymentAt < now;
  }).length;

  let postedLastGiftAt: string | null = null;

  if (latestPostedGiftDate) {
    postedLastGiftAt = latestPostedGiftDate.includes("T")
      ? latestPostedGiftDate
      : `${latestPostedGiftDate}T00:00:00.000Z`;
  }

  const legacyLastGiftAt = input.donor.last_gift_date;
  let lastGiftAt = legacyLastGiftAt;

  if (postedLastGiftAt) {
    const legacyMs = legacyLastGiftAt
      ? Date.parse(legacyLastGiftAt)
      : Number.NaN;

    const postedMs = Date.parse(postedLastGiftAt);

    if (
      !Number.isFinite(legacyMs) ||
      (Number.isFinite(postedMs) && postedMs > legacyMs)
    ) {
      lastGiftAt = postedLastGiftAt;
    }
  }

  return {
    activeRecurringCommitments,
    atRiskCommitments,
    byFund: [...byFund.entries()].map(([fundId, row]) => ({
      amountCents: row.amountCents,
      fundId: fundId === "unassigned" ? null : fundId,
      fundName: row.label,
    })),
    byMissionary: [...byMissionary.entries()].map(([missionaryId, row]) => ({
      amountCents: row.amountCents,
      missionaryId: missionaryId === "unassigned" ? null : missionaryId,
      missionaryName: row.label,
    })),
    lapsedCommitments,
    lastGiftAt,
    lifetimeGivingCents,
    unlistedGivingCents: unlistedHasNonUsd ? 0 : unlistedGivingCents,
  };
}

export async function getAdminCrmDonorDetail(input: {
  sessionClient: RequestSessionClient;
  tenantId: string;
  donorId: string;
  /** The staff row the request acts under carries the flag (AL-2675). */
  isTenantAdministrator: boolean;
  crmWritesEnabled?: boolean;
  /** Filters which contribution operations surface inline on gift rows (#270). */
  viewerCapabilities?: string[];
}): Promise<CrmDonorDetailResponse> {
  const donorResult = await input.sessionClient
    .from("donors")
    .select(
      "id, party_id, ministry_assignment_id, name, email, phone, avatar_url, location, organization, title, type, status, last_gift_date, tags, notes, created_at, updated_at",
    )
    .eq("tenant_id", input.tenantId)
    .eq("id", input.donorId)
    .maybeSingle();

  // Only a missing row (or an id that cannot be one: 22P02, invalid uuid) is
  // "not found"; any other failure is a server error the page can retry.
  if (donorResult.error && donorResult.error.code !== "22P02") {
    throw new ApiHttpError(500, "Failed to load the CRM donor record.");
  }

  if (!donorResult.data) {
    throw new ApiHttpError(404, "CRM donor record not found.");
  }

  const linkedProfileId = donorResult.data.party_id
    ? ((
        await linkedLoginsByParty(input.sessionClient, input.tenantId, [
          donorResult.data.party_id,
        ])
      ).get(donorResult.data.party_id) ?? null)
    : null;

  const donor: DonorRow = {
    ...donorResult.data,
    profile_id: linkedProfileId,
  };

  const [fetchedIntakeRows, giving] = await Promise.all([
    loadUnpostedIntake(input.sessionClient, donor.id),
    loadPersonGivingRecord(input.sessionClient, input.tenantId, donor.id),
  ]);

  const postedDonationIds = new Set(
    giving.postedGifts.flatMap((gift) =>
      gift.donationId ? [gift.donationId] : [],
    ),
  );

  const unpostedIntakeRows = fetchedIntakeRows.filter(
    (donation) => !postedDonationIds.has(donation.id),
  );

  const candidates: HistoryCandidate[] = [
    ...giving.postedGifts.map((gift) => ({
      kind: "posted" as const,
      id: gift.id,
      date: dayOf(gift.giftDate),
      sequence: gift.postedAt ?? "",
      gift,
    })),
    ...unpostedIntakeRows.map((donation) => ({
      kind: "intake" as const,
      id: donation.id,
      date: dayOf(donation.gift_date ?? donation.created_at),
      sequence: donation.created_at ?? "",
      donation,
    })),
  ].sort(compareCandidates);

  const listedCandidates = candidates.slice(0, GIFT_HISTORY_LIMIT);
  const giftHistoryTruncated = candidates.length > GIFT_HISTORY_LIMIT;

  const intakeById = new Map(
    fetchedIntakeRows.map((donation) => [donation.id, donation]),
  );

  const missingIntakeIds = listedCandidates.flatMap((candidate) =>
    candidate.kind === "posted" &&
    candidate.gift.donationId &&
    !intakeById.has(candidate.gift.donationId)
      ? [candidate.gift.donationId]
      : [],
  );

  for (const donation of await loadIntakeOfPostedGifts(
    input.sessionClient,
    input.tenantId,
    donor.id,
    missingIntakeIds,
  )) {
    intakeById.set(donation.id, donation);
  }

  type ListedEntry =
    | { kind: "intake"; donation: DonationRow }
    | { kind: "postedOnly"; gift: PersonPostedGift };

  const listedEntries: ListedEntry[] = listedCandidates.map((candidate) => {
    if (candidate.kind === "intake") {
      return { kind: "intake", donation: candidate.donation };
    }

    const { donationId } = candidate.gift;

    if (!donationId) {
      return { kind: "postedOnly", gift: candidate.gift };
    }

    const donation = intakeById.get(donationId);

    if (!donation) {
      throw new ApiHttpError(500, "A posted gift's intake row is missing.");
    }

    return { kind: "intake", donation };
  });

  const listedPostedGiftIds = new Set(
    listedCandidates.flatMap((candidate) =>
      candidate.kind === "posted" ? [candidate.id] : [],
    ),
  );

  const listedDonationIds = new Set(
    listedCandidates.flatMap((candidate) =>
      candidate.kind === "intake" ? [candidate.id] : [],
    ),
  );

  const donations = listedEntries.flatMap((entry) =>
    entry.kind === "intake" ? [entry.donation] : [],
  );

  const postedLines = giving.postedGifts.flatMap((gift) => gift.lines);
  const legacyLines = giving.legacyGifts.flatMap((gift) => gift.lines);

  const donationIds = mergeUniqueIds(donations.map((donation) => donation.id));

  const [
    stagedGiftResult,
    activityResult,
    pledges,
    duplicateResult,
    approvalPolicy,
  ] = await Promise.all([
    donationIds.length > 0
      ? input.sessionClient
          .from("staged_gifts")
          .select(
            "id, donation_id, fund_id, missionary_id, receipt_status, crm_post_status, status, twenty_record_id, posted_at, created_at, gift_date, paid_at",
          )
          .eq("tenant_id", input.tenantId)
          .in("donation_id", donationIds)
      : Promise.resolve({ data: [], error: null }),
    input.sessionClient
      .rpc("staff_donor_activities", {
        p_donor_id: donor.id,
        p_limit: TIMELINE_ACTIVITY_LIMIT + 1,
      })
      .select("id, type, title, description, amount, date, created_at")
      .order("date", { ascending: false }),
    loadDonorPledges(input.sessionClient, input.tenantId, donor.id),
    input.sessionClient
      .from("donor_merge_candidates")
      .select(
        "id, existing:donors!donor_merge_candidates_existing_donor_same_tenant_fk(id,name,organization), incoming:donors!donor_merge_candidates_incoming_donor_same_tenant_fk(id,name,organization)",
      )
      .eq("tenant_id", input.tenantId)
      .eq("status", "open")
      .not("incoming_donor_id", "is", null)
      .or(`existing_donor_id.eq.${donor.id},incoming_donor_id.eq.${donor.id}`)
      .order("id")
      .limit(10),
    loadCorrectionApprovalPolicy(input.sessionClient, input.tenantId, "crm"),
  ]);

  assertNoError(stagedGiftResult.error, "Failed to load staged gift links.");
  assertNoError(activityResult.error, "Failed to load donor activities.");
  assertNoError(duplicateResult.error, "Failed to load duplicate warnings.");
  const activityRows = activityResult.data ?? [];

  const timelineActivityTruncated =
    activityRows.length > TIMELINE_ACTIVITY_LIMIT;

  const stagedGifts = stagedGiftResult.data ?? [];

  const stagedGiftIds = mergeUniqueIds(stagedGifts.map((gift) => gift.id));

  const [linkResult, sharedInputs, receiptStates, disputes] = await Promise.all(
    [
      stagedGiftIds.length > 0
        ? input.sessionClient
            .from("donation_crm_links")
            .select(
              "id, donation_id, staged_gift_id, link_status, twenty_record_id",
            )
            .eq("tenant_id", input.tenantId)
            .eq("scope", "parent")
            .in("staged_gift_id", stagedGiftIds)
        : Promise.resolve({ data: [], error: null }),
      loadSharedContributionRowInputs(input.sessionClient, {
        readMissionaryLabels: (ids) =>
          loadCrmMissionaryLabels(input.sessionClient, input.tenantId, ids),
        tenantId: input.tenantId,
        donations,
        stagedGifts,
        extraFundIds: [
          ...pledges.map((pledge) => pledge.fund_id),
          ...postedLines.map((line) => line.fund_id),
          ...legacyLines.map((line) => line.fundId),
        ],
        extraMissionaryIds: [
          ...pledges.map((pledge) => pledge.missionary_id),
          ...postedLines.map((line) => line.missionary_id),
          ...legacyLines.map((line) => line.missionaryId),
          donor.ministry_assignment_id,
        ],
      }),
      loadStaffReceiptDeliveryStates(input.sessionClient, donationIds),
      loadSharedGiftDisputes(
        input.sessionClient,
        input.tenantId,
        donations.flatMap((donation) =>
          donation.intake_format === "line_based" ? [donation.id] : [],
        ),
      ),
    ],
  );

  assertNoError(linkResult.error, "Failed to load donation CRM links.");
  const links = linkResult.data ?? [];

  const {
    correctionsByDonationId,
    effectiveByDonationId,
    designationSetByDonationId,
    fundsById: designationFundsById,
    fundNamesById: fundsById,
    missionaryLabelsById: missionariesById,
  } = sharedInputs;

  const ownerKey = donor.ministry_assignment_id;

  const ownerAssignmentId =
    ownerKey && missionariesById.has(ownerKey) ? ownerKey : null;

  const stagedByDonationId = new Map(
    stagedGifts.map((gift) => [gift.donation_id, gift]),
  );

  const linkByStagedGiftId = new Map<string, DonationCrmLinkRow>();

  for (const link of links) {
    if (link.staged_gift_id) {
      linkByStagedGiftId.set(link.staged_gift_id, link);
    }
  }

  const giftDonor = { id: donor.id, name: donor.name, email: donor.email };

  const buildIntakeRow = (donation: DonationRow) => {
    const stagedGift = stagedByDonationId.get(donation.id) ?? null;
    const link = stagedGift ? linkByStagedGiftId.get(stagedGift.id) : null;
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
        intake_format: donation.intake_format,
      },
      pledgeLinked: donation.pledge_linked,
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
            twenty_record_id:
              stagedGift.twenty_record_id ?? link?.twenty_record_id ?? null,
            gift_date: stagedGift.gift_date,
            paid_at: stagedGift.paid_at,
          }
        : null,
      corrections: correctionsByDonationId.get(donation.id),
      provider: {
        stripePaymentIntentId: donation.stripe_payment_intent_id,
        stripeChargeId: donation.stripe_charge_id,
      },
      // The donation input above carries EFFECTIVE values for display; the
      // refund basis must stay the raw original charged amount (#265).
      refundBasis: {
        originalAmountCents: toCents(donation.amount),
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

  const giftHistory = listedEntries.map((entry) =>
    entry.kind === "intake"
      ? buildIntakeRow(entry.donation)
      : buildCrmPostedGiftHistoryRow({
          gift: entry.gift,
          donor: giftDonor,
          funds: designationFundsById,
          fundNames: fundsById,
          missionaries: missionariesById,
        }),
  );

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
    ...activityRows.slice(0, TIMELINE_ACTIVITY_LIMIT).map((activity) => ({
      amountCents: optionalCents(activity.amount),
      currencyCode: null,
      paymentStatus: null,
      description: activity.description,
      id: `activity:${activity.id}`,
      kind: "activity" as const,
      occurredAt:
        activity.date ?? activity.created_at ?? new Date(0).toISOString(),
      source: "platform" as const,
      title: activity.title ?? activity.type ?? "Donor activity",
      visibility: "standard" as const,
    })),
  ].sort(
    (left, right) =>
      new Date(right.occurredAt || 0).getTime() -
      new Date(left.occurredAt || 0).getTime(),
  );

  const parsedDuplicates = duplicateCandidateRowsSchema.safeParse(
    duplicateResult.data ?? [],
  );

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
        donor.avatar_url && !custodyImagePath(donor.avatar_url)
          ? donor.avatar_url
          : null,
      createdAt: donor.created_at,
      email: donor.email,
      id: donor.id,
      location: donor.location,
      missionaryName: ownerAssignmentId
        ? (missionariesById.get(ownerAssignmentId) ?? null)
        : null,
      ownerAssignmentId,
      name: donor.name,
      notesPreview: previewNotes(donor.notes),
      organization: donor.organization,
      phone: donor.phone,
      profileId: donor.profile_id,
      status: donor.status,
      tags: donor.tags ?? [],
      title: donor.title,
      type: donor.type,
      updatedAt: donor.updated_at,
    },
    duplicateWarnings,
    giftHistory,
    giftHistoryTruncated,
    privacy: {
      missionaryContactDataExposed: false,
      restrictedNotesVisible: input.isTenantAdministrator,
      roleGate: input.isTenantAdministrator ? "admin" : "staff",
    },
    reconciliation: {
      crmWriteMode: input.crmWritesEnabled === false ? "disabled" : "enabled",
      platformPaymentTruth: true,
    },
    support: buildSupportSummary({
      donor,
      giving,
      listedPostedGiftIds,
      listedDonationIds,
      fundsById,
      missionariesById,
      pledges,
    }),
    timeline,
    timelineActivityTruncated,
  };
}
