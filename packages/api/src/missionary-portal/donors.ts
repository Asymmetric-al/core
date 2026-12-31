import { getAuthContext } from "@asym/auth/context";
import { custodyImagePath } from "@asym/database/media-address";
import { PartnerGift } from "@asym/database/partner-gift";
import { NextResponse } from "next/server";
import { z } from "zod";

import { knownCurrency } from "./currency";
import { readMonthlySupport } from "./monthly-support";
import { byNewestPledge, readOwnPledges } from "./own-pledges";
import { isAnonymousToRecipient } from "./redaction";
import type { GivingPreferences } from "./redaction";
import { loadPortalFieldPolicy, projectPortalRow } from "../projection/portal";
import type { PortalAssignment } from "../projection/portal";
import { logApiError, toApiHttpError } from "../shared/http-errors";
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
}

export type ContactWish = "no_contact" | "no_email";

export interface MissionaryDonorRow {
  id: string;
  name: string;
  initials: string;
  type: "Person" | "Household" | "Organization" | "Church" | null;
  status: "Active" | "Lapsed" | "New" | "At Risk";
  total_given: number | null;
  last_gift_date: string | null;
  last_gift_amount: number | null;
  has_gift_history: boolean | null;
  updates_removed: boolean | null;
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
  legal_name?: string;
  org_type?: string;
  title?: string;
  joined_date: string;
  birthday?: string;
  anniversary?: string;
  notes?: string;
  tags: string[];
  score: number;
  activities: MissionaryDonorActivity[];
  recurring_donations: MissionaryRecurringDonation[];
  has_active_pledge: boolean;
  is_anonymous: boolean;
  own_partner: boolean;
  can_edit: boolean;
  contact_wish: ContactWish | null;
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
  party_kind?: string | null;
  org_type?: string | null;
  legal_name?: string | null;
  title?: string | null;
  status?: string | null;
  total_given?: number | null;
  last_gift_date?: string | null;
  last_gift_amount?: number | null;
  has_gift_history?: boolean | null;
  updates_removed?: boolean | null;
  frequency?: string | null;
  joined_date?: string | null;
  first_gift_date?: string | null;
  created_at?: string | null;
  birthday?: string | null;
  anniversary?: string | null;
  notes?: string | null;
  tags?: string[] | null;
  score?: number | null;
  has_active_pledge?: boolean | null;
  giving_preferences?: GivingPreferences | Json | null;
  donor_is_restricted_party?: boolean | null;
  named_to_worker?: boolean | null;
  own_partner?: boolean | null;
  can_edit?: boolean | null;
  contact_wish?: string | null;
  list_mark?: string | null;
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
  "title",
  "birthday",
  "anniversary",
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
  "title",
  "birthday",
  "anniversary",
  "notes",
  "tags",
] as const;

const PROJECTED_PARTY_FIELDS = ["party_kind"] as const;

const PROJECTED_ORG_PROFILE_FIELDS = ["org_type", "legal_name"] as const;

