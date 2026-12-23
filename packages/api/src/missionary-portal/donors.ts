import { getAuthContext } from "@asym/auth/context";
import { custodyImagePath } from "@asym/database/media-address";
import { NextResponse } from "next/server";
import { z } from "zod";

import { knownCurrency } from "./currency";
import { isAnonymousToRecipient } from "./redaction";
import type { GivingPreferences } from "./redaction";
import { loadPortalFieldPolicy, projectPortalRow } from "../projection/portal";
import type { PortalAssignment } from "../projection/portal";
import { logApiError, toApiHttpError } from "../shared/http-errors";
import { loadPostedEffectiveLinesForMissionary } from "../shared/line-based-gifts";
import {
  missionaryScope,
  resolveWorkspaceWorker,
} from "../shared/missionary-authority";
import { readAllPages } from "../shared/read-all-pages";
import { withOperation } from "../shared/with-operation";

import type { RequestSessionClient } from "../shared/request-session-client";
import type { Json } from "@asym/database/types";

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
  date: string | null;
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
  start_date: string | null;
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
  type: "Individual" | "Organization" | "Church" | null;
  status: "Active" | "Lapsed" | "New" | "At Risk";
  total_given: number | null;
  last_gift_date: string | null;
  last_gift_amount: number | null;
  has_gift_history: boolean | null;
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
  is_anonymous: boolean;
}

export type MissionaryDonorSourceRow = {
  id: string;
  ministry_assignment_id?: string | null;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  mobile?: string | null;
  work_phone?: string | null;
  preferred_contact?: string | null;
  avatar_url?: string | null;
  location?: string | null;
  address?: Json;
  work_address?: Json;
  website?: string | null;
  organization?: string | null;
  title?: string | null;
  type?: string | null;
  status?: string | null;
  total_given?: number | null;
  last_gift_date?: string | null;
  last_gift_amount?: number | null;
  has_gift_history?: boolean | null;
  frequency?: string | null;
  joined_date?: string | null;
  first_gift_date?: string | null;
  created_at?: string | null;
  birthday?: string | null;
  anniversary?: string | null;
  spouse?: string | null;
  notes?: string | null;
  tags?: string[] | null;
  score?: number | null;
  has_active_pledge?: boolean | null;
  giving_preferences?: GivingPreferences | Json | null;
  donor_is_restricted_party?: boolean | null;
  named_to_worker?: boolean | null;
};

export interface DonorActivitySourceRow {
  id: string;
  donor_id: string | null;
  type?: string | null;
  date?: string | null;
  created_at: string | null;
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
  created_at: string | null;
  end_date?: string | null;
  next_payment_date?: string | null;
  total_paid: number;
  total_expected: number;
  payments_completed?: number | null;
  payments_remaining?: number | null;
  payment_method?: string | null;
}

const ANONYMOUS_DONOR_NAME = "Anonymous partner";

const PROJECTED_PARTNER_FIELDS = [
  "name",
  "email",
  "phone",
  "mobile",
  "work_phone",
  "preferred_contact",
  "avatar_url",
  "location",
  "address",
  "website",
  "organization",
  "title",
  "birthday",
  "anniversary",
  "spouse",
  "notes",
  "tags",
  "total_given",
  "last_gift_date",
  "last_gift_amount",
  "first_gift_date",
  "frequency",
  "has_active_pledge",
] as const;

const PARTNER_IDENTITY_FIELDS = [
  "name",
  "email",
  "phone",
  "mobile",
  "work_phone",
  "preferred_contact",
  "avatar_url",
  "location",
  "address",
  "website",
  "organization",
  "title",
  "birthday",
  "anniversary",
  "spouse",
  "notes",
  "tags",
] as const;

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

  return normalized === "individual" ? "Individual" : null;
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

const missionaryDonorAddressSchema = z.object({
  street: z.string().optional().catch(undefined),
  street2: z.string().optional().catch(undefined),
  city: z.string().optional().catch(undefined),
  state: z.string().optional().catch(undefined),
  zip: z.string().optional().catch(undefined),
  country: z.string().optional().catch(undefined),
});

function normalizeDonorAddress(
  value: Json | undefined,
): MissionaryDonorAddress {
  const parsed = missionaryDonorAddressSchema.safeParse(value);

  if (!parsed.success) {
    return {};
  }

  return parsed.data;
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
    case "failed": {
      return "Failed";
    }

    case "completed":
    case "done": {
      return "Completed";
    }

    case "pending": {
      return "Pending";
    }

    default: {
      return value;
    }
  }
}

