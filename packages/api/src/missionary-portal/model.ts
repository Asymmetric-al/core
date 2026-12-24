import { custodyImagePath } from "@asym/database/media-address";
import { z } from "zod";

import { commonMoneyCurrency, knownCurrency } from "./currency";
import {
  isAnonymousToRecipient,
  isNamedToWorker,
  redactDonorRelationshipForMissionary,
  redactGiftForMissionary,
  redactTaskDonorForMissionary,
} from "./redaction";
import type { GivingPreferences } from "./redaction";

import type { RawProfileForPublic } from "../public-giving/types";
import type { Json, JsonObject } from "@asym/database/types";

const SETTLED_DONATION_STATUSES = new Set([
  "completed",
  "succeeded",
  "success",
]);

export type MissionaryPortalProfileRow = {
  id: string;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  full_name: string | null;
  display_name: string | null;
  phone: string | null;
  avatar_url?: string | null;
};

export type MissionaryPortalMissionaryRow = {
  id: string;
  tenant_id: string;
  worker_public_profile?: RawProfileForPublic | null;
  bio?: string | null;
  mission_field: string | null;
  funding_goal: number | null;
  current_funding: number | null;
  tagline?: string | null;
  location: string | null;
  phone: string | null;
  timezone: string | null;
  region: string | null;
  cover_url?: string | null;
  social_links: JsonObject | null;
};

export type MissionaryPortalDonationRow = {
  id: string;
  donor_id: string | null;
  amount: number;
  refund_amount?: number | null;
  fund_id?: string | null;
  missionary_id?: string | null;
  currency: string | null;
  status: string | null;
  donation_type: string | null;
  is_recurring: boolean | null;
  gift_date: string | null;
  created_at: string | null;
};

export type MissionaryPortalDonorRow = {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  mobile: string | null;
  preferred_contact: string | null;
  avatar_url: string | null;
  location: string | null;
  status: string | null;
  total_given: number | null;
  last_gift_date: string | null;
  last_gift_amount: number | null;
  gift_count: number | null;
  frequency: string | null;
  tags: string[] | null;
  has_active_pledge: boolean | null;
  giving_preferences?: GivingPreferences | Json | null;
  donor_is_restricted_party?: boolean | null;
  named_to_worker?: boolean | null;
};

export type MissionaryPortalTaskRow<Timestamp extends string | null = string> =
  {
    id: string;
    donor_id: string | null;
    title: string;
    description: string | null;
    task_type: string | null;
    status: string | null;
    priority: string | null;
    sort_key: number | null;
    due_date: string | null;
    completed_at: string | null;
    created_at: Timestamp;
    updated_at: Timestamp;
    row_version?: number;
    donor?: {
      id: string;
      name: string | null;
      email: string | null;
      avatar_url: string | null;
      named_to_worker?: boolean | null;
    } | null;
  };

export type MissionaryPortalPostRow = {
  id: string;
  title: string | null;
  content: string | null;
  post_type: string | null;
  visibility: string | null;
  status: string | null;
  created_at: string | null;
  like_count: number | null;
  prayer_count: number | null;
  comment_count: number | null;
  image_url?: string | null;
  media?: Json;
};

const postMediaItemSchema = z.object({
  type: z.string().optional(),
  url: z.string().nullable().optional(),
});

const postMediaListSchema = z.array(postMediaItemSchema.catch({}));

function postImageUrl(post: MissionaryPortalPostRow): string | null {
  const parsed = postMediaListSchema.safeParse(post.media);

  if (!parsed.success) {
    return null;
  }

  for (const item of parsed.data) {
    const path = item.type === "image" ? custodyImagePath(item.url) : null;

    if (path) {
      return path;
    }
  }

  return null;
}

export type MissionaryPortalSnapshot = {
  profile: {
    id: string;
    displayName: string;
    email: string | null;
    phone: string | null;
    avatarUrl: string | null;
  };
  publicPage: {
    missionaryId: string;
    tagline: string | null;
    bio: string | null;
    missionField: string | null;
    location: string | null;
    coverUrl: string | null;
    socialLinks: JsonObject;
  };
  support: {
    goalCents: number | null;
    goalCurrency: string | null;
    raisedCents: number | null;
    recurringMonthlyCents: number | null;
    recurringCurrency: string | null;
    /** Partners with an active recurring gift to this missionary. */
    monthlyPartnerCount: number;
    percentFunded: number | null;
    activeDonorCount: number;
    giftCount: number;
    lastGiftAt: string | null;
  };
  donorRelationships: MissionaryPortalDonorRelationship[];
  recentGifts: MissionaryPortalGift[];
  tasks: MissionaryPortalTask<string | null>[];
  ministryUpdates: MissionaryPortalUpdate[];
  actions: {
    editProfileUrl: string;
    createUpdateUrl: string;
    tasksUrl: string;
    donorsUrl: string;
  };
};

