import { z } from "zod";

import {
  buildDonorPortalSnapshot,
  postedGiftIdsShown,
  isSettledDonationStatus,
  type DonorPortalDonationRow,
  type DonorPortalDonorRow,
  type DonorPortalFeedPreferencesRow,
  type DonorPortalPledgeRow,
  type DonorPortalProfileRow,
  type DonorPortalSnapshot,
} from "./model";
import { loadDonorReceiptFiles } from "../receipt-files/donor-file-states";
import { ApiHttpError } from "../shared/http-errors";
import {
  COUNTED_INTAKE_FILTER,
  loadLineBasedGiftLines,
  loadOpenAttributionHeldDonationIds,
  loadPostedEffectiveLinesForTenant,
} from "../shared/line-based-gifts";
import { findOwnDonor, type OwnDonorLookup } from "../shared/queries";
import { readAllPages } from "../shared/read-all-pages";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

type SupabaseError = {
  code?: string;
  message: string;
};

type SupabaseResult<T> = {
  data: T | null;
  error: SupabaseError | null;
};

const DONOR_SELECT = `
  id,
  tenant_id,
  profile_id,
  missionary_id,
  name,
  email,
  phone,
  mobile,
  preferred_contact,
  avatar_url,
  location,
  status,
  giving_preferences,
  total_given,
  first_gift_date,
  last_gift_date,
  last_gift_amount,
  gift_count,
  frequency,
  joined_date,
  receipt_email_frequency,
  default_update_frequency,
  preferred_language,
  do_not_contact,
  do_not_email,
  has_active_pledge,
  stripe_customer_id,
  address
`;

const DONATION_SELECT = `
  id,
  amount,
  refund_amount,
  currency,
  status,
  donation_type,
  payment_method,
  is_recurring,
  recurring_interval,
  gift_date,
  created_at,
  completed_at,
  processed_at,
  stripe_payment_intent_id,
  stripe_charge_id,
  intake_format,
  fund:funds(id, name),
  missionary:missionaries(id, worker_public_name, worker_public_profile)
`;

const PLEDGE_SELECT = `
  id,
  amount,
  currency,
  frequency,
  status,
  start_date,
  end_date,
  next_payment_date,
  next_charge_at,
  stripe_subscription_id,
  stripe_payment_method_id,
  payment_method,
  total_paid,
  total_expected,
  payments_completed,
  payments_remaining,
  fund:funds(id, name),
  missionary:missionaries(id, worker_public_name, worker_public_profile)
`;

const PROFILE_SELECT =
  "id, email, first_name, last_name, full_name, display_name, phone, avatar_url";

const FEED_PREFERENCES_SELECT = `
  show_org_posts,
  show_missionary_posts,
  follow_org,
  email_org_posts,
  email_missionary_posts,
  push_org_posts,
  push_missionary_posts
`;

function assertResult<T>(
  result: SupabaseResult<T>,
  fallbackMessage: string,
): T {
  if (result.error?.code === "PGRST116") {
    throw new ApiHttpError(404, fallbackMessage);
  }

  if (result.error) {
    throw new ApiHttpError(500, result.error.message || fallbackMessage);
  }

  if (!result.data) {
    throw new ApiHttpError(404, fallbackMessage);
  }

  return result.data;
}

function assertArrayResult<T>(
  result: SupabaseResult<T[]>,
  fallbackMessage: string,
): T[] {
  if (result.error) {
    throw new ApiHttpError(500, result.error.message || fallbackMessage);
  }

  return result.data ?? [];
}

function normalizeJoinedOne<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }
  return value ?? null;
}

function normalizeDonationRows(rows: DonorPortalDonationRow[]) {
  return rows.map((row) => ({
    ...row,
    fund: normalizeJoinedOne(row.fund),
    missionary: normalizeJoinedOne(row.missionary),
  }));
}