function normalizeGiftType(
  value: string | null | undefined,
): string | undefined {
  if (!value) {
    return undefined;
  }

  switch (value.toLowerCase()) {
    case "online": {
      return "Online";
    }

    case "check": {
      return "Check";
    }

    case "cash": {
      return "Cash";
    }

    case "bank transfer":
    case "bank_transfer": {
      return "Bank Transfer";
    }

    case "stock": {
      return "Stock";
    }

    case "in-kind":
    case "in_kind": {
      return "In-Kind";
    }

    default: {
      return undefined;
    }
  }
}

function normalizeFrequency(value: string | null | undefined): string {
  if (value === null || value === undefined) {
    return "";
  }

  switch (value.toLowerCase()) {
    case "monthly": {
      return "Monthly";
    }

    case "quarterly": {
      return "Quarterly";
    }

    case "annually":
    case "annual":
    case "yearly": {
      return "Annually";
    }

    case "one-time":
    case "one_time":
    case "onetime": {
      return "One-Time";
    }

    default: {
      return value;
    }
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
    amount:
      activity.amount === null || activity.amount === undefined
        ? undefined
        : null,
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

function earliestDate(dates: (string | null | undefined)[]) {
  let earliest = "";
  let earliestTime = Number.POSITIVE_INFINITY;

  for (const date of dates) {
    if (!date) {
      continue;
    }

    const time = Date.parse(date);

    if (Number.isNaN(time) || time >= earliestTime) {
      continue;
    }

    earliest = date;
    earliestTime = time;
  }

  return earliest;
}

export function buildMissionaryDonorRows(input: {
  workerId: string;
  donors: MissionaryDonorSourceRow[];
  activities: DonorActivitySourceRow[];
  pledges: DonorPledgeSourceRow[];
  postedGiftDatesByDonor?: ReadonlyMap<string, readonly string[]>;
}): MissionaryDonorRow[] {
  const activitiesByDonor = new Map<string, MissionaryDonorActivity[]>();

  for (const activity of input.activities) {
    if (!activity.donor_id) {
      continue;
    }

    const list = activitiesByDonor.get(activity.donor_id) ?? [];
    list.push(mapActivity(activity));
    activitiesByDonor.set(activity.donor_id, list);
  }

  const giftDatesByDonor = new Map<string, (string | null)[]>();

  for (const activity of input.activities) {
    if (
      !activity.donor_id ||
      activity.amount === null ||
      activity.amount === undefined ||
      activity.amount <= 0
    ) {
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
    .filter(
      (donor) =>
        donor.ministry_assignment_id === undefined ||
        donor.ministry_assignment_id === input.workerId,
    )
    .map((donor) => {
      const anonymous = isAnonymousToRecipient({
        namedToWorker: donor.named_to_worker,
        restrictedParty: donor.donor_is_restricted_party,
      });

      const pledges = pledgesByDonor.get(donor.id) ?? [];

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
        has_active_pledge: pledges.some(
          (pledge) => pledge.status.toLowerCase() === "active",
        ),
        joined_date: earliestDate([
          donor.joined_date ?? donor.first_gift_date ?? donor.created_at,
          ...pledges.map((pledge) => pledge.start_date),
          ...(giftDatesByDonor.get(donor.id) ?? []),
        ]),
      };

      if (anonymous) {
        return {
          ...stats,
          type: null,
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
          activities: [],
          recurring_donations: [],
          has_gift_history: null,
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
        work_address: undefined,
        website: donor.website ?? undefined,
        organization: donor.organization ?? undefined,
        title: donor.title ?? undefined,
        birthday: donor.birthday ?? undefined,
        anniversary: donor.anniversary ?? undefined,
        spouse: donor.spouse ?? undefined,
        notes: donor.notes ?? undefined,
        tags: donor.tags ?? [],
        activities: activitiesByDonor.get(donor.id) ?? [],
        has_gift_history: donor.has_gift_history ?? null,
        is_anonymous: false,
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

export interface MissionaryDonorRowsPage {
  donors: MissionaryDonorRow[];
  hasMore: boolean;
  nextOffset: number | null;
}

const OLDER_FORMAT_GIFT_STATUSES = ["completed", "refunded"];

const DEFAULT_DONOR_PAGE_SIZE = 50;
const MAX_DONOR_PAGE_SIZE = 100;

async function readRelatedRows<T>(
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{
    data: T[] | null;
    error: { code?: string; message: string } | null;
  }>,
  fallbackMessage: string,
): Promise<T[]> {
  return await readAllPages<T>(async (from, to) => {
    const { data, error } = await page(from, to);

    if (error) {
      throw toApiHttpError(error, fallbackMessage);
    }

    return { data: data ?? [], error: null };
  });
}

async function loadOlderFormatGifts(
  input: { sessionClient: RequestSessionClient; tenantId: string },
  donorIds: string[],
) {
  try {
    return await readRelatedRows<{ donor_id: string | null }>(
      (from, to) =>
        input.sessionClient
          .rpc("missionary_own_legacy_gifts")
          .select("id, donor_id")
          .eq("tenant_id", input.tenantId)
          .in("donor_id", donorIds)
          .in("status", OLDER_FORMAT_GIFT_STATUSES)
          .order("id", { ascending: true })
          .range(from, to),
      "Unable to load gift history",
    );
  } catch (error) {
    logApiError("missionary.partners.gift-history", error);

    return null;
  }
}

function normalizePaginationInteger(
  value: number | null | undefined,
  fallback: number,
): number {
  if (value === null || value === undefined || !Number.isFinite(value)) {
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

export async function getMissionaryDonorRows(input: {
  assignmentId: string;
  sessionClient: RequestSessionClient;
  profileId: string;
  tenantId: string;
  assignment?: PortalAssignment | null;
  limit?: number | null;
  offset?: number | null;
}): Promise<MissionaryDonorRowsPage> {
  const limit = normalizeLimit(input.limit);
  const offset = normalizeOffset(input.offset);
  const donorFetchLimit = limit + 1;
  const workerId = await resolveWorkspaceWorker(input.sessionClient, input);

  const effectiveAssignment: PortalAssignment = input.assignment ?? {
    assignmentId: input.assignmentId,
    userId: input.profileId,
    tenantId: input.tenantId,
    revision: "1",
    membershipRole: "missionary",
    staffRole: null,
    isTenantAdmin: false,
  };

  const donorsRes = await input.sessionClient
    .rpc("missionary_own_partners", {
      p_limit: donorFetchLimit,
      p_offset: offset,
    })
    .order("created_at", { ascending: false, nullsFirst: false })
    .order("id", { ascending: true });

  if (donorsRes.error) {
    throw toApiHttpError(donorsRes.error, "Unable to load donors");
  }

  const fetchedDonors: MissionaryDonorSourceRow[] = donorsRes.data ?? [];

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

  const [activities, pledges, postedLines, olderFormatGifts, donorPolicies] =
    await Promise.all([
      readRelatedRows<DonorActivitySourceRow>(
        (from, to) =>
          input.sessionClient
            .rpc("missionary_own_donor_activities", {
              p_donor_ids: donorIds,
            })
            .select(
              "id, donor_id, type, date, created_at, title, description, amount, status, gift_type, note",
            )
            .order("date", { ascending: false, nullsFirst: false })
            .order("created_at", { ascending: false })
            .order("id", { ascending: true })
            .range(from, to),
        "Unable to load donor activities",
      ),
      readRelatedRows<DonorPledgeSourceRow>(
        (from, to) =>
          input.sessionClient
            .from("donor_pledges")
            .select(
              "id, donor_id, missionary_id, amount, currency, frequency, status, start_date, created_at, end_date, next_payment_date, total_paid, total_expected, payments_completed, payments_remaining, payment_method",
            )
            .eq("tenant_id", input.tenantId)
            .eq("missionary_id", workerId)
            .in("donor_id", donorIds)
            .order("created_at", { ascending: false })
            .order("id", { ascending: true })
            .range(from, to),
        "Unable to load recurring donations",
      ),
      loadPostedEffectiveLinesForMissionary(input.sessionClient),
      loadOlderFormatGifts(input, donorIds),
      loadPortalFieldPolicy(input.sessionClient, "missionary", "donors"),
    ]);

  const postedGifts = new Map<
    string,
    { donorId: string | null; amountCents: number; giftDate: string | null }
  >();

  for (const line of postedLines) {
    const lineDonorId = line.is_anonymous ? null : line.donor_id || null;
    const existing = postedGifts.get(line.posted_gift_id);

    if (existing) {
      existing.amountCents += Math.max(0, line.effective_amount_cents);

      if (line.is_anonymous) {
        existing.donorId = null;
      }
    } else {
      postedGifts.set(line.posted_gift_id, {
        donorId: lineDonorId,
        amountCents: Math.max(0, line.effective_amount_cents),
        giftDate: line.gift_date || line.posted_at || null,
      });
    }
  }

  const postedGiftDatesByDonor = new Map<string, string[]>();
  const latestPostedDateByDonor = new Map<string, string>();

  const donorsWithGifts = new Set(
    [
      ...(olderFormatGifts ?? []),
      ...activities.filter((activity) => activity.type === "gift"),
    ].map((gift) => gift.donor_id),
  );

  const noGiftsAnswer = olderFormatGifts ? false : null;

  for (const gift of postedGifts.values()) {
    if (!gift.donorId) {
      continue;
    }

    donorsWithGifts.add(gift.donorId);

    if (gift.amountCents <= 0 || !gift.giftDate) {
      continue;
    }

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

    const merged: MissionaryDonorSourceRow = latestPosted
      ? {
          ...donor,
          ministry_assignment_id: workerId,
          last_gift_date:
            !donor.last_gift_date ||
            latestPosted.localeCompare(donor.last_gift_date) > 0
              ? latestPosted
              : donor.last_gift_date,
        }
      : { ...donor, ministry_assignment_id: workerId };

    const anonymous = isAnonymousToRecipient({
      namedToWorker: merged.named_to_worker,
      restrictedParty: merged.donor_is_restricted_party,
    });

    const projected = projectPortalRow({
      surface: "missionary",
      recordType: "donors",
      purpose: "missionary.partners.list",
      policies: donorPolicies,
      assignment: effectiveAssignment,
      readableFields: PROJECTED_PARTNER_FIELDS,
      anonymous,
      identityFields: PARTNER_IDENTITY_FIELDS,
      row: merged,
    });

    return {
      id: merged.id,
      ministry_assignment_id: workerId,
      first_gift_date: projected.first_gift_date ?? null,
      address: projected.address ?? {},
      title: projected.title ?? null,
      notes: projected.notes ?? null,
      tags: Array.isArray(projected.tags) ? projected.tags : [],
      named_to_worker: merged.named_to_worker ?? null,
      donor_is_restricted_party: merged.donor_is_restricted_party,
      name: projected.name ?? null,
      email: projected.email ?? null,
      phone: projected.phone ?? null,
      mobile: projected.mobile ?? null,
      work_phone: projected.work_phone ?? null,
      preferred_contact: projected.preferred_contact ?? null,
      avatar_url: projected.avatar_url ?? null,
      location: projected.location ?? null,
      website: projected.website ?? null,
      organization: projected.organization ?? null,
      birthday: projected.birthday ?? null,
      anniversary: projected.anniversary ?? null,
      spouse: projected.spouse ?? null,
      total_given: projected.total_given ?? null,
      last_gift_date: projected.last_gift_date ?? null,
      last_gift_amount: projected.last_gift_amount ?? null,
      has_gift_history: Object.hasOwn(projected, "last_gift_date")
        ? donorsWithGifts.has(merged.id) || noGiftsAnswer
        : null,
      frequency: projected.frequency ?? null,
      has_active_pledge: projected.has_active_pledge ?? null,
    };
  });

  const donors = buildMissionaryDonorRows({
    workerId,
    donors: enrichedDonors,
    activities,
    pledges,
    postedGiftDatesByDonor,
  });

  return {
    donors,
    hasMore,
    nextOffset: hasMore ? offset + limit : null,
  };
}

export function createDonorsGet(readAuth = getAuthContext) {
  return withOperation(
    async ({ sessionClient, auth, request }) => {
      const ctx = auth;
      const pagination = readDonorRowsPagination(request.nextUrl.searchParams);

      const page = await getMissionaryDonorRows({
        sessionClient,
        ...missionaryScope(ctx),
        assignment: ctx.assignment,
        ...pagination,
      });

      return NextResponse.json(page);
    },
    { roleClasses: ["missionary"] },
    { readAuth },
  );
}

export const GET = createDonorsGet();
