import { z } from "zod";

import { buildDonorPortalSnapshot, postedGiftIdsShown } from "./model";
import type {
  DonorPortalDonationRow,
  DonorPostedGiftLine,
  DonorPortalDonorRow,
  DonorPortalFeedPreferencesRow,
  DonorPortalPledgeRow,
  DonorPortalProfileRow,
  DonorPortalSnapshot,
} from "./model";
import { loadPortalFieldPolicy, projectPortalRow } from "../projection/portal";
import type { PortalAssignment } from "../projection/portal";
import { loadDonorReceiptFiles } from "../receipt-files/donor-file-states";
import { ApiHttpError, toApiHttpError } from "../shared/http-errors";
import { findOwnDonor } from "../shared/queries";
import type { OwnDonorLookup } from "../shared/queries";

import type { RequestSessionClient } from "../shared/request-session-client";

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

const DONOR_PROJECTED_PROFILE_FIELDS = [
  "email",
  "first_name",
  "last_name",
  "full_name",
  "display_name",
  "phone",
  "avatar_url",
] as const;

const DONOR_PROJECTED_SELF_FIELDS = [
  "name",
  "email",
  "phone",
  "mobile",
  "preferred_contact",
  "avatar_url",
  "location",
  "address",
  "total_given",
  "first_gift_date",
  "last_gift_date",
  "last_gift_amount",
  "gift_count",
  "frequency",
  "preferred_language",
  "has_active_pledge",
] as const;

const APPROVED_GIVING_PREFERENCE_KEYS = [
  "defaultAnonymousToRecipient",
  "defaultAnonymousToPublic",
] as const;

function approvedGivingPreferences(
  raw: unknown,
): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }

  const source = raw as Record<string, unknown>;
  const safe: Record<string, unknown> = {};

  for (const key of APPROVED_GIVING_PREFERENCE_KEYS) {
    if (typeof source[key] === "boolean") {
      safe[key] = source[key];
    }
  }

  return safe;
}

const DONOR_PROJECTED_DONATION_FIELDS = [
  "amount",
  "refund_amount",
  "currency",
  "donation_type",
  "payment_method",
  "is_recurring",
  "recurring_interval",
  "gift_date",
  "completed_at",
  "processed_at",
] as const;

const DONOR_PROJECTED_PLEDGE_FIELDS = [
  "amount",
  "currency",
  "frequency",
  "start_date",
  "end_date",
  "next_payment_date",
  "next_charge_at",
  "payment_method",
  "total_paid",
  "total_expected",
  "payments_completed",
  "payments_remaining",
] as const;

function assertResult<T>(
  result: SupabaseResult<T>,
  fallbackMessage: string,
): T {
  if (result.error?.code === "PGRST116") {
    throw new ApiHttpError(404, fallbackMessage);
  }

  if (result.error) {
    throw toApiHttpError(result.error, fallbackMessage);
  }

  if (!result.data) {
    throw new ApiHttpError(404, fallbackMessage);
  }

  return result.data;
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
  sessionClient: Pick<RequestSessionClient, "rpc">,
  _input?: { tenantId?: string; donorId?: string; loginId?: string },
): Promise<DonorAvatarState> {
  const result = await sessionClient.rpc("donor_own_avatar_state");

  if (result.error) {
    throw toApiHttpError(result.error, "Unable to load donor avatar");
  }

  const row = Array.isArray(result.data)
    ? (result.data[0] ?? null)
    : result.data;

  if (row?.state === "current" && typeof row.asset_id === "string") {
    return { state: "custody", url: `/api/media/${row.asset_id}` };
  }

  if (row?.state === "cleared") {
    return { state: "cleared", url: null };
  }

  return { state: "none", url: null };
}

export async function readCurrentDonorAvatarUrl(
  sessionClient: Pick<RequestSessionClient, "rpc">,
  input?: { tenantId?: string; donorId?: string; loginId?: string },
): Promise<string | null> {
  const state = await readCurrentDonorAvatarState(sessionClient, input);

  return state.url;
}