async function withGiftLines(
  supabaseAdmin: AdminSupabaseClient,
  tenantId: string,
  rows: DonorPortalDonationRow[],
): Promise<DonorPortalDonationRow[]> {
  const lineBased = rows
    .filter((row) => row.intake_format === "line_based")
    .map((row) => row.id);
  if (lineBased.length === 0) return rows;
  const [lines, gifts, heldDonationIds] = await Promise.all([
    loadLineBasedGiftLines(supabaseAdmin, tenantId, lineBased),
    supabaseAdmin
      .from("staged_gifts")
      .select("donation_id, status")
      .eq("tenant_id", tenantId)
      .in("donation_id", lineBased) as unknown as Promise<
      SupabaseResult<{ donation_id: string; status: string | null }[]>
    >,
    loadOpenAttributionHeldDonationIds(supabaseAdmin, tenantId, lineBased),
  ]);
  const staged = new Map(
    assertArrayResult(gifts, "Unable to load gift review states").map(
      (gift) => [gift.donation_id, { status: gift.status }],
    ),
  );
  return rows
    .filter((row) => !heldDonationIds.has(row.id))
    .map((row) =>
      row.intake_format === "line_based"
        ? {
            ...row,
            lines: lines.get(row.id) ?? [],
            staged_gift: staged.get(row.id) ?? null,
          }
        : row,
    );
}

function normalizePledgeRows(rows: DonorPortalPledgeRow[]) {
  return rows.map((row) => ({
    ...row,
    fund: normalizeJoinedOne(row.fund),
    missionary: normalizeJoinedOne(row.missionary),
  }));
}

export type DonorPortalContext = {
  profile: DonorPortalProfileRow;
  donor: DonorPortalDonorRow;
  loginId: string;
};

export async function resolveDonorPortalContext(
  supabaseAdmin: AdminSupabaseClient,
  profileId: string,
  tenantId: string,
): Promise<DonorPortalContext> {
  const { user_id: loginId, ...profile } = assertResult(
    (await supabaseAdmin
      .from("profiles")
      .select(`${PROFILE_SELECT}, user_id`)
      // The person's own profile, by id. Its login's account link and Party
      // in this tenant, below, name their donor (AL-2675, NR-68; AL-2678).
      .eq("id", profileId)
      .single()) as SupabaseResult<DonorPortalProfileRow & { user_id: string }>,
    "Donor profile not found",
  );

  let lookup: OwnDonorLookup<DonorPortalDonorRow>;
  try {
    lookup = await findOwnDonor<DonorPortalDonorRow>(
      supabaseAdmin,
      { userId: loginId, tenantId },
      DONOR_SELECT,
    );
  } catch (error) {
    throw new ApiHttpError(
      500,
      error instanceof Error && error.message
        ? error.message
        : "Donor record not found",
    );
  }
  if (lookup.status === "multiple") {
    throw new ApiHttpError(409, "Multiple donor records for this account");
  }
  if (lookup.status === "none") {
    throw new ApiHttpError(404, "Donor record not found");
  }

  return { profile, donor: lookup.donor, loginId };
}

type PortalReads = {
  rpc(
    fn: "actor_gifts_without_donor",
    args: { p_tenant_id: string; p_user_id: string },
  ): PromiseLike<SupabaseResult<unknown>>;
  rpc(
    fn: "donor_portal_login_lifetime",
    args: { p_tenant_id: string; p_donor_id: string; p_login_id: string },
  ): PromiseLike<SupabaseResult<unknown>>;
};

function portalReads(supabaseAdmin: AdminSupabaseClient): PortalReads {
  return supabaseAdmin as unknown as PortalReads;
}

async function actorGiftsWithoutDonor(
  supabaseAdmin: AdminSupabaseClient,
  tenantId: string,
  loginId: string,
): Promise<string[]> {
  const { data, error } = await portalReads(supabaseAdmin).rpc(
    "actor_gifts_without_donor",
    { p_tenant_id: tenantId, p_user_id: loginId },
  );
  if (error) {
    throw new ApiHttpError(
      500,
      error.message || "Unable to load donor giving history",
    );
  }
  return (Array.isArray(data) ? data : []).filter(
    (id): id is string => typeof id === "string",
  );
}

async function settledLifetime(
  supabaseAdmin: AdminSupabaseClient,
  tenantId: string,
  donorId: string,
  loginId: string,
): Promise<SettledLifetime> {
  const { data, error } = await portalReads(supabaseAdmin).rpc(
    "donor_portal_login_lifetime",
    { p_tenant_id: tenantId, p_donor_id: donorId, p_login_id: loginId },
  );
  if (error) {
    throw new ApiHttpError(
      500,
      error.message || "Unable to load donor giving totals",
    );
  }
  return parseSettledLifetime(data);
}

const wholeCents = z
  .union([z.number(), z.string().regex(/^\d+$/)])
  .transform(Number)
  .pipe(z.number().int().nonnegative());