export type MissionaryPortalDonorRelationship = {
  id: string;
  displayName: string;
  email: string | null;
  phone: string | null;
  preferredContact: string | null;
  avatarUrl: string | null;
  location: string | null;
  status: string;
  totalGivenCents: number | null;
  lastGiftAt: string | null;
  lastGiftAmountCents: number | null;
  giftCount: number;
  frequency: string | null;
  tags: string[];
  hasActivePledge: boolean;
};

export type MissionaryPortalGift = {
  id: string;
  donorId: string | null;
  amountCents: number;
  currency: string | null;
  type: "Recurring" | "One-Time";
  date: string;
};

export type MissionaryPortalTask<Timestamp extends string | null = string> = {
  id: string;
  donor_id: string | null;
  title: string;
  description: string | null;
  task_type: string;
  status: string;
  priority: string;
  sort_key: number;
  due_date: string | null;
  completed_at: string | null;
  is_auto_generated: boolean;
  created_at: Timestamp;
  updated_at: Timestamp;
  row_version?: number;
  donor: {
    id: string;
    name: string;
    email: string | null;
    avatar_url: string | null;
  } | null;
};

export type MissionaryPortalUpdate = {
  id: string;
  title: string;
  excerpt: string;
  postType: string;
  imageUrl: string | null;
  visibility: string;
  status: string;
  createdAt: string | null;
  engagementCount: number;
};

function displayNameFromParts(row: {
  display_name?: string | null;
  full_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
}) {
  const direct = row.display_name || row.full_name;

  if (direct?.trim()) {
    return direct.trim();
  }

  const parts = [row.first_name, row.last_name].flatMap((part) => {
    const trimmed = part?.trim();

    return trimmed ? [trimmed] : [];
  });

  return parts.join(" ");
}

function donationDate(row: MissionaryPortalDonationRow): string {
  return row.gift_date || row.created_at || new Date(0).toISOString();
}

function isSettled(status: string | null | undefined) {
  return SETTLED_DONATION_STATUSES.has(status?.toLowerCase() ?? "");
}

function giftType(
  row: MissionaryPortalDonationRow,
): MissionaryPortalGift["type"] {
  const donationType = row.donation_type?.toLowerCase() ?? "";

  if (row.is_recurring || donationType.includes("recurring")) {
    return "Recurring";
  }

  return "One-Time";
}

function excerpt(value: string | null | undefined): string {
  const normalized = value?.replaceAll(/\s+/g, " ").trim();

  if (!normalized) {
    return "Ministry update";
  }

  return normalized.length > 140
    ? `${normalized.slice(0, 137).trimEnd()}...`
    : normalized;
}

// The task UI renders only these values, but the columns are unconstrained and
// older rows use "pending", "cancelled", "urgent" and other types, so map them
// to the nearest supported value on read.
const TASK_STATUSES = new Set([
  "not_started",
  "in_progress",
  "waiting",
  "completed",
  "deferred",
]);

const LEGACY_TASK_STATUSES = new Map<string, string>([
  ["pending", "not_started"],
  ["cancelled", "deferred"],
  ["canceled", "deferred"],
]);

const TASK_TYPES = new Set([
  "call",
  "email",
  "to_do",
  "follow_up",
  "thank_you",
  "meeting",
]);

const TASK_PRIORITIES = new Set(["none", "low", "medium", "high"]);

function normalizeTaskStatus(status: string | null): string {
  const value = status?.trim().toLowerCase() ?? "";

  if (TASK_STATUSES.has(value)) {
    return value;
  }

  return LEGACY_TASK_STATUSES.get(value) ?? "not_started";
}

function normalizeTaskType(taskType: string | null): string {
  const value = taskType?.trim().toLowerCase() ?? "";

  return TASK_TYPES.has(value) ? value : "to_do";
}

