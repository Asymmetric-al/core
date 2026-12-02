import {
  buildMissionaryPortalSnapshot,
  mapMissionaryTask,
  type MissionaryPortalDonationRow,
  type MissionaryPortalDonorRow,
  type MissionaryPortalMissionaryRow,
  type MissionaryPortalPledgeRow,
  type MissionaryPortalPostRow,
  type MissionaryPortalProfileRow,
  type MissionaryPortalSnapshot,
  type MissionaryPortalTask,
  type MissionaryPortalTaskRow,
} from "./model";
import { ApiHttpError, toApiHttpError } from "../shared/http-errors";
import { loadPostedEffectiveLinesForTenant } from "../shared/line-based-gifts";
import {
  workspaceArgs,
  type MissionaryScope,
} from "../shared/missionary-authority";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

type SupabaseError = {
  code?: string;
  message: string;
};

type SupabaseResult<T> = {
  data: T | null;
  error: SupabaseError | null;
};

const PROFILE_SELECT =
  "id, email, first_name, last_name, full_name, display_name, phone";

const MISSIONARY_SELECT = `
  id,
  tenant_id,
  profile_id,
  worker_public_profile,
  mission_field,
  funding_goal,
  current_funding,
  location,
  phone,
  timezone,
  region,
  social_links
`;

/** Rows per page when reading every active pledge. */
const PLEDGE_PAGE_SIZE = 1000;

type PledgePageRow = MissionaryPortalPledgeRow & {
  id: string;
  created_at: string | null;
};

const DONATION_SELECT = `
  id,
  donor_id,
  amount,
  currency,
  status,
  donation_type,
  is_recurring,
  gift_date,
  created_at
`;

const DONOR_RELATIONSHIP_SELECT = `
  id,
  name,
  email,
  phone,
  mobile,
  preferred_contact,
  avatar_url,
  location,
  status,
  total_given,
  last_gift_date,
  last_gift_amount,
  gift_count,
  frequency,
  tags,
  has_active_pledge,
  giving_preferences,
  donor_is_restricted_party
`;

const TASK_SELECT = `
  id,
  missionary_id,
  donor_id,
  title,
  description,
  task_type,
  status,
  priority,
  sort_key,
  due_date,
  completed_at,
  created_at,
  updated_at,
  donor:donors!missionary_tasks_donor_id_fkey(id, name, email, avatar_url, giving_preferences, donor_is_restricted_party)
`;

const POST_SELECT = `
  id,
  title,
  content,
  post_type,
  visibility,
  status,
  created_at,
  like_count,
  prayer_count,
  comment_count,
  image_url,
  media
`;

function assertResult<T>(
  result: SupabaseResult<T>,
  fallbackMessage: string,
): T {
  if (result.error?.code === "PGRST116") {
    throw new ApiHttpError(404, fallbackMessage);
  }

  if (result.error) {
    throw toApiHttpError(result.error, result.error.message || fallbackMessage);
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
    throw toApiHttpError(result.error, result.error.message || fallbackMessage);
  }

  return result.data ?? [];
}

function normalizeJoinedOne<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }
  return value ?? null;
}

function normalizeTaskRows(rows: MissionaryPortalTaskRow[]) {
  return rows.map((row) => ({
    ...row,
    donor: normalizeJoinedOne(row.donor),
  }));
}

export type MissionaryPortalContext = {
  profile: MissionaryPortalProfileRow;
  missionary: MissionaryPortalMissionaryRow;
};

type ScopedClient = MissionaryScope & {
  supabaseAdmin: AdminSupabaseClient;
};

export async function resolveMissionaryPortalContext(
  input: ScopedClient,
): Promise<MissionaryPortalContext> {
  const profile = assertResult(
    (await input.supabaseAdmin
      .from("profiles")
      .select(PROFILE_SELECT)
      // The person's own profile, by id. Their missionary row in this
      // tenant, below, is what ties them to it (AL-2675, NR-68).
      .eq("id", input.profileId)
      .single()) as SupabaseResult<MissionaryPortalProfileRow>,
    "Missionary profile not found",
  );

  const missionary = assertResult(
    (await input.supabaseAdmin
      .rpc("missionary_workspace_record", workspaceArgs(input))
      .select(MISSIONARY_SELECT)
      .single()) as SupabaseResult<MissionaryPortalMissionaryRow>,
    "Missionary record not found",
  );

  return { profile, missionary };
}

