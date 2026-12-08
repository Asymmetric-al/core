import { type AuthenticatedContext } from "@asym/auth/context";
import { custodyImagePath } from "@asym/database/media-address";
import { NextResponse } from "next/server";

import { knownCurrency } from "./currency";
import { isAnonymousToRecipient, type GivingPreferences } from "./redaction";
import { toApiHttpError } from "../shared/http-errors";
import { loadPostedEffectiveLinesForTenant } from "../shared/line-based-gifts";
import {
  missionaryScope,
  resolveWorkspaceWorker,
  workspaceArgs,
} from "../shared/missionary-authority";
import { withPlatformOperation } from "../shared/with-operation";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

/**
 * Server-side, REDACTED "Partners" (donor relationships) list for the missionary
 * app, built on the server so a missionary client NEVER receives raw identity
 * for a donor who is anonymous to them.
 * Spec DONOR_ANONYMITY_GUEST_GIVING_SPEC §7.2 / §12.1. Business logic lives here;
 * the app route is a thin re-export.
 */

export interface MissionaryDonorAddress {
  street?: string;
  street2?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
}

export interface MissionaryDonorActivity {
  id: string;
  type: string;
  date: string;
  title: string;
  description?: string;
  amount?: number | null;
  currency: string | null;
  status?: string;
  gift_type?: string;
  note?: string;
}

export interface MissionaryRecurringDonation {
  id: string;
  amount: number;
  currency: string | null;
  frequency: string;
  status: string;
  start_date: string;
  end_date?: string;
  next_payment_date?: string;
  total_paid: number;
  total_expected: number;
  payments_completed: number;
  payments_remaining: number;
  payment_method?: string;
}

export interface MissionaryDonorRow {
  id: string;
  name: string;
  initials: string;
  type: "Individual" | "Organization" | "Church";
  status: "Active" | "Lapsed" | "New" | "At Risk";
  total_given: number | null;
  last_gift_date: string | null;
  last_gift_amount: number | null;
  frequency: string;
  email: string;
  phone: string;
  mobile?: string;
  work_phone?: string;
  preferred_contact: "email" | "phone" | "text" | null;
  avatar_url?: string;
  location: string;
  address: MissionaryDonorAddress;
  work_address?: MissionaryDonorAddress;
  website?: string;
  organization?: string;
  title?: string;
  joined_date: string;
  birthday?: string;
  anniversary?: string;
  spouse?: string;
  notes?: string;
  tags: string[];
  score: number;
  activities: MissionaryDonorActivity[];
  recurring_donations: MissionaryRecurringDonation[];
  has_active_pledge: boolean;
  /** True when redacted (donor is anonymous to this missionary). */
  is_anonymous: boolean;
}

export interface MissionaryDonorSourceRow {
  id: string;
  missionary_id?: string | null;
  ministry_assignment_id?: string | null;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  mobile?: string | null;
  work_phone?: string | null;
  preferred_contact?: string | null;
  avatar_url?: string | null;
  location?: string | null;
  address?: unknown;
  work_address?: unknown;
  website?: string | null;
  organization?: string | null;
  title?: string | null;
  type?: string | null;
  status?: string | null;
  total_given?: number | null;
  last_gift_date?: string | null;
  last_gift_amount?: number | null;
  frequency?: string | null;
  joined_date?: string | null;
  created_at?: string | null;
  birthday?: string | null;
  anniversary?: string | null;
  spouse?: string | null;
  notes?: string | null;
  tags?: string[] | null;
  score?: number | null;
  has_active_pledge?: boolean | null;
  giving_preferences?: GivingPreferences | null;
  donor_is_restricted_party?: boolean | null;
}

export interface DonorActivitySourceRow {
  id: string;
  donor_id: string | null;
  type?: string | null;
  date?: string | null;
  created_at: string;
  title: string;
  description?: string | null;
  amount?: number | null;
  status?: string | null;
  gift_type?: string | null;
  note?: string | null;
}

export interface DonorPledgeSourceRow {
  id: string;
  donor_id: string | null;
  missionary_id?: string | null;
  amount: number;
  currency?: string | null;
  frequency?: string | null;
  status?: string | null;
  start_date?: string | null;
  created_at: string;
  end_date?: string | null;
  next_payment_date?: string | null;
  total_paid: number;
  total_expected: number;
  payments_completed?: number | null;
  payments_remaining?: number | null;
  payment_method?: string | null;
}

