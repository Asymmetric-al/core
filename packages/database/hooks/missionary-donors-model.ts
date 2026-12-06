import type {
  donorActivitySchema,
  donorPledgeSchema,
} from "../collections/schemas/giving";
import type { donorSchema } from "../collections/schemas/people";
import type { z } from "zod";

type DonorCollectionRow = z.output<typeof donorSchema>;
type DonorActivityCollectionRow = z.output<typeof donorActivitySchema>;
type DonorPledgeCollectionRow = z.output<typeof donorPledgeSchema>;

export type ActivityType =
  | "gift"
  | "note"
  | "call"
  | "email"
  | "meeting"
  | "pledge_started"
  | "pledge_completed";

export type GiftType =
  "Online" | "Check" | "Cash" | "Bank Transfer" | "Stock" | "In-Kind";

export type RecurringStatus = "active" | "completed" | "paused" | "cancelled";

export interface MissionaryDonorActivity {
  id: string;
  type: ActivityType;
  date: string;
  title: string;
  description?: string;
  amount?: number;
  status?: string;
  gift_type?: GiftType;
  note?: string;
}

export interface MissionaryRecurringDonation {
  id: string;
  amount: number;
  frequency: string;
  status: RecurringStatus;
  start_date: string;
  end_date?: string;
  next_payment_date?: string;
  total_paid: number;
  total_expected: number;
  payments_completed: number;
  payments_remaining: number;
  payment_method?: string;
}

export interface MissionaryDonorAddress {
  street?: string;
  street2?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
}

export interface MissionaryDonorRow {
  id: string;
  name: string;
  initials: string;
  type: "Individual" | "Organization" | "Church";
  status: "Active" | "Lapsed" | "New" | "At Risk";
  total_given: number;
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
}

function normalizeDonorType(
  value: string | null | undefined,
): MissionaryDonorRow["type"] {
  switch (value?.toLowerCase()) {
    case "organization":
    case "foundation":
      return "Organization";
    case "church":
      return "Church";
    default:
      return "Individual";
  }
}

function normalizeDonorStatus(
  value: string | null | undefined,
): MissionaryDonorRow["status"] {
  switch (value?.toLowerCase()) {
    case "lapsed":
      return "Lapsed";
    case "new":
      return "New";
    case "at risk":
    case "at_risk":
      return "At Risk";
    default:
      return "Active";
  }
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
  if (value === "email" || value === "phone" || value === "text") {
    return value;
  }

  return null;
}

function normalizeRecurringStatus(
  value: string | null | undefined,
): RecurringStatus {
  if (value === "completed" || value === "paused" || value === "cancelled") {
    return value;
  }

  return "active";
}