export async function getMissionaryPortalSnapshot(
  input: ScopedClient,
): Promise<MissionaryPortalSnapshot> {
  const { profile, missionary } = await resolveMissionaryPortalContext(input);

  const [donationsResult, postedLines, donorsResult, tasksResult, postsResult] =
    await Promise.all([
      input.supabaseAdmin
        .from("donations")
        .select(DONATION_SELECT)
        .eq("tenant_id", input.tenantId)
        .eq("missionary_id", missionary.id)
        .neq("intake_format", "line_based")
        .order("gift_date", { ascending: false })
        .limit(250) as unknown as Promise<
        SupabaseResult<MissionaryPortalDonationRow[]>
      >,
      loadPostedEffectiveLinesForTenant(input.supabaseAdmin, {
        tenantId: input.tenantId,
        missionaryId: missionary.id,
      }),
      input.supabaseAdmin
        .from("donors")
        .select(DONOR_RELATIONSHIP_SELECT)
        .eq("tenant_id", input.tenantId)
        .eq("ministry_assignment_id", missionary.id)
        .order("last_gift_date", { ascending: false, nullsFirst: false })
        .limit(250) as unknown as Promise<
        SupabaseResult<MissionaryPortalDonorRow[]>
      >,
      taskList(input).limit(100) as unknown as Promise<
        SupabaseResult<MissionaryPortalTaskRow[]>
      >,
      input.supabaseAdmin
        .from("posts")
        .select(POST_SELECT)
        .eq("tenant_id", input.tenantId)
        .eq("ministry_assignment_id", missionary.id)
        .order("created_at", { ascending: false })
        .limit(10) as unknown as Promise<
        SupabaseResult<MissionaryPortalPostRow[]>
      >,
    ]);

  const legacyDonations = assertArrayResult(
    donationsResult,
    "Unable to load missionary gifts",
  );
  const postedByGift = new Map<string, MissionaryPortalDonationRow>();
  for (const line of postedLines) {
    const existing = postedByGift.get(line.posted_gift_id);
    if (existing) {
      existing.amount += Math.max(0, line.effective_amount_cents);
      if (line.is_anonymous) existing.donor_id = null;
    } else {
      postedByGift.set(line.posted_gift_id, {
        id: line.posted_gift_id,
        donor_id: line.is_anonymous ? null : line.donor_id,
        amount: Math.max(0, line.effective_amount_cents),
        currency: line.currency,
        status: "completed",
        donation_type: "one_time",
        is_recurring: false,
        gift_date: line.gift_date,
        created_at: line.posted_at || `${line.gift_date}T00:00:00.000Z`,
      });
    }
  }
  const postedDonations = [...postedByGift.values()].filter(
    (gift) => gift.amount > 0,
  );
  const mergedDonations =
    postedDonations.length === 0
      ? legacyDonations
      : [...legacyDonations, ...postedDonations]
          .sort((left, right) => {
            const leftDate = left.gift_date || left.created_at || "";
            const rightDate = right.gift_date || right.created_at || "";
            const byDate = rightDate.localeCompare(leftDate);
            return byDate !== 0 ? byDate : right.id.localeCompare(left.id);
          })
          .slice(0, 250);

  const postedByDonor = new Map<
    string,
    { giftCount: number; lastGiftDate: string | null }
  >();
  for (const gift of postedDonations) {
    if (!gift.donor_id) continue;
    const giftDate = gift.gift_date || gift.created_at || null;
    const existing = postedByDonor.get(gift.donor_id);
    if (!existing) {
      postedByDonor.set(gift.donor_id, {
        giftCount: 1,
        lastGiftDate: giftDate,
      });
      continue;
    }
    existing.giftCount += 1;
    if (
      giftDate &&
      (!existing.lastGiftDate ||
        giftDate.localeCompare(existing.lastGiftDate) > 0)
    ) {
      existing.lastGiftDate = giftDate;
    }
  }

  const donors = assertArrayResult(
    donorsResult,
    "Unable to load missionary donor relationships",
  ).map((donor) => {
    const posted = postedByDonor.get(donor.id);
    if (!posted) return donor;
    const latestDate =
      posted.lastGiftDate &&
      (!donor.last_gift_date ||
        posted.lastGiftDate.localeCompare(donor.last_gift_date) > 0)
        ? posted.lastGiftDate
        : donor.last_gift_date;
    return {
      ...donor,
      gift_count: (donor.gift_count ?? 0) + posted.giftCount,
      last_gift_date: latestDate,
    };
  });
  // Pledges name the missionaries row (not the profile), like donations.
  // Scoping by donor alone would count a partner's recurring gifts to other
  // missionaries as this missionary's support. Read every page: the totals
  // are money, so they can't stop at a row limit. Page by immutable primary
  // key so cancellations cannot shift offsets.
  const pledges: PledgePageRow[] = [];
  let afterId: string | undefined;
  for (;;) {
    let query = input.supabaseAdmin
      .from("donor_pledges")
      .select("id, created_at, donor_id, amount, currency, frequency, status")
      .eq("tenant_id", input.tenantId)
      .eq("missionary_id", missionary.id)
      .eq("status", "active")
      .order("id", { ascending: true })
      .limit(PLEDGE_PAGE_SIZE);
    if (afterId) query = query.gt("id", afterId);
    const page = assertArrayResult(
      (await query) as unknown as SupabaseResult<PledgePageRow[]>,
      "Unable to load missionary pledges",
    );
    pledges.push(...page);
    const last = page.at(-1);
    if (!last || page.length < PLEDGE_PAGE_SIZE) break;
    afterId = last.id;
  }
  // Newest first, so each partner's current commitment is the one counted.
  pledges.sort((a, b) => {
    if (a.created_at !== b.created_at) {
      if (a.created_at === null) return -1;
      if (b.created_at === null) return 1;
      const dateOrder = Date.parse(b.created_at) - Date.parse(a.created_at);
      if (dateOrder) return dateOrder;
    }
    return b.id.localeCompare(a.id);
  });

  return buildMissionaryPortalSnapshot({
    profile,
    missionary,
    donations: mergedDonations,
    donors,
    pledges,
    tasks: normalizeTaskRows(
      assertArrayResult(tasksResult, "Unable to load missionary tasks"),
    ),
    posts: assertArrayResult(postsResult, "Unable to load ministry updates"),
  });
}