const ANONYMOUS_DONOR_NAME = "Anonymous partner";

function normalizeDonorType(
  value: string | null | undefined,
): MissionaryDonorRow["type"] {
  const normalized = value?.toLowerCase();

  if (normalized === "organization" || normalized === "foundation") {
    return "Organization";
  }

  if (normalized === "church") {
    return "Church";
  }

  return "Individual";
}

function normalizeDonorStatus(
  value: string | null | undefined,
): MissionaryDonorRow["status"] {
  const normalized = value?.toLowerCase();

  if (normalized === "lapsed") {
    return "Lapsed";
  }

  if (normalized === "new") {
    return "New";
  }

  if (normalized === "at risk" || normalized === "at_risk") {
    return "At Risk";
  }

  return "Active";
}

function normalizeDonorAddress(value: unknown): MissionaryDonorAddress {
  if (!value || typeof value !== "object") {
    return {};
  }

  const record = value as Record<string, unknown>;
  const readString = (key: keyof MissionaryDonorAddress) => {
    const field = record[key];
    return typeof field === "string" ? field : undefined;
  };

  return {
    street: readString("street"),
    street2: readString("street2"),
    city: readString("city"),
    state: readString("state"),
    zip: readString("zip"),
    country: readString("country"),
  };
}

function normalizePreferredContact(
  value: string | null | undefined,
): MissionaryDonorRow["preferred_contact"] {
  return value === "email" || value === "phone" || value === "text"
    ? value
    : null;
}

function normalizeActivityStatus(
  value: string | null | undefined,
): string | undefined {
  if (!value) {
    return undefined;
  }

  switch (value.toLowerCase()) {
    case "failed":
      return "Failed";
    case "completed":
    case "done":
      return "Completed";
    case "pending":
      return "Pending";
    default:
      return value;
  }
}

function normalizeGiftType(value: string | null | undefined) {
  switch (value?.toLowerCase()) {
    case "online":
      return "Online";
    case "check":
      return "Check";
    case "cash":
      return "Cash";
    case "bank transfer":
    case "bank_transfer":
      return "Bank Transfer";
    case "stock":
      return "Stock";
    case "in-kind":
    case "in_kind":
      return "In-Kind";
    default:
      return undefined;
  }
}

function normalizeFrequency(value: string | null | undefined): string {
  switch (value?.toLowerCase()) {
    case "monthly":
      return "Monthly";
    case "quarterly":
      return "Quarterly";
    case "annually":
    case "annual":
    case "yearly":
      return "Annually";
    case "one-time":
    case "one_time":
    case "onetime":
      return "One-Time";
    default:
      return value ?? "One-Time";
  }
}

function createInitials(name: string | null | undefined) {
  return (
    (name ?? "")
      .split(" ")
      .map((part) => part[0] ?? "")
      .join("")
      .toUpperCase()
      .slice(0, 2) || "??"
  );
}

function mapActivity(
  activity: DonorActivitySourceRow,
): MissionaryDonorActivity {
  return {
    id: activity.id,
    type: activity.type ?? "note",
    date: activity.date ?? activity.created_at,
    title: activity.title,
    description: activity.description ?? undefined,
    amount: activity.amount == null ? undefined : null,
    currency: null,
    status: normalizeActivityStatus(activity.status),
    gift_type: normalizeGiftType(activity.gift_type),
    note: activity.note ?? undefined,
  };
}

function mapPledge(pledge: DonorPledgeSourceRow): MissionaryRecurringDonation {
  return {
    id: pledge.id,
    amount: pledge.amount,
    currency: knownCurrency(pledge.currency),
    frequency: normalizeFrequency(pledge.frequency ?? "Monthly"),
    status: pledge.status ?? "active",
    start_date: pledge.start_date ?? pledge.created_at,
    end_date: pledge.end_date ?? undefined,
    next_payment_date: pledge.next_payment_date ?? undefined,
    total_paid: pledge.total_paid,
    total_expected: pledge.total_expected,
    payments_completed: pledge.payments_completed ?? 0,
    payments_remaining: pledge.payments_remaining ?? 0,
    payment_method: pledge.payment_method ?? undefined,
  };
}