const settledLifetimeRows = z
  .array(z.object({ given_cents: wholeCents, gift_count: wholeCents }))
  .length(1);

export type SettledLifetime = { givenCents: number; giftCount: number };

export function parseSettledLifetime(data: unknown): SettledLifetime {
  const parsed = settledLifetimeRows.safeParse(data);
  if (!parsed.success) {
    throw new ApiHttpError(500, "Unable to read donor giving totals");
  }
  const [row] = parsed.data;
  return { givenCents: row!.given_cents, giftCount: row!.gift_count };
}

/**
 * Newest gifts the portal snapshot carries. One more is read so a capped list
 * can be told apart from a donor whose whole history fits.
 */
const RECENT_GIFT_LIMIT = 250;
/** Newest recurring gifts the snapshot carries, read the same way. */
const RECENT_PLEDGE_LIMIT = 100;
const GIVING_SNAPSHOT_ATTEMPTS = 4;
const GIFT_ID_BATCH = 100;

type GivingSnapshot = {
  recentDonations: DonorPortalDonationRow[];
  lines: Awaited<ReturnType<typeof loadPostedEffectiveLinesForTenant>>;
  refunds: Map<string, number>;
  lifetime: SettledLifetime;
  key: string;
};

async function postedRefundEntryCount(
  supabaseAdmin: AdminSupabaseClient,
  tenantId: string,
  postedGiftIds: string[],
): Promise<number> {
  let total = 0;
  for (let from = 0; from < postedGiftIds.length; from += GIFT_ID_BATCH) {
    const { count, error } = await supabaseAdmin
      .from("posted_gift_entries")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .in("posted_gift_id", postedGiftIds.slice(from, from + GIFT_ID_BATCH))
      .in("entry_kind", ["refund_reversal", "refund_reinstatement"]);
    if (error || count == null)
      throw new ApiHttpError(500, "Unable to verify returned gift amounts");
    total += count;
  }
  return total;
}

async function readGivingSnapshotOnce(
  supabaseAdmin: AdminSupabaseClient,
  tenantId: string,
  donorId: string,
  loginId: string,
  ownGifts: string,
): Promise<GivingSnapshot> {
  const recentDonations = assertArrayResult(
    (await supabaseAdmin
      .from("donations")
      .select(DONATION_SELECT)
      .eq("tenant_id", tenantId)
      .or(ownGifts)
      .or(COUNTED_INTAKE_FILTER)
      .order("gift_date", { ascending: false })
      .order("id", { ascending: true })
      .limit(RECENT_GIFT_LIMIT + 1)) as unknown as SupabaseResult<
      DonorPortalDonationRow[]
    >,
    "Unable to load donor giving history",
  );
  const lines = await loadPostedEffectiveLinesForTenant(supabaseAdmin, {
    donorReversals: true,
    tenantId,
    donorId,
  });
  const lifetime = await settledLifetime(
    supabaseAdmin,
    tenantId,
    donorId,
    loginId,
  );
  const intakeIds = new Set<string>();
  const refundableGiftIds = new Set<string>();
  for (const line of lines) {
    if (line.donation_id) {
      intakeIds.add(line.donation_id);
      refundableGiftIds.add(line.posted_gift_id);
    }
  }
  const sortedIntakeIds = [...intakeIds].sort();
  const refunds = new Map<string, number>();
  const refundDates = new Map<string, string | null>();
  for (let from = 0; from < sortedIntakeIds.length; from += GIFT_ID_BATCH) {
    const balances = await supabaseAdmin
      .from("donations")
      .select("id,refund_amount,refunded_at")
      .eq("tenant_id", tenantId)
      .in("id", sortedIntakeIds.slice(from, from + GIFT_ID_BATCH));
    for (const row of assertArrayResult(
      balances,
      "Unable to load returned gift amounts",
    )) {
      refunds.set(row.id, Math.max(0, Number(row.refund_amount ?? 0)));
      refundDates.set(row.id, row.refunded_at ?? null);
    }
  }
  const refundEntryCount = await postedRefundEntryCount(
    supabaseAdmin,
    tenantId,
    [...refundableGiftIds].sort(),
  );
  const key = JSON.stringify([
    refundEntryCount,
    recentDonations.map((row) => [
      row.id,
      row.intake_format,
      row.status,
      row.amount,
      row.refund_amount,
    ]),
    lines.map((line) => [
      line.posted_gift_id,
      line.donation_id,
      line.fund_id,
      line.missionary_id,
      line.effective_amount_cents,
      line.fee_cover_amount_cents ?? 0,
      line.reversed_amount_cents ?? 0,
    ]),
    sortedIntakeIds.map((id) => [
      id,
      refunds.get(id) ?? null,
      refundDates.get(id) ?? null,
    ]),
    [lifetime.givenCents, lifetime.giftCount],
  ]);
  return { recentDonations, lines, refunds, lifetime, key };
}