function taskList(input: ScopedClient) {
  return input.supabaseAdmin
    .rpc("missionary_workspace_tasks", workspaceArgs(input))
    .select(TASK_SELECT)
    .order("sort_key", { ascending: true })
    .order("created_at", { ascending: false });
}

export async function listMissionaryTasks(
  input: ScopedClient & { donorId?: string | null },
): Promise<MissionaryPortalTask[]> {
  let query = taskList(input);

  if (input.donorId) {
    query = query.eq("donor_id", input.donorId);
  }

  const rows = normalizeTaskRows(
    assertArrayResult(
      (await query) as SupabaseResult<MissionaryPortalTaskRow[]>,
      "Unable to load missionary tasks",
    ),
  );

  return rows.map(mapMissionaryTask);
}

export async function writeMissionaryTask(
  input: ScopedClient,
  operation: "create" | "update" | "delete",
  id: string | null,
  patch: Record<string, unknown> = {},
) {
  const row = assertResult(
    (await input.supabaseAdmin
      .rpc("missionary_workspace_task_write", {
        ...workspaceArgs(input),
        p_operation: operation,
        p_id: id,
        p_patch: patch,
      })
      .select(operation === "delete" ? "id" : TASK_SELECT)
      .single()) as SupabaseResult<MissionaryPortalTaskRow>,
    "Missionary task or donor relationship not found",
  );
  if (operation === "delete") return;
  return mapMissionaryTask({ ...row, donor: normalizeJoinedOne(row.donor) });
}