function normalizeActivityType(
  value: string | null | undefined,
): MissionaryDonorActivity["type"] {
  switch (value) {
    case "gift":
    case "note":
    case "call":
    case "email":
    case "meeting":
    case "pledge_started":
    case "pledge_completed":
      return value;
    default:
      return "note";
  }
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

function normalizeGiftType(
  value: string | null | undefined,
): GiftType | undefined {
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

export interface BuildMissionaryDonorRowsInput {
  /** The missionary's profile id (`profiles.id`), the namespace used by `donors.missionary_id`. */
  missionaryId: string | null | undefined;
  donors: readonly DonorCollectionRow[];
  activities: readonly DonorActivityCollectionRow[];
  pledges: readonly DonorPledgeCollectionRow[];
}

/**
 * Builds the Partners-page donor rows for a single missionary.
 *
 * Scoping is done through the donor relationship: a row is included only when
 * `donor.missionary_id === missionaryId` (the missionary's profile id), and a
 * donor's activities/pledges are then attached by `donor_id`.
 *
 * Pledges are intentionally NOT filtered by `pledge.missionary_id`. That column
 * is an ID-namespace mismatch: `donor_pledges.missionary_id` references
 * `missionaries(id)` (see 20260214090000_foundation_1_schema.sql) while this
 * helper receives the missionary's `profiles.id`. Comparing the two never
 * matches, which previously left `recurring_donations` permanently empty. The
 * pledge already belongs to a donor that has been missionary-scoped above, so
 * `donor_id` is the correct scope, mirroring how activities are scoped here.
 *
 * Window skew: donors, activities, and pledges can each load independent bounded
 * windows. After loading more donors, a partner row may show activities but an
 * empty `recurring_donations` until pledges are paged in via `loadMore`.
 */
export function buildMissionaryDonorRows(
  input: BuildMissionaryDonorRowsInput,
): MissionaryDonorRow[] {
  const { missionaryId, donors, activities, pledges } = input;

  if (!missionaryId) {
    return [];
  }

  const activitiesByDonor = new Map<string, MissionaryDonorActivity[]>();
  for (const activity of activities) {
    if (!activity.donor_id) {
      continue;
    }

    const donorActivities = activitiesByDonor.get(activity.donor_id) ?? [];
    donorActivities.push({
      id: activity.id,
      type: normalizeActivityType(activity.type),
      date: activity.date ?? activity.created_at,
      title: activity.title,
      description: activity.description ?? undefined,
      amount: activity.amount ?? undefined,
      status: normalizeActivityStatus(activity.status),
      gift_type: normalizeGiftType(activity.gift_type),
      note: activity.note ?? undefined,
    });
    activitiesByDonor.set(activity.donor_id, donorActivities);
  }

  const pledgesByDonor = new Map<string, MissionaryRecurringDonation[]>();
  for (const pledge of pledges) {
    if (!pledge.donor_id) {
      continue;
    }

    const donorPledges = pledgesByDonor.get(pledge.donor_id) ?? [];
    donorPledges.push({
      id: pledge.id,
      amount: pledge.amount,
      frequency: normalizeFrequency(pledge.frequency ?? "Monthly"),
      status: normalizeRecurringStatus(pledge.status),
      start_date: pledge.start_date ?? pledge.created_at,
      end_date: pledge.end_date ?? undefined,
      next_payment_date: pledge.next_payment_date ?? undefined,
      total_paid: pledge.total_paid,
      total_expected: pledge.total_expected,
      payments_completed: pledge.payments_completed ?? 0,
      payments_remaining: pledge.payments_remaining ?? 0,
      payment_method: pledge.payment_method ?? undefined,
    });
    pledgesByDonor.set(pledge.donor_id, donorPledges);
  }

  return donors
    .flatMap((donor) =>
      donor.missionary_id === missionaryId
        ? [
            {
              id: donor.id,
              name: donor.name ?? donor.email ?? "Unnamed donor",
              initials: createInitials(donor.name ?? donor.email),
              type: normalizeDonorType(donor.type),
              status: normalizeDonorStatus(donor.status),
              total_given: donor.total_given ?? 0,
              last_gift_date: donor.last_gift_date,
              last_gift_amount: donor.last_gift_amount ?? null,
              frequency: normalizeFrequency(donor.frequency),
              email: donor.email ?? "",
              phone: donor.phone ?? "",
              mobile: donor.mobile ?? undefined,
              work_phone: donor.work_phone ?? undefined,
              preferred_contact: normalizePreferredContact(
                donor.preferred_contact,
              ),
              avatar_url: donor.avatar_url ?? undefined,
              location: donor.location ?? "",
              address: normalizeDonorAddress(donor.address),
              work_address: donor.work_address
                ? normalizeDonorAddress(donor.work_address)
                : undefined,
              website: donor.website ?? undefined,
              organization: donor.organization ?? undefined,
              title: donor.title ?? undefined,
              joined_date: donor.joined_date ?? donor.created_at,
              birthday: donor.birthday ?? undefined,
              anniversary: donor.anniversary ?? undefined,
              spouse: donor.spouse ?? undefined,
              notes: donor.notes ?? undefined,
              tags: donor.tags ?? [],
              score: donor.score ?? 0,
              activities: activitiesByDonor.get(donor.id) ?? [],
              recurring_donations: pledgesByDonor.get(donor.id) ?? [],
              has_active_pledge: donor.has_active_pledge ?? false,
            },
          ]
        : [],
    )
    .sort((left, right) => left.name.localeCompare(right.name));
}