/** The earliest parseable date, as given; empty when there is none. */
function earliestDate(dates: Array<string | null | undefined>) {
  let earliest = "";
  let earliestTime = Number.POSITIVE_INFINITY;
  for (const date of dates) {
    if (!date) continue;
    const time = Date.parse(date);
    if (Number.isNaN(time) || time >= earliestTime) continue;
    earliest = date;
    earliestTime = time;
  }
  return earliest;
}

/**
 * Build the redacted donor rows for a missionary. Pure — unit-testable with no
 * DB. Scopes to the worker's key (`workerId`), then for each donor that is anonymous to
 * the recipient (§8.2 donor default; per-gift override lands with the Track B
 * column) strips EVERY identifier + free-text (name/email/phone/address/notes/
 * tags/activities), keeping only aggregate support stats (§7.2).
 */
export function buildMissionaryDonorRows(input: {
  workerId: string;
  donors: MissionaryDonorSourceRow[];
  activities: DonorActivitySourceRow[];
  pledges: DonorPledgeSourceRow[];
  postedGiftDatesByDonor?: ReadonlyMap<string, readonly string[]>;
}): MissionaryDonorRow[] {
  const activitiesByDonor = new Map<string, MissionaryDonorActivity[]>();
  for (const activity of input.activities) {
    if (!activity.donor_id) continue;
    const list = activitiesByDonor.get(activity.donor_id) ?? [];
    list.push(mapActivity(activity));
    activitiesByDonor.set(activity.donor_id, list);
  }

  // Gift dates, so "partner since" can't be later than their first gift.
  const giftDatesByDonor = new Map<string, string[]>();
  for (const activity of input.activities) {
    if (!activity.donor_id || !activity.amount || activity.amount <= 0) {
      continue;
    }
    const list = giftDatesByDonor.get(activity.donor_id) ?? [];
    list.push(activity.date ?? activity.created_at);
    giftDatesByDonor.set(activity.donor_id, list);
  }
  if (input.postedGiftDatesByDonor) {
    for (const [donorId, dates] of input.postedGiftDatesByDonor.entries()) {
      const list = giftDatesByDonor.get(donorId) ?? [];
      list.push(...dates);
      giftDatesByDonor.set(donorId, list);
    }
  }

  const pledgesByDonor = new Map<string, MissionaryRecurringDonation[]>();
  for (const pledge of input.pledges) {
    if (!pledge.donor_id) {
      continue;
    }
    const list = pledgesByDonor.get(pledge.donor_id) ?? [];
    list.push(mapPledge(pledge));
    pledgesByDonor.set(pledge.donor_id, list);
  }

  return input.donors
    .filter((donor) => donor.ministry_assignment_id === input.workerId)
    .map((donor) => {
      const anonymous = isAnonymousToRecipient({
        givingPreferences: donor.giving_preferences,
        restrictedParty: donor.donor_is_restricted_party,
      });
      const pledges = pledgesByDonor.get(donor.id) ?? [];

      // Support stats stay visible for both named and anonymous donors (§7.2).
      const stats = {
        id: donor.id,
        type: normalizeDonorType(donor.type),
        status: normalizeDonorStatus(donor.status),
        total_given: null,
        last_gift_date: donor.last_gift_date ?? null,
        last_gift_amount: null,
        frequency: normalizeFrequency(donor.frequency),
        score: donor.score ?? 0,
        recurring_donations: pledges,
        // From this missionary's pledges, not the stored (unmaintained) flag.
        has_active_pledge: pledges.some(
          (pledge) => pledge.status.toLowerCase() === "active",
        ),
        // A partner since their record, first pledge or first gift,
        // whichever came first.
        joined_date: earliestDate([
          donor.joined_date ?? donor.created_at,
          ...pledges.map((pledge) => pledge.start_date),
          ...(giftDatesByDonor.get(donor.id) ?? []),
        ]),
      };

      if (anonymous) {
        return {
          ...stats,
          name: ANONYMOUS_DONOR_NAME,
          initials: createInitials(ANONYMOUS_DONOR_NAME),
          email: "",
          phone: "",
          mobile: undefined,
          work_phone: undefined,
          preferred_contact: "email" as const,
          avatar_url: undefined,
          location: "",
          address: {},
          work_address: undefined,
          website: undefined,
          organization: undefined,
          title: undefined,
          birthday: undefined,
          anniversary: undefined,
          spouse: undefined,
          notes: undefined,
          tags: [],
          activities: [], // free-text / PII — never expose for anonymous donors
          recurring_donations: [],
          is_anonymous: true,
        };
      }

      return {
        ...stats,
        name: donor.name ?? donor.email ?? "Unnamed donor",
        initials: createInitials(donor.name ?? donor.email),
        email: donor.email ?? "",
        phone: donor.phone ?? "",
        mobile: donor.mobile ?? undefined,
        work_phone: donor.work_phone ?? undefined,
        preferred_contact: normalizePreferredContact(donor.preferred_contact),
        avatar_url:
          donor.avatar_url && !custodyImagePath(donor.avatar_url)
            ? donor.avatar_url
            : undefined,
        location: donor.location ?? "",
        address: normalizeDonorAddress(donor.address),
        work_address: donor.work_address
          ? normalizeDonorAddress(donor.work_address)
          : undefined,
        website: donor.website ?? undefined,
        organization: donor.organization ?? undefined,
        title: donor.title ?? undefined,
        birthday: donor.birthday ?? undefined,
        anniversary: donor.anniversary ?? undefined,
        spouse: donor.spouse ?? undefined,
        notes: donor.notes ?? undefined,
        tags: donor.tags ?? [],
        activities: activitiesByDonor.get(donor.id) ?? [],
        is_anonymous: false,
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

const DONOR_SELECT = `
  id, missionary_id, ministry_assignment_id, name, email, phone, mobile, work_phone, preferred_contact,
  avatar_url, location, address, work_address, website, organization, title,
  type, status, total_given, last_gift_date, last_gift_amount, frequency,
  joined_date, created_at, birthday, anniversary, spouse, notes, tags, score,
  has_active_pledge, giving_preferences, donor_is_restricted_party
`;

export interface MissionaryDonorRowsPage {
  donors: MissionaryDonorRow[];
  hasMore: boolean;
  nextOffset: number | null;
}

const DEFAULT_DONOR_PAGE_SIZE = 50;
const MAX_DONOR_PAGE_SIZE = 100;
const RELATED_ROWS_LIMIT = 2000;

function normalizePaginationInteger(
  value: number | null | undefined,
  fallback: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.trunc(value);
}

function normalizeLimit(value: number | null | undefined): number {
  const normalized = normalizePaginationInteger(value, DEFAULT_DONOR_PAGE_SIZE);
  return Math.min(Math.max(normalized, 1), MAX_DONOR_PAGE_SIZE);
}

function normalizeOffset(value: number | null | undefined): number {
  const normalized = normalizePaginationInteger(value, 0);
  return Math.max(normalized, 0);
}

function readPaginationNumber(searchParams: URLSearchParams, key: string) {
  const value = searchParams.get(key);
  if (value === null || value.trim() === "") {
    return null;
  }
  return Number(value);
}

function readDonorRowsPagination(searchParams: URLSearchParams) {
  return {
    limit: normalizeLimit(readPaginationNumber(searchParams, "limit")),
    offset: normalizeOffset(readPaginationNumber(searchParams, "offset")),
  };
}

/** Fetch + build the redacted donor rows for the authenticated missionary. */
export async function getMissionaryDonorRows(input: {
  assignmentId: string;
  supabaseAdmin: AdminSupabaseClient;
  profileId: string;
  tenantId: string;
  limit?: number | null;
  offset?: number | null;
}): Promise<MissionaryDonorRowsPage> {
  const limit = normalizeLimit(input.limit);
  const offset = normalizeOffset(input.offset);
  const donorFetchLimit = limit + 1;
  const donorFetchEnd = offset + donorFetchLimit - 1;
  const workerId = await resolveWorkspaceWorker(input.supabaseAdmin, input);

  const donorsRes = await input.supabaseAdmin
    .from("donors")
    .select(DONOR_SELECT)
    .eq("tenant_id", input.tenantId)
    .eq("ministry_assignment_id", workerId)
    .order("created_at", { ascending: false, nullsFirst: false })
    .order("id", { ascending: true })
    .range(offset, donorFetchEnd);

  if (donorsRes.error) {
    throw toApiHttpError(
      donorsRes.error,
      donorsRes.error.message || "Unable to load donors",
    );
  }

  const fetchedDonors = (donorsRes.data ??
    []) as unknown as MissionaryDonorSourceRow[];
  const pageDonors = fetchedDonors.slice(0, limit);
  const donorIds = pageDonors.map((donor) => donor.id);
  const hasMore = fetchedDonors.length > limit;

  if (donorIds.length === 0) {
    return {
      donors: [],
      hasMore: false,
      nextOffset: null,
    };
  }

  const [activitiesRes, pledgesRes, postedLines] = await Promise.all([
    input.supabaseAdmin
      .rpc("missionary_workspace_activities", {
        ...workspaceArgs(input),
        p_donor_ids: donorIds,
      })
      .select(
        "id, donor_id, type, date, created_at, title, description, amount, status, gift_type, note",
      )
      .order("date", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(RELATED_ROWS_LIMIT),
    input.supabaseAdmin
      .from("donor_pledges")
      .select(
        "id, donor_id, missionary_id, amount, currency, frequency, status, start_date, created_at, end_date, next_payment_date, total_paid, total_expected, payments_completed, payments_remaining, payment_method",
      )
      .eq("tenant_id", input.tenantId)
      .eq("missionary_id", workerId)
      .in("donor_id", donorIds)
      // Newest first, so each partner's current commitment is the one the
      // monthly total counts (matching the dashboard).
      .order("created_at", { ascending: false })
      .limit(RELATED_ROWS_LIMIT),
    loadPostedEffectiveLinesForTenant(input.supabaseAdmin, {
      tenantId: input.tenantId,
      missionaryId: workerId,
    }),
  ]);

  if (activitiesRes.error) {
    throw toApiHttpError(
      activitiesRes.error,
      activitiesRes.error.message || "Unable to load donor activities",
    );
  }

  if (pledgesRes.error) {
    throw toApiHttpError(
      pledgesRes.error,
      pledgesRes.error.message || "Unable to load recurring donations",
    );
  }

  const postedGifts = new Map<
    string,
    { donorId: string | null; amountCents: number; giftDate: string | null }
  >();
  for (const line of postedLines) {
    const existing = postedGifts.get(line.posted_gift_id);
    if (existing) {
      existing.amountCents += Math.max(0, line.effective_amount_cents);
      if (line.is_anonymous) existing.donorId = null;
    } else {
      postedGifts.set(line.posted_gift_id, {
        donorId: line.is_anonymous ? null : line.donor_id,
        amountCents: Math.max(0, line.effective_amount_cents),
        giftDate: line.gift_date || line.posted_at || null,
      });
    }
  }

  const postedGiftDatesByDonor = new Map<string, string[]>();
  const latestPostedDateByDonor = new Map<string, string>();
  for (const gift of postedGifts.values()) {
    if (!gift.donorId || gift.amountCents <= 0 || !gift.giftDate) continue;
    const dates = postedGiftDatesByDonor.get(gift.donorId) ?? [];
    dates.push(gift.giftDate);
    postedGiftDatesByDonor.set(gift.donorId, dates);
    const prev = latestPostedDateByDonor.get(gift.donorId);
    if (!prev || gift.giftDate.localeCompare(prev) > 0) {
      latestPostedDateByDonor.set(gift.donorId, gift.giftDate);
    }
  }

  const enrichedDonors = pageDonors.map((donor) => {
    const latestPosted = latestPostedDateByDonor.get(donor.id);
    if (!latestPosted) return donor;
    const latestDate =
      !donor.last_gift_date ||
      latestPosted.localeCompare(donor.last_gift_date) > 0
        ? latestPosted
        : donor.last_gift_date;
    return {
      ...donor,
      last_gift_date: latestDate,
    };
  });

  const donors = buildMissionaryDonorRows({
    workerId,
    donors: enrichedDonors,
    activities: (activitiesRes.data ??
      []) as unknown as DonorActivitySourceRow[],
    pledges: (pledgesRes.data ?? []) as unknown as DonorPledgeSourceRow[],
    postedGiftDatesByDonor,
  });

  return {
    donors,
    hasMore,
    nextOffset: hasMore ? offset + limit : null,
  };
}

export const GET = withPlatformOperation(
  async ({ supabaseAdmin, auth, request }) => {
    const ctx = auth as AuthenticatedContext;
    const pagination = readDonorRowsPagination(request.nextUrl.searchParams);
    const page = await getMissionaryDonorRows({
      supabaseAdmin,
      ...missionaryScope(ctx),
      ...pagination,
    });
    return NextResponse.json(page);
  },
  { roleClasses: ["missionary"] },
);
