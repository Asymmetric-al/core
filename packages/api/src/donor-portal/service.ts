import { z } from "zod";

import {
  buildDonorPortalSnapshot,
  postedGiftIdsShown,
  type DonorPortalDonationRow,
  type DonorPostedGiftLine,
  type DonorPortalDonorRow,
  type DonorPortalFeedPreferencesRow,
  type DonorPortalPledgeRow,
  type DonorPortalProfileRow,
  type DonorPortalSnapshot,
} from "./model";
import { loadDonorReceiptFiles } from "../receipt-files/donor-file-states";
import { ApiHttpError } from "../shared/http-errors";
import { findOwnDonor, type OwnDonorLookup } from "../shared/queries";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type {
  DonorPortalGiftPageArgs,
  DonorPortalGiftPageRow,
} from "@asym/database/types";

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
  fund:funds(id, name:donor_fund_label),
  missionary:missionaries(id, worker_public_name:donor_worker_label, worker_public_profile)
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
  fund:funds(id, name:donor_fund_label),
  missionary:missionaries(id, worker_public_name:donor_worker_label, worker_public_profile)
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

function normalizeGiftTargets<
  T extends DonorPortalDonationRow | DonorPortalPledgeRow,
>(row: T) {
  const fund = normalizeJoinedOne(row.fund);
  const missionary = normalizeJoinedOne(row.missionary);
  return {
    ...row,
    missionary,
    fund:
      fund && missionary
        ? {
            ...fund,
            name: missionary.worker_public_name || "Missionary support",
          }
        : fund,
  };
}

export type DonorPortalContext = {
  profile: DonorPortalProfileRow;
  donor: DonorPortalDonorRow;
  loginId: string;
};

export type DonorAvatarState =
  | { state: "custody"; url: string }
  | { state: "cleared"; url: null }
  | { state: "none"; url: null };

export async function readCurrentDonorAvatarState(
  supabaseAdmin: AdminSupabaseClient,
  input: { tenantId: string; donorId: string; loginId: string },
): Promise<DonorAvatarState> {
  const avatarUploadResult = (await supabaseAdmin
    .from("donor_avatar_uploads")
    .select("asset_id")
    .eq("tenant_id", input.tenantId)
    .eq("donor_id", input.donorId)
    .eq("user_id", input.loginId)
    .eq("is_current", true)
    .maybeSingle()) as SupabaseResult<
    { asset_id?: string | null } | Array<{ asset_id?: string | null }>
  >;
  if (
    avatarUploadResult.error &&
    avatarUploadResult.error.code !== "PGRST116"
  ) {
    throw new ApiHttpError(
      500,
      avatarUploadResult.error.message || "Unable to load donor avatar",
    );
  }
  const avatarRow = Array.isArray(avatarUploadResult.data)
    ? (avatarUploadResult.data[0] ?? null)
    : avatarUploadResult.data;
  if (avatarRow && typeof avatarRow.asset_id === "string") {
    return { state: "custody", url: `/api/media/${avatarRow.asset_id}` };
  }
  const clearResult = (await supabaseAdmin
    .from("donor_avatar_clears")
    .select("cleared_at")
    .eq("tenant_id", input.tenantId)
    .eq("donor_id", input.donorId)
    .eq("user_id", input.loginId)
    .maybeSingle()) as SupabaseResult<
    { cleared_at?: string | null } | Array<{ cleared_at?: string | null }>
  >;
  if (clearResult.error && clearResult.error.code !== "PGRST116") {
    throw new ApiHttpError(
      500,
      clearResult.error.message || "Unable to load donor avatar",
    );
  }
  const clearRow = Array.isArray(clearResult.data)
    ? (clearResult.data[0] ?? null)
    : clearResult.data;
  if (clearRow) {
    return { state: "cleared", url: null };
  }
  return { state: "none", url: null };
}

export async function readCurrentDonorAvatarUrl(
  supabaseAdmin: AdminSupabaseClient,
  input: { tenantId: string; donorId: string; loginId: string },
): Promise<string | null> {
  const state = await readCurrentDonorAvatarState(supabaseAdmin, input);
  return state.url;
}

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
    fn: "donor_portal_gift_page",
    args: DonorPortalGiftPageArgs,
  ): PromiseLike<
    SupabaseResult<
      DonorPortalGiftPageRow<DonorPortalDonationRow, DonorPostedGiftLine>[]
    >
  >;
  rpc(
    fn: "donor_portal_login_lifetime",
    args: { p_tenant_id: string; p_donor_id: string; p_login_id: string },
  ): PromiseLike<SupabaseResult<unknown>>;
};

function portalReads(supabaseAdmin: AdminSupabaseClient): PortalReads {
  return supabaseAdmin as unknown as PortalReads;
}