function partnerType(
  donor: MissionaryDonorSourceRow,
): MissionaryDonorRow["type"] {
  if (donor.party_kind === "person") {
    return "Person";
  }

  if (donor.party_kind === "household") {
    return "Household";
  }

  if (donor.party_kind === "org") {
    return donor.org_type === "church" ? "Church" : "Organization";
  }

  return null;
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

function normalizeContactWish(
  value: string | null | undefined,
): ContactWish | null {
  return value === "no_contact" || value === "no_email" ? value : null;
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

type PartnerIdentity = Pick<
  MissionaryDonorRow,
  "id" | "name" | "email" | "avatar_url"
>;

function isAnonymousPartner(donor: MissionaryDonorSourceRow) {
  return isAnonymousToRecipient({
    namedToWorker: donor.named_to_worker,
    restrictedParty: donor.donor_is_restricted_party,
  });
}

function partnerIdentity(donor: MissionaryDonorSourceRow) {
  const anonymous = isAnonymousPartner(donor);

  const fields: PartnerIdentity = {
    id: donor.id,
    name: anonymous
      ? ANONYMOUS_DONOR_NAME
      : (donor.name ?? donor.email ?? "Unnamed donor"),
    email: anonymous ? "" : (donor.email ?? ""),
    avatar_url:
      !anonymous && donor.avatar_url && !custodyImagePath(donor.avatar_url)
        ? donor.avatar_url
        : undefined,
  };

  return { anonymous, fields };
}

function byPartnerName(left: PartnerIdentity, right: PartnerIdentity) {
  return left.name.localeCompare(right.name);
}

export function buildMissionaryDonorRows(input: {
  workerId: string;
  donors: MissionaryDonorSourceRow[];
  activities: DonorActivitySourceRow[];
  pledges: DonorPledgeSourceRow[];
  monthlyDonorIds: readonly string[];
  firstPostedGiftByDonor?: ReadonlyMap<string, string>;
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
    list.push(activity.date?.slice(0, 10) ?? activity.created_at);
    giftDatesByDonor.set(activity.donor_id, list);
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

  const monthlyDonorIds = new Set(input.monthlyDonorIds);

  return input.donors
    .filter(
      (donor) =>
        donor.ministry_assignment_id === undefined ||
        donor.ministry_assignment_id === input.workerId,
    )
    .map((donor) => {
      const { anonymous, fields } = partnerIdentity(donor);
      const pledges = pledgesByDonor.get(donor.id) ?? [];

      const stats = {
        ...fields,
        type: partnerType(donor),
        status: normalizeDonorStatus(donor.status),
        total_given: null,
        last_gift_date: donor.last_gift_date ?? null,
        last_gift_amount: null,
        frequency: normalizeFrequency(donor.frequency),
        score: donor.score ?? 0,
        recurring_donations: pledges,
        has_active_pledge: anonymous
          ? donor.has_active_pledge === true
          : monthlyDonorIds.has(donor.id),
        own_partner: donor.own_partner === true,
        can_edit: !anonymous && donor.can_edit === true,
        joined_date: earliestDate([
          donor.joined_date ?? donor.first_gift_date ?? donor.created_at,
          ...pledges.map((pledge) => pledge.start_date),
          ...(giftDatesByDonor.get(donor.id) ?? []),
          input.firstPostedGiftByDonor?.get(donor.id),
        ]),
      };

      if (anonymous) {
        return {
          ...stats,
          type: null,
          initials: createInitials(fields.name),
          phone: "",
          mobile: undefined,
          work_phone: undefined,
          preferred_contact: "email" as const,
          location: "",
          address: {},
          work_address: undefined,
          website: undefined,
          title: undefined,
          birthday: undefined,
          anniversary: undefined,
          notes: undefined,
          tags: [],
          activities: [],
          recurring_donations: [],
          has_gift_history: null,
          contact_wish: null,
          updates_removed: null,
          is_anonymous: true,
        };
      }

      return {
        ...stats,
        initials: createInitials(donor.name ?? donor.email),
        phone: donor.phone ?? "",
        mobile: donor.mobile ?? undefined,
        work_phone: donor.work_phone ?? undefined,
        preferred_contact: normalizePreferredContact(donor.preferred_contact),
        location: donor.location ?? "",
        address: normalizeDonorAddress(donor.address),
        work_address: undefined,
        website: donor.website ?? undefined,
        legal_name:
          donor.party_kind === "org"
            ? (donor.legal_name ?? undefined)
            : undefined,
        org_type:
          donor.party_kind === "org"
            ? (donor.org_type ?? undefined)
            : undefined,
        title: donor.title ?? undefined,
        birthday: donor.birthday ?? undefined,
        anniversary: donor.anniversary ?? undefined,
        notes: donor.notes ?? undefined,
        tags: donor.tags ?? [],
        activities: activitiesByDonor.get(donor.id) ?? [],
        has_gift_history: donor.has_gift_history ?? null,
        contact_wish: normalizeContactWish(donor.contact_wish),
        updates_removed: donor.updates_removed ?? null,
        is_anonymous: false,
      };
    })
    .sort(byPartnerName);
}

export interface MissionaryDonorRowsPage {
  donors: MissionaryDonorRow[];
  hasMore: boolean;
  nextOffset: number | null;
  listMark: string | null;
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

async function readGivers<T extends { donor_id: string | null }>(
  read: () => Promise<T[]>,
) {
  try {
    return await read();
  } catch (error) {
    logApiError("missionary.partners.gift-history", error);

    return null;
  }
}

async function readGiftHistory(
  input: { sessionClient: RequestSessionClient; tenantId: string },
  {
    withoutDateIds,
    namedDonorIds,
  }: { withoutDateIds: string[]; namedDonorIds: string[] },
) {
  const lastGiftDates = new Map<string, string>();

  const [posted, olderFormat] = await Promise.all([
    withoutDateIds.length === 0
      ? []
      : readGivers(async () => {
          const { data, error } = await input.sessionClient.rpc(
            "missionary_partners_with_gifts",
            { p_donor_ids: withoutDateIds },
          );

          if (error) {
            throw toApiHttpError(error, "Unable to load gift history");
          }

          return data;
        }),
    namedDonorIds.length === 0
      ? []
      : readGivers(
          async () =>
            await readRelatedRows(
              (from, to) =>
                input.sessionClient
                  .rpc("missionary_own_legacy_gifts")
                  .select(
                    "id, donor_id, gift_date, amount, refund_amount, status",
                  )
                  .eq("tenant_id", input.tenantId)
                  .in("donor_id", namedDonorIds)
                  .in("status", OLDER_FORMAT_GIFT_STATUSES)
                  .order("id", { ascending: true })
                  .range(from, to),
              "Unable to load gift history",
            ),
        ),
  ]);

  for (const gift of olderFormat ?? []) {
    if (
      gift.donor_id &&
      gift.status === "completed" &&
      gift.amount > (gift.refund_amount ?? 0) &&
      PartnerGift.shape.gift_date.safeParse(gift.gift_date).success &&
      gift.gift_date > (lastGiftDates.get(gift.donor_id) ?? "")
    ) {
      lastGiftDates.set(gift.donor_id, gift.gift_date);
    }
  }

  return {
    givers: [...(posted ?? []), ...(olderFormat ?? [])],
    lastGiftDates,
    complete: posted !== null && olderFormat !== null,
  };
}

async function readPartnerKinds(
  sessionClient: RequestSessionClient,
  donorIds: string[],
) {
  const { data, error } = await sessionClient.rpc("missionary_partner_kinds", {
    p_donor_ids: donorIds,
  });

  if (error) {
    throw toApiHttpError(error, "Unable to load partner kinds");
  }

  return new Map(data.map((row) => [row.donor_id, row]));
}

async function readRemovedReaders(
  sessionClient: RequestSessionClient,
  donorIds: string[],
) {
  const { data, error } = await sessionClient.rpc(
    "missionary_removed_update_readers",
    { p_donor_ids: donorIds },
  );

  if (error) {
    logApiError("missionary.partners.removed-readers", error);

    return null;
  }

  return new Set(data.map((row) => row.donor_id));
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

interface DonorRowsInput {
  assignmentId: string;
  sessionClient: RequestSessionClient;
  profileId: string;
  tenantId: string;
  assignment?: PortalAssignment | null;
  limit?: number | null;
  offset?: number | null;
}

async function readPartnerPage(
  input: DonorRowsInput,
  view: "list" | "task-picker",
) {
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

  const partners = input.sessionClient
    .rpc("missionary_supporters", {
      p_limit: donorFetchLimit,
      p_offset: offset,
    })
    .order("place", { ascending: true });

  const donorsRes = await (view === "task-picker"
    ? partners.select(
        "place, id, name, email, avatar_url, named_to_worker, donor_is_restricted_party, own_partner",
      )
    : partners.select(
        "place, id, name, email, phone, mobile, work_phone, preferred_contact, avatar_url, location, website, birthday, anniversary, contact_wish, first_gift_date, last_gift_date, frequency, has_active_pledge, created_at, donor_is_restricted_party, named_to_worker, own_partner, can_edit, list_mark",
      ));

  if (donorsRes.error) {
    throw toApiHttpError(donorsRes.error, "Unable to load donors");
  }

  const rows: MissionaryDonorSourceRow[] = donorsRes.data ?? [];

  const fetchedDonors =
    view === "task-picker" ? rows.filter((row) => row.own_partner) : rows;

  const pageDonors = fetchedDonors.slice(0, limit);
  const hasMore = fetchedDonors.length > limit;

  async function loadPartnerProjector() {
    if (pageDonors.length === 0) {
      return () => [];
    }

    const policies = await loadPortalFieldPolicy(
      input.sessionClient,
      "missionary",
      "donors",
    );

    return (
      transform?: (donor: MissionaryDonorSourceRow) => MissionaryDonorSourceRow,
    ) =>
      pageDonors.map((sourceDonor) => {
        const donor = transform ? transform(sourceDonor) : sourceDonor;

        const projected = projectPortalRow({
          surface: "missionary",
          recordType: "donors",
          purpose: "missionary.partners.list",
          policies,
          assignment: effectiveAssignment,
          readableFields: PROJECTED_PARTNER_FIELDS,
          anonymous: isAnonymousPartner(donor),
          identityFields: PARTNER_IDENTITY_FIELDS,
          row: { ...donor, ministry_assignment_id: workerId },
        });

        return {
          ...projected,
          id: donor.id,
          ministry_assignment_id: workerId,
          named_to_worker: donor.named_to_worker ?? null,
          donor_is_restricted_party: donor.donor_is_restricted_party,
          own_partner: donor.own_partner,
          can_edit: donor.can_edit,
          contact_wish: donor.contact_wish,
        };
      });
  }

  return {
    workerId,
    effectiveAssignment,
    pageDonors,
    loadPartnerProjector,
    hasMore,
    nextOffset: hasMore ? offset + limit : null,
    listMark: rows[0]?.list_mark ?? null,
  };
}

async function getTaskPickerRows(input: DonorRowsInput) {
  const { loadPartnerProjector, hasMore, nextOffset } = await readPartnerPage(
    input,
    "task-picker",
  );

  const projectPartners = await loadPartnerProjector();
  const projected = projectPartners();

  return {
    donors: projected
      .map((donor) => partnerIdentity(donor).fields)
      .sort(byPartnerName),
    hasMore,
    nextOffset,
  };
}

export async function getMissionaryDonorRows(
  input: DonorRowsInput,
): Promise<MissionaryDonorRowsPage> {
  const {
    workerId,
    effectiveAssignment,
    pageDonors,
    loadPartnerProjector,
    hasMore,
    nextOffset,
    listMark,
  } = await readPartnerPage(input, "list");

  const donorIds = pageDonors.map((donor) => donor.id);

  if (donorIds.length === 0) {
    return {
      donors: [],
      hasMore: false,
      nextOffset: null,
      listMark,
    };
  }

  const [
    activities,
    pledges,
    monthlySupport,
    giftHistory,
    removedReaders,
    kinds,
    projectPartners,
    partyPolicies,
    orgProfilePolicies,
  ] = await Promise.all([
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
    readOwnPledges(
      input.sessionClient,
      donorIds,
      "Unable to load recurring donations",
    ),
    readMonthlySupport(input.sessionClient, donorIds),
    readGiftHistory(input, {
      withoutDateIds: pageDonors.flatMap((donor) =>
        donor.last_gift_date ? [] : donor.id,
      ),
      namedDonorIds: pageDonors.flatMap((donor) =>
        isAnonymousPartner(donor) ? [] : donor.id,
      ),
    }),
    readRemovedReaders(input.sessionClient, donorIds),
    readPartnerKinds(input.sessionClient, donorIds),
    loadPartnerProjector(),
    loadPortalFieldPolicy(input.sessionClient, "missionary", "parties"),
    loadPortalFieldPolicy(input.sessionClient, "missionary", "org_profiles"),
  ]);

  pledges.sort((a, b) => byNewestPledge(a, b) || a.id.localeCompare(b.id));

  const donorsWithGifts = new Set(
    [
      ...giftHistory.givers,
      ...activities.filter((activity) => activity.type === "gift"),
    ].map((gift) => gift.donor_id),
  );

  const noGiftsAnswer = giftHistory.complete ? false : null;

  const projectedDonors = projectPartners((donor) => {
    const legacyDate = giftHistory.lastGiftDates.get(donor.id);

    if (
      isAnonymousPartner(donor) ||
      !legacyDate ||
      (donor.last_gift_date && legacyDate <= donor.last_gift_date.slice(0, 10))
    ) {
      return donor;
    }

    return {
      ...donor,
      last_gift_date: legacyDate,
    };
  });

  const enrichedDonors = projectedDonors.map((donor) => {
    const rawKind = kinds.get(donor.id);
    const anonymous = isAnonymousPartner(donor);

    const projectedParty = rawKind
      ? projectPortalRow({
          surface: "missionary",
          recordType: "parties",
          purpose: "missionary.partners.list",
          policies: partyPolicies,
          assignment: effectiveAssignment,
          readableFields: PROJECTED_PARTY_FIELDS,
          anonymous,
          identityFields: PROJECTED_PARTY_FIELDS,
          row: {
            id: donor.id,
            party_kind: rawKind.party_kind,
          },
        })
      : {};

    const projectedOrg = rawKind
      ? projectPortalRow({
          surface: "missionary",
          recordType: "org_profiles",
          purpose: "missionary.partners.list",
          policies: orgProfilePolicies,
          assignment: effectiveAssignment,
          readableFields: PROJECTED_ORG_PROFILE_FIELDS,
          anonymous,
          identityFields: PROJECTED_ORG_PROFILE_FIELDS,
          row: {
            id: donor.id,
            org_type: rawKind.org_type,
            legal_name: rawKind.legal_name,
          },
        })
      : {};

    return {
      ...donor,
      party_kind: projectedParty.party_kind,
      org_type: projectedOrg.org_type,
      legal_name: projectedOrg.legal_name,
      updates_removed: removedReaders?.has(donor.id) ?? null,
      tags: Array.isArray(donor.tags) ? donor.tags : [],
      has_gift_history: Object.hasOwn(donor, "last_gift_date")
        ? Boolean(donor.last_gift_date) ||
          donorsWithGifts.has(donor.id) ||
          noGiftsAnswer
        : null,
    };
  });

  const donors = buildMissionaryDonorRows({
    workerId,
    donors: enrichedDonors,
    activities,
    pledges,
    monthlyDonorIds: monthlySupport.named_donor_ids,
    firstPostedGiftByDonor: new Map(
      pageDonors.flatMap((donor) =>
        donor.first_gift_date ? [[donor.id, donor.first_gift_date]] : [],
      ),
    ),
  });

  return {
    donors,
    hasMore,
    nextOffset,
    listMark,
  };
}

export function createDonorsGet(readAuth = getAuthContext) {
  return withOperation(
    async ({ sessionClient, auth, request }) => {
      const ctx = auth;
      const { searchParams } = request.nextUrl;
      const pagination = readDonorRowsPagination(searchParams);
      const views = searchParams.getAll("view");

      const readPage =
        views.length === 1 && views[0] === "task-picker"
          ? getTaskPickerRows
          : getMissionaryDonorRows;

      const page = await readPage({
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
