import { getAdminClient } from "@asym/database/supabase/admin";
import { cacheLife, cacheTag } from "next/cache";

import { type PaginatedResult, type PaginationParams } from "./types";
import { READ_CACHE_TAGS } from "../shared/cache-tags";
import { loadPostedEffectiveLinesForTenant } from "../shared/line-based-gifts";
import { findOwnDonor, type OwnDonorLookup } from "../shared/queries";

type QueryError = { message?: string } | null;

export interface DonorHistoryItem {
  id: string;
  amount: number;
  currency: string;
  status: string;
  donationType: string;
  missionaryId: string;
  createdAt: string;
}

type DonationRow = {
  id: string;
  amount: number | null;
  currency: string | null;
  status: string | null;
  donation_type: string | null;
  missionary_id: string | null;
  created_at: string | null;
};

type DonorRow = {
  id: string;
};

function toErrorMessage(error: QueryError, fallback: string): string {
  return error?.message || fallback;
}

function applyCacheLife(): void {
  try {
    cacheLife("minutes");
  } catch {
    // Unit tests execute outside Next's Cache Components runtime.
  }
}

function applyCacheMetadata(tags: string[]): void {
  applyCacheLife();
  try {
    for (const tag of tags) {
      cacheTag(tag);
    }
  } catch {
    // Unit tests execute outside Next's Cache Components runtime.
  }
}

export async function getDonorHistory(
  donorId: string,
  tenantId: string,
  pagination: PaginationParams,
): Promise<PaginatedResult<DonorHistoryItem>> {
  "use cache";

  applyCacheMetadata([
    READ_CACHE_TAGS.donorHistory,
    READ_CACHE_TAGS.donor(donorId),
  ]);

  const { client, error } = getAdminClient();
  if (!client) {
    throw new Error(error || "Admin client unavailable.");
  }

  const limit = Math.max(1, pagination.limit);
  const offset = Math.max(0, pagination.offset);

  const postedLines = await loadPostedEffectiveLinesForTenant(client, {
    tenantId,
    donorId,
  });

  const postedByGift = new Map<
    string,
    {
      amount: number;
      currency: string;
      missionaryId: string;
      createdAt: string;
    }
  >();
  for (const line of postedLines) {
    const existing = postedByGift.get(line.posted_gift_id);
    if (existing) {
      existing.amount += Math.max(0, line.effective_amount_cents);
      if (!existing.missionaryId && line.missionary_id) {
        existing.missionaryId = line.missionary_id;
      }
    } else {
      postedByGift.set(line.posted_gift_id, {
        amount: Math.max(0, line.effective_amount_cents),
        currency: line.currency || "usd",
        missionaryId: line.missionary_id || "",
        createdAt: line.posted_at || `${line.gift_date}T00:00:00.000Z`,
      });
    }
  }
  const postedItems: DonorHistoryItem[] = [...postedByGift.entries()]
    .filter(([, gift]) => gift.amount > 0)
    .map(([id, gift]) => ({
      id,
      amount: gift.amount,
      currency: gift.currency,
      status: "completed",
      donationType: "one_time",
      missionaryId: gift.missionaryId,
      createdAt: gift.createdAt,
    }));

  const rangeStart = postedItems.length > 0 ? 0 : offset;
  const [donationsResult, totalResult] = await Promise.all([
    client
      .from("donations")
      .select(
        "id, amount, currency, status, donation_type, missionary_id, created_at",
      )
      .eq("donor_id", donorId)
      .eq("tenant_id", tenantId)
      .neq("intake_format", "line_based")
      .order("created_at", { ascending: false })
      .range(rangeStart, offset + limit - 1),
    client
      .from("donations")
      .select("id", { count: "exact", head: true })
      .eq("donor_id", donorId)
      .eq("tenant_id", tenantId)
      .neq("intake_format", "line_based"),
  ]);

  if (donationsResult.error) {
    throw new Error(
      toErrorMessage(
        donationsResult.error,
        "Failed to load donor donation history.",
      ),
    );
  }
  if (totalResult.error) {
    throw new Error(
      toErrorMessage(
        totalResult.error,
        "Failed to count donor donation history.",
      ),
    );
  }

  const rows = (donationsResult.data || []) as DonationRow[];
  const legacyItems: DonorHistoryItem[] = rows.map((row) => ({
    id: row.id,
    amount: typeof row.amount === "number" ? row.amount : 0,
    currency: row.currency || "usd",
    status: row.status || "pending",
    donationType: row.donation_type || "one_time",
    missionaryId: row.missionary_id || "",
    createdAt: row.created_at || new Date(0).toISOString(),
  }));

  const data =
    postedItems.length === 0
      ? legacyItems
      : [...legacyItems, ...postedItems]
          .sort((left, right) => {
            const byDate = right.createdAt.localeCompare(left.createdAt);
            return byDate !== 0 ? byDate : right.id.localeCompare(left.id);
          })
          .slice(offset, offset + limit);

  const total = (totalResult.count || 0) + postedItems.length;
  return {
    data,
    total,
    limit,
    offset,
    hasMore: offset + data.length < total,
  };
}

export async function resolveDonorId(
  queryDonorId: string | null,
  tenantId: string,
  profileId: string | null,
): Promise<string | null> {
  "use cache";

  if (!profileId) {
    // The early return is still a cache entry, but there is no profile-specific
    // value available for tags. Set its lifetime directly in this branch.
    applyCacheLife();
    return null;
  }

  // `applyCacheMetadata` owns the single cacheLife call for this branch.
  applyCacheMetadata([
    READ_CACHE_TAGS.donorProfile,
    READ_CACHE_TAGS.tenant(tenantId),
    READ_CACHE_TAGS.profile(profileId),
  ]);

  const { client, error } = getAdminClient();
  if (!client || error) {
    return null;
  }

  const { data: profile, error: profileError } = await client
    .from("profiles")
    .select("user_id")
    .eq("id", profileId)
    .maybeSingle<{ user_id: string }>();
  if (profileError || !profile?.user_id) {
    return null;
  }

  let lookup: OwnDonorLookup<DonorRow>;
  try {
    lookup = await findOwnDonor<DonorRow>(client, {
      userId: profile.user_id,
      tenantId,
    });
  } catch {
    return null;
  }
  if (lookup.status !== "found") {
    return null;
  }

  if (queryDonorId && queryDonorId !== lookup.donor.id) {
    return null;
  }

  return lookup.donor.id;
}