async function readGiftHistory(
  client: AdminSupabaseClient,
  tenantId: string,
  donorId: string,
  loginId: string,
) {
  const donations: DonorPortalDonationRow[] = [];
  const postedGiftLines: DonorPostedGiftLine[] = [];
  const pageSize = 100;
  let after = "";
  let donationsComplete = true;
  for (;;) {
    const result = await portalReads(client).rpc("donor_portal_gift_page", {
      p_tenant_id: tenantId,
      p_donor_id: donorId,
      p_login_id: loginId,
      p_after: after,
      p_limit: pageSize,
    });
    if (!result.data || result.error)
      throw new ApiHttpError(500, "Unable to load donor giving history");
    for (const gift of result.data) {
      if (gift.gift_key <= after)
        throw new ApiHttpError(500, "Invalid donor gift page order");
      after = gift.gift_key;
      if (gift.donation) donations.push(gift.donation);
      for (const line of gift.posted_lines) postedGiftLines.push(line);
      donationsComplete &&= gift.intakes_complete;
    }
    if (result.data.length < pageSize) break;
  }
  donations.sort(
    (a, b) =>
      (b.gift_date ?? "").localeCompare(a.gift_date ?? "") ||
      a.id.localeCompare(b.id),
  );
  return { donations, postedGiftLines, donationsComplete };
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

/** Newest recurring gifts the snapshot carries, read the same way. */
const RECENT_PLEDGE_LIMIT = 100;
const GIVING_SNAPSHOT_ATTEMPTS = 4;
const GIFT_ID_BATCH = 100;

type GivingSnapshot = {
  donations: DonorPortalDonationRow[];
  postedGiftLines: DonorPostedGiftLine[];
  donationsComplete: boolean;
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
): Promise<GivingSnapshot> {
  const history = await readGiftHistory(
    supabaseAdmin,
    tenantId,
    donorId,
    loginId,
  );
  const lifetime = await settledLifetime(
    supabaseAdmin,
    tenantId,
    donorId,
    loginId,
  );
  const refundableGiftIds = [
    ...new Set(
      history.postedGiftLines.flatMap((line) =>
        line.donation_id ? [line.posted_gift_id] : [],
      ),
    ),
  ].sort();
  const refundEntryCount = await postedRefundEntryCount(
    supabaseAdmin,
    tenantId,
    refundableGiftIds,
  );
  const key = JSON.stringify([
    refundEntryCount,
    history.donationsComplete,
    history.donations.map((row) => [
      row.id,
      row.intake_format,
      row.status,
      row.amount,
      row.refund_amount ?? 0,
    ]),
    history.postedGiftLines.map((line) => [
      line.posted_gift_id,
      line.donation_id,
      line.fund_id,
      line.missionary_id,
      line.effective_amount_cents,
      line.fee_cover_amount_cents ?? 0,
      line.reversed_amount_cents ?? 0,
      line.refundedAmountCents ?? 0,
    ]),
    [lifetime.givenCents, lifetime.giftCount],
  ]);
  return { ...history, lifetime, key };
}

async function readGivingSnapshot(
  supabaseAdmin: AdminSupabaseClient,
  tenantId: string,
  donorId: string,
  loginId: string,
): Promise<GivingSnapshot> {
  let previous = await readGivingSnapshotOnce(
    supabaseAdmin,
    tenantId,
    donorId,
    loginId,
  );
  for (let attempt = 1; attempt < GIVING_SNAPSHOT_ATTEMPTS; attempt += 1) {
    const next = await readGivingSnapshotOnce(
      supabaseAdmin,
      tenantId,
      donorId,
      loginId,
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
  const [givingSnapshot, pledgesResult, preferencesResult, avatarState] =
    await Promise.all([
      readGivingSnapshot(
        input.supabaseAdmin,
        input.tenantId,
        donor.id,
        loginId,
      ),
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
      readCurrentDonorAvatarState(input.supabaseAdmin, {
        tenantId: input.tenantId,
        donorId: donor.id,
        loginId,
      }),
    ]);
  const { donations, postedGiftLines, donationsComplete, lifetime } =
    givingSnapshot;
  const pledgeRows = assertArrayResult(
    pledgesResult,
    "Unable to load donor recurring gifts",
  );
  const recurringGiftsComplete = pledgeRows.length <= RECENT_PLEDGE_LIMIT;
  const pledges = pledgeRows
    .slice(0, RECENT_PLEDGE_LIMIT)
    .map(normalizeGiftTargets);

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
    currentAvatarUrl: avatarState.url,
    currentAvatarCleared: avatarState.state === "cleared",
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
}) {
  const donation = assertResult(
    (await input.supabaseAdmin
      .from("donations")
      .select(
        `${DONATION_SELECT}, posted_receipts:posted_gifts!posted_gifts_donation_fk(id, gift_receipt_facts!inner(id))`,
      )
      .limit(1, { referencedTable: "posted_receipts.gift_receipt_facts" })
      .eq("id", input.donationId)
      .eq("tenant_id", input.tenantId)
      .eq("donor_id", input.donorId)
      .eq("intake_format", "legacy_header")
      .single()) as SupabaseResult<
      DonorPortalDonationRow & {
        posted_receipts?: { id: string } | { id: string }[];
      }
    >,
    "Donation not found",
  );

  return {
    ...normalizeGiftTargets(donation),
    postedReceiptGiftId:
      normalizeJoinedOne(donation.posted_receipts)?.id ?? null,
  };
}