async function readGivingSnapshot(
  supabaseAdmin: AdminSupabaseClient,
  tenantId: string,
  donorId: string,
  loginId: string,
  ownGifts: string,
): Promise<GivingSnapshot> {
  let previous = await readGivingSnapshotOnce(
    supabaseAdmin,
    tenantId,
    donorId,
    loginId,
    ownGifts,
  );
  for (let attempt = 1; attempt < GIVING_SNAPSHOT_ATTEMPTS; attempt += 1) {
    const next = await readGivingSnapshotOnce(
      supabaseAdmin,
      tenantId,
      donorId,
      loginId,
      ownGifts,
    );
    if (next.key === previous.key) return next;
    previous = next;
  }
  throw new ApiHttpError(
    503,
    "Giving history changed while it was read. Try again.",
  );
}

export async function getDonorPortalSnapshot(input: {
  supabaseAdmin: AdminSupabaseClient;
  profileId: string;
  tenantId: string;
}): Promise<DonorPortalSnapshot> {
  const { profile, donor, loginId } = await resolveDonorPortalContext(
    input.supabaseAdmin,
    input.profileId,
    input.tenantId,
  );
  const actorGifts = await actorGiftsWithoutDonor(
    input.supabaseAdmin,
    input.tenantId,
    loginId,
  );
  const ownGifts =
    actorGifts.length > 0
      ? `donor_id.eq.${donor.id},and(donor_id.is.null,id.in.(${actorGifts.join(",")}))`
      : `donor_id.eq.${donor.id}`;

  const [pledgesResult, preferencesResult, givingSnapshot] = await Promise.all([
    input.supabaseAdmin
      .from("donor_pledges")
      .select(PLEDGE_SELECT)
      .eq("tenant_id", input.tenantId)
      .eq("donor_id", donor.id)
      .order("created_at", { ascending: false })
      .limit(RECENT_PLEDGE_LIMIT + 1) as unknown as Promise<
      SupabaseResult<DonorPortalPledgeRow[]>
    >,
    input.supabaseAdmin
      .from("donor_feed_preferences")
      .select(FEED_PREFERENCES_SELECT)
      .eq("tenant_id", input.tenantId)
      .eq("donor_id", donor.id)
      .maybeSingle() as unknown as Promise<
      SupabaseResult<DonorPortalFeedPreferencesRow>
    >,
    readGivingSnapshot(
      input.supabaseAdmin,
      input.tenantId,
      donor.id,
      loginId,
      ownGifts,
    ),
  ]);
  const {
    lines: rawPostedLines,
    refunds: postedRefundsByIntake,
    lifetime,
    recentDonations: donationRows,
  } = givingSnapshot;

  const donationsComplete = donationRows.length <= RECENT_GIFT_LIMIT;
  const donations = await withGiftLines(
    input.supabaseAdmin,
    input.tenantId,
    normalizeDonationRows(donationRows.slice(0, RECENT_GIFT_LIMIT)).map(
      (row) =>
        postedRefundsByIntake.has(row.id)
          ? { ...row, refund_amount: postedRefundsByIntake.get(row.id) }
          : row,
    ),
  );
  const knownDonationIds = new Set(donations.map((row) => row.id));
  const extraPostedLines = rawPostedLines.filter(
    (line) => !line.donation_id || !knownDonationIds.has(line.donation_id),
  );
  const postedGiftLines = rawPostedLines.map((line) => ({
    ...line,
    refundedAmountCents: line.donation_id
      ? postedRefundsByIntake.get(line.donation_id)
      : undefined,
  }));
  const extraFundIds = [
    ...new Set(
      extraPostedLines.flatMap((line) => (line.fund_id ? [line.fund_id] : [])),
    ),
  ];
  const extraWorkerIds = [
    ...new Set(
      extraPostedLines.flatMap((line) =>
        line.missionary_id ? [line.missionary_id] : [],
      ),
    ),
  ];
  const [extraFundsResult, extraWorkersResult] = await Promise.all([
    extraFundIds.length > 0
      ? (input.supabaseAdmin
          .from("funds")
          .select("id, name")
          .eq("tenant_id", input.tenantId)
          .in("id", extraFundIds) as unknown as Promise<
          SupabaseResult<{ id: string; name: string | null }[]>
        >)
      : Promise.resolve({ data: [], error: null }),
    extraWorkerIds.length > 0
      ? (input.supabaseAdmin
          .from("missionaries")
          .select("id, worker_public_name")
          .eq("tenant_id", input.tenantId)
          .in("id", extraWorkerIds) as unknown as Promise<
          SupabaseResult<{ id: string; worker_public_name: string | null }[]>
        >)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const fundsById = new Map(
    assertArrayResult(extraFundsResult, "Unable to load fund names")
      .filter((row): row is { id: string; name: string } => Boolean(row.name))
      .map((row) => [row.id, row.name]),
  );
  const workersById = new Map(
    assertArrayResult(extraWorkersResult, "Unable to load worker names")
      .filter((row): row is { id: string; worker_public_name: string } =>
        Boolean(row.worker_public_name),
      )
      .map((row) => [row.id, row.worker_public_name]),
  );
  const pledgeRows = assertArrayResult(
    pledgesResult,
    "Unable to load donor recurring gifts",
  );
  const recurringGiftsComplete = pledgeRows.length <= RECENT_PLEDGE_LIMIT;
  const pledges = normalizePledgeRows(pledgeRows.slice(0, RECENT_PLEDGE_LIMIT));

  if (preferencesResult.error && preferencesResult.error.code !== "PGRST116") {
    throw new ApiHttpError(
      500,
      preferencesResult.error.message || "Unable to load donor preferences",
    );
  }

  const snapshotInput = {
    profile,
    donor,
    donations,
    pledges,
    feedPreferences: preferencesResult.data,
    lifetime,
    donationsComplete,
    postedGiftLines,
    postedDesignations: { fundsById, workersById },
  };
  const postedGiftIds = postedGiftIdsShown(
    buildDonorPortalSnapshot(snapshotInput).donations,
    postedGiftLines,
  );
  const receiptFiles = await loadDonorReceiptFiles(input.supabaseAdmin, {
    tenantId: input.tenantId,
    donorId: donor.id,
    postedGiftIds,
  });

  return {
    ...buildDonorPortalSnapshot({ ...snapshotInput, receiptFiles }),
    donationsComplete,
    recurringGiftsComplete,
  };
}

export async function getOwnedDonation(input: {
  supabaseAdmin: AdminSupabaseClient;
  donationId: string;
  donorId: string;
  tenantId: string;
}): Promise<DonorPortalDonationRow> {
  const donation = assertResult(
    (await input.supabaseAdmin
      .from("donations")
      .select(DONATION_SELECT)
      .eq("id", input.donationId)
      .eq("tenant_id", input.tenantId)
      .eq("donor_id", input.donorId)
      .eq("intake_format", "legacy_header")
      .single()) as SupabaseResult<DonorPortalDonationRow>,
    "Donation not found",
  );

  return normalizeDonationRows([donation])[0] as DonorPortalDonationRow;
}

export async function getOwnedStatementDonations(input: {
  supabaseAdmin: AdminSupabaseClient;
  donorId: string;
  tenantId: string;
  year: number;
}): Promise<DonorPortalDonationRow[]> {
  const start = `${input.year}-01-01T00:00:00.000Z`;
  const end = `${input.year + 1}-01-01T00:00:00.000Z`;
  const rows = await readAllPages<DonorPortalDonationRow>(async (from, to) => {
    const page = (await input.supabaseAdmin
      .from("donations")
      .select(DONATION_SELECT)
      .eq("tenant_id", input.tenantId)
      .eq("donor_id", input.donorId)
      .eq("intake_format", "legacy_header")
      .gte("gift_date", start)
      .lt("gift_date", end)
      .order("gift_date", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to)) as SupabaseResult<DonorPortalDonationRow[]>;
    return {
      data: assertArrayResult(page, "Unable to load donor statement gifts"),
      error: null,
    };
  });

  return normalizeDonationRows(rows).filter((donation) =>
    isSettledDonationStatus(donation.status),
  );
}