export async function resolveDonorPortalContext(
  client: Pick<RequestSessionClient, "from">,
  profileId: string,
  tenantId: string,
): Promise<DonorPortalContext> {
  const { user_id: loginId, ...profile } = assertResult(
    (await client
      .from("profiles")
      .select(`${PROFILE_SELECT}, user_id`)
      .eq("id", profileId)
      .single()) as SupabaseResult<DonorPortalProfileRow & { user_id: string }>,
    "Donor profile not found",
  );

  let lookup: OwnDonorLookup<DonorPortalDonorRow>;

  try {
    lookup = await findOwnDonor<DonorPortalDonorRow>(
      client,
      { userId: loginId, tenantId },
      DONOR_SELECT,
    );
  } catch (error) {
    if (error instanceof ApiHttpError) {
      throw error;
    }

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

const nullableString = z
  .string()
  .nullish()
  .transform((value) => value ?? null);

const nullableNumber = z
  .number()
  .nullish()
  .transform((value) => value ?? null);

const nullableBoolean = z
  .boolean()
  .nullish()
  .transform((value) => value ?? null);

const donorPortalWorkerSchema = z
  .object({
    id: z.string(),
    worker_public_name: nullableString,
    worker_public_profile: z
      .object({ photo_url: nullableString })
      .loose()
      .nullable()
      .optional(),
  })
  .loose();

const donorPortalFundSchema = z
  .object({
    id: z.string(),
    name: nullableString,
  })
  .loose();

const lineBasedGiftLineSchema = z
  .object({
    donation_id: z.string(),
    line_number: z.number(),
    fund_id: nullableString,
    fund_name: nullableString,
    missionary_id: nullableString,
    worker_public_name: nullableString,
    is_fee_cover: z.boolean(),
    amount: z.number(),
  })
  .loose();

const donorPortalDonationRowSchema: z.ZodType<DonorPortalDonationRow> = z
  .object({
    id: z.string(),
    amount: z.number(),
    refund_amount: z.number().nullable().optional(),
    currency: nullableString,
    status: nullableString,
    donation_type: nullableString,
    payment_method: nullableString,
    is_recurring: nullableBoolean,
    recurring_interval: nullableString,
    gift_date: nullableString,
    created_at: nullableString,
    completed_at: nullableString,
    processed_at: nullableString,
    stripe_payment_intent_id: z.string().nullable().optional(),
    stripe_charge_id: z.string().nullable().optional(),
    fund: donorPortalFundSchema.nullish().transform((value) => value ?? null),
    missionary: donorPortalWorkerSchema
      .nullish()
      .transform((value) => value ?? null),
    intake_format: z.string().nullable().optional(),
    staged_gift: z
      .object({ status: nullableString })
      .loose()
      .nullable()
      .optional(),
    lines: z.array(lineBasedGiftLineSchema).optional(),
  })
  .loose();

const donorPostedGiftLineSchema: z.ZodType<DonorPostedGiftLine> = z
  .object({
    tenant_id: z.string(),
    posted_gift_id: z.string(),
    fund_id: nullableString,
    missionary_id: nullableString,
    legal_entity_id: z.string().default(""),
    donor_id: z.string(),
    gift_date: z.string(),
    currency: z.string(),
    effective_amount_cents: z.number(),
    recorded_outside_asym: z.boolean(),
    donation_id: nullableString,
    is_anonymous: z.boolean().default(false),
    fee_cover_amount_cents: z.number().optional(),
    reversed_amount_cents: z.number().optional(),
    posted_at: z.string(),
    refundedAmountCents: z.number().optional(),
    fund_name: z.string().nullable().optional(),
    worker_public_name: z.string().nullable().optional(),
  })
  .loose();

const donorPortalPledgeRowSchema: z.ZodType<DonorPortalPledgeRow> = z
  .object({
    id: z.string(),
    amount: z.number(),
    currency: nullableString,
    frequency: nullableString,
    status: nullableString,
    start_date: nullableString,
    end_date: nullableString,
    next_payment_date: nullableString,
    next_charge_at: nullableString,
    stripe_subscription_id: z.string().nullable().optional(),
    stripe_payment_method_id: z.string().nullable().optional(),
    has_stripe_subscription: z.boolean().optional(),
    payment_method: nullableString,
    total_paid: nullableNumber,
    total_expected: nullableNumber,
    payments_completed: nullableNumber,
    payments_remaining: nullableNumber,
    fund: donorPortalFundSchema.nullish().transform((value) => value ?? null),
    missionary: donorPortalWorkerSchema
      .nullish()
      .transform((value) => value ?? null),
  })
  .loose();

async function readGiftHistory(client: RequestSessionClient) {
  const donations: DonorPortalDonationRow[] = [];
  const postedGiftLines: DonorPostedGiftLine[] = [];
  const pageSize = 100;
  let after = "";
  let donationsComplete = true;

  for (;;) {
    const result = await client.rpc("donor_own_gift_page", {
      p_after: after,
      p_limit: pageSize,
    });

    if (result.error) {
      throw toApiHttpError(result.error, "Unable to load donor giving history");
    }

    if (!result.data) {
      throw new ApiHttpError(500, "Unable to load donor giving history");
    }

    for (const gift of result.data) {
      if (gift.gift_key <= after) {
        throw new ApiHttpError(500, "Invalid donor gift page order");
      }

      after = gift.gift_key;

      if (gift.donation) {
        const parsedDonation = donorPortalDonationRowSchema.safeParse(
          gift.donation,
        );

        if (!parsedDonation.success) {
          throw new ApiHttpError(500, "Unable to load donor giving history");
        }

        donations.push(parsedDonation.data);
      }

      if (gift.posted_lines !== null && gift.posted_lines !== undefined) {
        const parsedLines = z
          .array(donorPostedGiftLineSchema)
          .safeParse(gift.posted_lines);

        if (!parsedLines.success) {
          throw new ApiHttpError(500, "Unable to load donor giving history");
        }

        postedGiftLines.push(...parsedLines.data);
      }

      donationsComplete &&= gift.intakes_complete;
    }

    if (result.data.length < pageSize) {
      break;
    }
  }

  donations.sort(
    (a, b) =>
      (b.gift_date ?? "").localeCompare(a.gift_date ?? "") ||
      a.id.localeCompare(b.id),
  );

  return { donations, postedGiftLines, donationsComplete };
}

async function settledLifetime(
  client: RequestSessionClient,
): Promise<SettledLifetime> {
  const { data, error } = await client.rpc("donor_own_lifetime");

  if (error) {
    throw toApiHttpError(error, "Unable to load donor giving totals");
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
  client: RequestSessionClient,
  postedGiftIds: string[],
): Promise<number> {
  let total = 0;

  for (let from = 0; from < postedGiftIds.length; from += GIFT_ID_BATCH) {
    const { data, error } = await client.rpc("donor_own_refund_entry_count", {
      p_posted_gift_ids: postedGiftIds.slice(from, from + GIFT_ID_BATCH),
    });

    if (error) {
      throw toApiHttpError(error, "Unable to verify returned gift amounts");
    }

    const parsed = wholeCents.safeParse(data);

    if (!parsed.success) {
      throw new ApiHttpError(500, "Unable to verify returned gift amounts");
    }

    total += parsed.data;
  }

  return total;
}

async function readGivingSnapshotOnce(
  client: RequestSessionClient,
): Promise<GivingSnapshot> {
  const history = await readGiftHistory(client);
  const lifetime = await settledLifetime(client);

  const refundableGiftIds = [
    ...new Set(
      history.postedGiftLines.flatMap((line) =>
        line.donation_id ? [line.posted_gift_id] : [],
      ),
    ),
  ].sort();

  const refundEntryCount = await postedRefundEntryCount(
    client,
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
  client: RequestSessionClient,
): Promise<GivingSnapshot> {
  let previous = await readGivingSnapshotOnce(client);

  for (let attempt = 1; attempt < GIVING_SNAPSHOT_ATTEMPTS; attempt += 1) {
    const next = await readGivingSnapshotOnce(client);

    if (next.key === previous.key) {
      return next;
    }

    previous = next;
  }

  throw new ApiHttpError(
    503,
    "Giving history changed while it was read. Try again.",
  );
}

const givingYearRowsSchema = z.array(
  z.object({ giving_year: z.number().int() }),
);

async function loadOwnGivingYears(
  sessionClient: RequestSessionClient,
): Promise<number[]> {
  const { data, error } = await sessionClient.rpc("donor_own_giving_years");

  if (error) {
    throw toApiHttpError(error, "Unable to load donor giving years");
  }

  const parsed = givingYearRowsSchema.safeParse(data ?? []);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Invalid donor giving year row");
  }

  return parsed.data.map((row) => row.giving_year);
}

export async function getDonorPortalSnapshot(input: {
  sessionClient: RequestSessionClient;
  profileId: string;
  tenantId: string;
  assignment?: PortalAssignment | null;
}): Promise<DonorPortalSnapshot> {
  const { profile: rawProfile, donor: rawDonor } =
    await resolveDonorPortalContext(
      input.sessionClient,
      input.profileId,
      input.tenantId,
    );

  const [
    givingSnapshot,
    pledgesResult,
    preferencesResult,
    avatarState,
    profilePolicies,
    donorPolicies,
    donationPolicies,
    pledgePolicies,
  ] = await Promise.all([
    readGivingSnapshot(input.sessionClient),
    input.sessionClient.rpc("donor_own_pledges", {
      p_limit: RECENT_PLEDGE_LIMIT + 1,
    }),
    input.sessionClient
      .from("donor_feed_preferences")
      .select(FEED_PREFERENCES_SELECT)
      .eq("tenant_id", input.tenantId)
      .eq("donor_id", rawDonor.id)
      .maybeSingle() as unknown as Promise<
      SupabaseResult<DonorPortalFeedPreferencesRow>
    >,
    readCurrentDonorAvatarState(input.sessionClient),
    input.assignment
      ? loadPortalFieldPolicy(input.sessionClient, "donor", "profiles")
      : Promise.resolve(null),
    input.assignment
      ? loadPortalFieldPolicy(input.sessionClient, "donor", "donors")
      : Promise.resolve(null),
    input.assignment
      ? loadPortalFieldPolicy(input.sessionClient, "donor", "donations")
      : Promise.resolve(null),
    input.assignment
      ? loadPortalFieldPolicy(input.sessionClient, "donor", "donor_pledges")
      : Promise.resolve(null),
  ]);

  if (pledgesResult.error) {
    throw toApiHttpError(
      pledgesResult.error,
      "Unable to load donor recurring gifts",
    );
  }

  const parsedPledges = z
    .array(donorPortalPledgeRowSchema)
    .safeParse(pledgesResult.data ?? []);

  if (!parsedPledges.success) {
    throw new ApiHttpError(500, "Unable to load donor recurring gifts");
  }

  const pledgeRows = parsedPledges.data;

  const recurringGiftsComplete = pledgeRows.length <= RECENT_PLEDGE_LIMIT;

  const rawPledges = pledgeRows
    .slice(0, RECENT_PLEDGE_LIMIT)
    .map(normalizeGiftTargets);

  if (preferencesResult.error && preferencesResult.error.code !== "PGRST116") {
    throw toApiHttpError(
      preferencesResult.error,
      "Unable to load donor preferences",
    );
  }

  let profile: DonorPortalProfileRow = rawProfile;

  if (input.assignment && profilePolicies) {
    const projected = projectPortalRow({
      surface: "donor",
      recordType: "profiles",
      purpose: "donor.portal.snapshot",
      policies: profilePolicies,
      assignment: input.assignment,
      readableFields: DONOR_PROJECTED_PROFILE_FIELDS,
      row: rawProfile as unknown as Record<string, unknown>,
    });

    profile = {
      id: rawProfile.id,
      email: (projected.email as string | null | undefined) ?? null,
      first_name: (projected.first_name as string | null | undefined) ?? null,
      last_name: (projected.last_name as string | null | undefined) ?? null,
      full_name: (projected.full_name as string | null | undefined) ?? null,
      display_name:
        (projected.display_name as string | null | undefined) ?? null,
      phone: (projected.phone as string | null | undefined) ?? null,
      avatar_url: (projected.avatar_url as string | null | undefined) ?? null,
    };
  }

  let donor: DonorPortalDonorRow = {
    ...rawDonor,
    giving_preferences: approvedGivingPreferences(rawDonor.giving_preferences),
    stripe_customer_configured: Boolean(
      rawDonor.stripe_customer_configured ?? rawDonor.stripe_customer_id,
    ),
    stripe_customer_id: null,
  };

  if (input.assignment && donorPolicies) {
    const projected = projectPortalRow({
      surface: "donor",
      recordType: "donors",
      purpose: "donor.portal.snapshot",
      policies: donorPolicies,
      assignment: input.assignment,
      readableFields: DONOR_PROJECTED_SELF_FIELDS,
      row: rawDonor as unknown as Record<string, unknown>,
    });

    donor = {
      id: rawDonor.id,
      tenant_id: rawDonor.tenant_id,
      status: rawDonor.status,
      joined_date: rawDonor.joined_date,
      receipt_email_frequency: rawDonor.receipt_email_frequency,
      default_update_frequency: rawDonor.default_update_frequency,
      do_not_contact: rawDonor.do_not_contact,
      do_not_email: rawDonor.do_not_email,
      giving_preferences: approvedGivingPreferences(
        rawDonor.giving_preferences,
      ),
      address: projected.address ?? null,
      stripe_customer_configured: Boolean(
        rawDonor.stripe_customer_configured ?? rawDonor.stripe_customer_id,
      ),
      name: (projected.name as string | null | undefined) ?? null,
      email: (projected.email as string | null | undefined) ?? null,
      phone: (projected.phone as string | null | undefined) ?? null,
      mobile: (projected.mobile as string | null | undefined) ?? null,
      preferred_contact:
        (projected.preferred_contact as string | null | undefined) ?? null,
      avatar_url: (projected.avatar_url as string | null | undefined) ?? null,
      location: (projected.location as string | null | undefined) ?? null,
      total_given: (projected.total_given as number | null | undefined) ?? null,
      first_gift_date:
        (projected.first_gift_date as string | null | undefined) ?? null,
      last_gift_date:
        (projected.last_gift_date as string | null | undefined) ?? null,
      last_gift_amount:
        (projected.last_gift_amount as number | null | undefined) ?? null,
      gift_count: (projected.gift_count as number | null | undefined) ?? null,
      frequency: (projected.frequency as string | null | undefined) ?? null,
      preferred_language:
        (projected.preferred_language as string | null | undefined) ?? null,
      has_active_pledge:
        (projected.has_active_pledge as boolean | null | undefined) ?? null,
    };
  }

  const {
    donations: rawDonations,
    postedGiftLines,
    donationsComplete,
    lifetime,
  } = givingSnapshot;

  const donations: DonorPortalDonationRow[] =
    input.assignment && donationPolicies
      ? rawDonations.map((donation) => {
          const projected = projectPortalRow({
            surface: "donor",
            recordType: "donations",
            purpose: "donor.portal.snapshot",
            policies: donationPolicies,
            assignment: input.assignment!,
            readableFields: DONOR_PROJECTED_DONATION_FIELDS,
            row: donation as unknown as Record<string, unknown>,
          });

          return {
            id: donation.id,
            status: donation.status,
            created_at: donation.created_at,
            intake_format: donation.intake_format,
            staged_gift: donation.staged_gift,
            fund: donation.fund,
            missionary: donation.missionary,
            lines: donation.lines,
            amount: typeof projected.amount === "number" ? projected.amount : 0,
            refund_amount:
              (projected.refund_amount as number | null | undefined) ?? null,
            currency: (projected.currency as string | null | undefined) ?? null,
            donation_type:
              (projected.donation_type as string | null | undefined) ?? null,
            payment_method:
              (projected.payment_method as string | null | undefined) ?? null,
            is_recurring:
              (projected.is_recurring as boolean | null | undefined) ?? null,
            recurring_interval:
              (projected.recurring_interval as string | null | undefined) ??
              null,
            gift_date:
              (projected.gift_date as string | null | undefined) ?? null,
            completed_at:
              (projected.completed_at as string | null | undefined) ?? null,
            processed_at:
              (projected.processed_at as string | null | undefined) ?? null,
          };
        })
      : rawDonations;

  const pledges: DonorPortalPledgeRow[] =
    input.assignment && pledgePolicies
      ? rawPledges.map((pledge) => {
          const projected = projectPortalRow({
            surface: "donor",
            recordType: "donor_pledges",
            purpose: "donor.portal.snapshot",
            policies: pledgePolicies,
            assignment: input.assignment!,
            readableFields: DONOR_PROJECTED_PLEDGE_FIELDS,
            row: pledge as unknown as Record<string, unknown>,
          });

          return {
            id: pledge.id,
            status: pledge.status,
            has_stripe_subscription: pledge.has_stripe_subscription,
            fund: pledge.fund,
            missionary: pledge.missionary,
            amount: typeof projected.amount === "number" ? projected.amount : 0,
            currency: (projected.currency as string | null | undefined) ?? null,
            frequency:
              (projected.frequency as string | null | undefined) ?? null,
            start_date:
              (projected.start_date as string | null | undefined) ?? null,
            end_date: (projected.end_date as string | null | undefined) ?? null,
            next_payment_date:
              (projected.next_payment_date as string | null | undefined) ??
              null,
            next_charge_at:
              (projected.next_charge_at as string | null | undefined) ?? null,
            payment_method:
              (projected.payment_method as string | null | undefined) ?? null,
            total_paid:
              (projected.total_paid as number | null | undefined) ?? null,
            total_expected:
              (projected.total_expected as number | null | undefined) ?? null,
            payments_completed:
              (projected.payments_completed as number | null | undefined) ??
              null,
            payments_remaining:
              (projected.payments_remaining as number | null | undefined) ??
              null,
          };
        })
      : rawPledges;

  const availableStatementYears =
    donationsComplete === false
      ? await loadOwnGivingYears(input.sessionClient)
      : [];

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
    availableStatementYears,
  };

  const postedGiftIds = postedGiftIdsShown(
    buildDonorPortalSnapshot(snapshotInput).donations,
    postedGiftLines,
  );

  const receiptFiles = await loadDonorReceiptFiles(input.sessionClient, {
    tenantId: input.tenantId,
    donorId: rawDonor.id,
    postedGiftIds,
  });

  return {
    ...buildDonorPortalSnapshot({ ...snapshotInput, receiptFiles }),
    donationsComplete,
    recurringGiftsComplete,
  };
}