function normalizeTaskPriority(priority: string | null): string {
  const value = priority?.trim().toLowerCase() ?? "";

  if (TASK_PRIORITIES.has(value)) {
    return value;
  }

  return value === "urgent" ? "high" : "none";
}

export function mapMissionaryTask<Timestamp extends string | null>(
  row: MissionaryPortalTaskRow<Timestamp>,
): MissionaryPortalTask<Timestamp> {
  return {
    id: row.id,
    donor_id: row.donor_id,
    title: row.title,
    description: row.description,
    task_type: normalizeTaskType(row.task_type),
    status: normalizeTaskStatus(row.status),
    priority: normalizeTaskPriority(row.priority),
    sort_key: row.sort_key ?? 0,
    due_date: row.due_date,
    completed_at: row.completed_at,
    // missionary_tasks has no such column: nothing generates tasks yet.
    is_auto_generated: false,
    created_at: row.created_at,
    updated_at: row.updated_at,
    row_version: row.row_version,
    // Redact the joined donor server-side (§7.2) when that donor is anonymous
    // to the missionary. Applies to the snapshot AND the standalone task
    // endpoints, since both build through mapMissionaryTask.
    donor: row.donor
      ? redactTaskDonorForMissionary(
          {
            id: row.donor.id,
            name: row.donor.name || "Donor",
            email: row.donor.email,
            avatar_url:
              row.donor.avatar_url && !custodyImagePath(row.donor.avatar_url)
                ? row.donor.avatar_url
                : null,
          },
          !isNamedToWorker(row.donor.named_to_worker),
        )
      : null,
  };
}

/** The pledge fields monthly support is computed from. */
export type MissionaryPortalPledgeRow = {
  id?: string;
  donor_id: string | null;
  amount: number | null;
  currency: string | null;
  frequency: string | null;
  status: string | null;
  is_current_commitment?: boolean;
};

const PERIODS_PER_YEAR = new Map<string, number>([
  ["weekly", 52],
  ["biweekly", 26],
  ["monthly", 12],
  ["quarterly", 4],
  ["annually", 1],
  ["annual", 1],
  ["yearly", 1],
]);

/**
 * Committed monthly support from this missionary's pledges: each partner's
 * newest active recurring pledge, normalised to a month. Anonymous partners
 * count too — the total names no one.
 */
function committedPledges(pledges: readonly MissionaryPortalPledgeRow[]) {
  const byGiver = new Map<string | null, MissionaryPortalPledgeRow>();

  for (const pledge of pledges) {
    if (pledge.status?.toLowerCase() !== "active") {
      continue;
    }

    if (pledge.donor_id === null && pledge.is_current_commitment === false) {
      continue;
    }

    const giver =
      pledge.donor_id ??
      (pledge.is_current_commitment ? (pledge.id ?? null) : null);

    if (byGiver.has(giver)) {
      continue;
    }

    const periods = PERIODS_PER_YEAR.get(pledge.frequency?.toLowerCase() ?? "");

    if (periods === undefined) {
      continue;
    }

    byGiver.set(giver, pledge);
  }

  return byGiver;
}

export function monthlyCommittedCents(
  pledges: readonly MissionaryPortalPledgeRow[],
): number | null {
  const committed = [...committedPledges(pledges).values()];

  if (!commonMoneyCurrency(committed)) {
    return null;
  }

  // Keep one common denominator until the final rounding. Floating-point
  // division per pledge can put an exact half-unit just below its boundary.
  let annualTotal = 0n;

  for (const pledge of committed) {
    const periods =
      PERIODS_PER_YEAR.get(pledge.frequency?.toLowerCase() ?? "") ?? 12;

    annualTotal += BigInt(pledge.amount ?? 0) * BigInt(periods);
  }

  const total = (annualTotal + 6n) / 12n;

  return total <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(total) : null;
}

export function buildMissionaryPortalSnapshot(input: {
  profile: MissionaryPortalProfileRow;
  missionary: MissionaryPortalMissionaryRow;
  donations: MissionaryPortalDonationRow[];
  donors: MissionaryPortalDonorRow[];
  pledges?: MissionaryPortalPledgeRow[];
  tasks: MissionaryPortalTaskRow[];
  posts: MissionaryPortalPostRow[];
}): MissionaryPortalSnapshot {
  const namedDonorIds = new Set(
    input.donors
      .filter(
        (donor) =>
          !isAnonymousToRecipient({
            namedToWorker: donor.named_to_worker,
            restrictedParty: donor.donor_is_restricted_party,
          }),
      )
      .map((donor) => donor.id),
  );

  const gifts = input.donations
    .filter((row) => isSettled(row.status))
    .map((row) =>
      redactGiftForMissionary(
        {
          id: row.id,
          donorId: row.donor_id,
          amountCents: row.amount ?? 0,
          currency: knownCurrency(row.currency),
          type: giftType(row),
          date: donationDate(row),
        },
        !(row.donor_id && namedDonorIds.has(row.donor_id)),
      ),
    );

  const pledgedDonorIds = input.pledges
    ? new Set(
        input.pledges
          .filter((pledge) => pledge.status?.toLowerCase() === "active")
          .map((pledge) => pledge.donor_id),
      )
    : null;

  const donorRelationships = input.donors.map((donor) =>
    redactDonorRelationshipForMissionary(
      {
        id: donor.id,
        displayName: donor.name || donor.email || "Donor",
        email: donor.email,
        phone: donor.phone || donor.mobile,
        preferredContact: donor.preferred_contact || null,
        avatarUrl:
          donor.avatar_url && !custodyImagePath(donor.avatar_url)
            ? donor.avatar_url
            : null,
        location: donor.location,
        status: donor.status || "active",
        totalGivenCents: null,
        lastGiftAt: donor.last_gift_date,
        lastGiftAmountCents: null,
        giftCount: donor.gift_count ?? 0,
        frequency: donor.frequency,
        tags: donor.tags ?? [],
        hasActivePledge:
          pledgedDonorIds && namedDonorIds.has(donor.id)
            ? pledgedDonorIds.has(donor.id)
            : Boolean(donor.has_active_pledge),
      },
      !namedDonorIds.has(donor.id),
    ),
  );

  const recurringMonthlyCents = monthlyCommittedCents(input.pledges ?? []);

  const recurringCurrency =
    recurringMonthlyCents === null
      ? null
      : commonMoneyCurrency([
          ...committedPledges(input.pledges ?? []).values(),
        ]);

  const displayName =
    displayNameFromParts(input.profile) || input.profile.email || "Missionary";

  return {
    profile: {
      id: input.profile.id,
      displayName,
      email: input.profile.email,
      phone: input.profile.phone || input.missionary.phone,
      avatarUrl: custodyImagePath(
        input.missionary.worker_public_profile?.photo_url,
      ),
    },
    publicPage: {
      missionaryId: input.missionary.id,
      tagline: input.missionary.worker_public_profile?.tagline ?? null,
      bio: input.missionary.worker_public_profile?.story ?? null,
      missionField: input.missionary.mission_field,
      location: input.missionary.location,
      coverUrl: null,
      socialLinks: input.missionary.social_links ?? {},
    },
    support: {
      goalCents: null,
      goalCurrency: null,
      raisedCents: null,
      recurringMonthlyCents,
      recurringCurrency,
      monthlyPartnerCount: committedPledges(input.pledges ?? []).size,
      percentFunded: null,
      // Active partners only, as on the Partners page (not lapsed or at risk).
      activeDonorCount: donorRelationships.filter(
        (donor) => donor.status.toLowerCase() === "active",
      ).length,
      giftCount: gifts.length,
      lastGiftAt: gifts[0]?.date ?? null,
    },
    donorRelationships,
    recentGifts: gifts,
    tasks: input.tasks.map(mapMissionaryTask),
    ministryUpdates: input.posts.map((post) => ({
      id: post.id,
      title: post.title || "Ministry update",
      excerpt: excerpt(post.content),
      postType: post.post_type || "Update",
      imageUrl: postImageUrl(post),
      visibility: post.visibility || "public",
      status: post.status || "published",
      createdAt: post.created_at,
      engagementCount:
        (post.like_count ?? 0) +
        (post.prayer_count ?? 0) +
        (post.comment_count ?? 0),
    })),
    actions: {
      editProfileUrl: "/profile",
      createUpdateUrl: "/feed",
      tasksUrl: "/tasks",
      donorsUrl: "/donors",
    },
  };
}
