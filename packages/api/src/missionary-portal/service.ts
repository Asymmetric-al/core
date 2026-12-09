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
import { isAnonymousToRecipient } from "./redaction";
import {
  loadPortalFieldPolicy,
  projectPortalRow,
  type PortalAssignment,
} from "../projection/portal";
import {
  loadOwnLegacyAdjustments,
  toWorkerLegacyGift,
} from "../shared/effective-legacy-gifts";
import { ApiHttpError, toApiHttpError } from "../shared/http-errors";
import { loadPostedEffectiveLinesForMissionary } from "../shared/line-based-gifts";
import { readAllPages } from "../shared/read-all-pages";

import type { MissionaryScope } from "../shared/missionary-authority";
import type { RequestSessionClient } from "../shared/request-session-client";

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

const PLEDGE_PAGE_SIZE = 1000;
const CLOSED_TASK_STATUSES = new Set(["completed", "deferred"]);

type PledgePageRow = MissionaryPortalPledgeRow & {
  id: string;
  created_at: string | null;
};

const DONATION_SELECT = `
  id,
  donor_id,
  amount,
  refund_amount,
  fund_id,
  missionary_id,
  currency,
  status,
  donation_type,
  is_recurring,
  gift_date,
  created_at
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

const MISSIONARY_PROJECTED_DONOR_FIELDS = [
  "name",
  "email",
  "phone",
  "mobile",
  "preferred_contact",
  "avatar_url",
  "location",
  "tags",
  "total_given",
  "last_gift_date",
  "last_gift_amount",
  "gift_count",
  "frequency",
  "has_active_pledge",
] as const;

const MISSIONARY_DONOR_IDENTITY_FIELDS = [
  "name",
  "email",
  "phone",
  "mobile",
  "preferred_contact",
  "avatar_url",
  "location",
  "tags",
] as const;

const MISSIONARY_PROJECTED_SELF_FIELDS = [
  "bio",
  "mission_field",
  "funding_goal",
  "current_funding",
  "tagline",
  "location",
  "phone",
  "cover_url",
  "social_links",
] as const;

interface OwnTaskRpcRow {
  id: string;
  tenant_id: string;
  donor_id: string | null;
  title: string;
  description: string | null;
  task_type: string | null;
  status: string | null;
  priority: string | null;
  sort_key: number | null;
  due_date: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string | null;
  donor_name: string | null;
  donor_email: string | null;
  donor_avatar_url: string | null;
  donor_giving_preferences: MissionaryPortalDonorRow["giving_preferences"];
  donor_is_restricted_party: boolean | null;
}

interface WrittenTaskRow {
  id: string;
  missionary_id: string;
  donor_id: string | null;
  title: string;
  description: string | null;
  task_type: string | null;
  status: string | null;
  priority: string | null;
  sort_key: number | null;
  due_date: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string | null;
}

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

function toTaskRow(
  row: OwnTaskRpcRow,
  profileId: string,
): MissionaryPortalTaskRow {
  return {
    id: row.id,
    missionary_id: profileId,
    donor_id: row.donor_id,
    title: row.title,
    description: row.description,
    task_type: row.task_type,
    status: row.status,
    priority: row.priority,
    sort_key: row.sort_key,
    due_date: row.due_date,
    completed_at: row.completed_at,
    created_at: row.created_at,
    updated_at: row.updated_at ?? row.created_at,
    donor: row.donor_id
      ? {
          id: row.donor_id,
          name: row.donor_name,
          email: row.donor_email,
          avatar_url: row.donor_avatar_url,
          giving_preferences: row.donor_giving_preferences,
          donor_is_restricted_party: row.donor_is_restricted_party,
        }
      : null,
  };
}

export type MissionaryPortalContext = {
  profile: MissionaryPortalProfileRow;
  missionary: MissionaryPortalMissionaryRow;
};

type ScopedClient = MissionaryScope & {
  sessionClient: RequestSessionClient;
  assignment?: PortalAssignment | null;
};

export async function resolveMissionaryPortalContext(
  input: ScopedClient,
): Promise<MissionaryPortalContext> {
  const profile = assertResult(
    (await input.sessionClient
      .from("profiles")
      .select(PROFILE_SELECT)
      .eq("id", input.profileId)
      .single()) as SupabaseResult<MissionaryPortalProfileRow>,
    "Missionary profile not found",
  );

  const missionary = assertResult(
    (await input.sessionClient
      .rpc("missionary_own_workspace_record")
      .select(MISSIONARY_SELECT)
      .single()) as SupabaseResult<MissionaryPortalMissionaryRow>,
    "Missionary record not found",
  );

  return { profile, missionary };
}

export async function getMissionaryPortalSnapshot(
  input: ScopedClient,
): Promise<MissionaryPortalSnapshot> {
  const { profile, missionary: rawMissionary } =
    await resolveMissionaryPortalContext(input);

  const [
    donationsResult,
    postedLines,
    donorsResult,
    tasksResult,
    postsResult,
    donorPolicies,
    missionaryPolicies,
  ] = await Promise.all([
    input.sessionClient
      .from("donations")
      .select(DONATION_SELECT)
      .eq("tenant_id", input.tenantId)
      .eq("missionary_id", rawMissionary.id)
      .neq("intake_format", "line_based")
      .order("gift_date", { ascending: false })
      .limit(250) as unknown as Promise<
      SupabaseResult<MissionaryPortalDonationRow[]>
    >,
    loadPostedEffectiveLinesForMissionary(input.sessionClient),
    input.sessionClient
      .rpc("missionary_own_partners")
      .order("last_gift_date", { ascending: false, nullsFirst: false })
      .limit(250) as unknown as Promise<
      SupabaseResult<MissionaryPortalDonorRow[]>
    >,
    readAllPages<OwnTaskRpcRow>(async (from, to) => {
      const page = (await input.sessionClient
        .rpc("missionary_own_tasks")
        .order("id", { ascending: true })
        .range(from, to)) as unknown as SupabaseResult<OwnTaskRpcRow[]>;
      return {
        data: assertArrayResult(page, "Unable to load missionary tasks"),
        error: null,
      };
    }),
    input.sessionClient
      .from("posts")
      .select(POST_SELECT)
      .eq("tenant_id", input.tenantId)
      .eq("ministry_assignment_id", rawMissionary.id)
      .order("created_at", { ascending: false })
      .limit(10) as unknown as Promise<
      SupabaseResult<MissionaryPortalPostRow[]>
    >,
    input.assignment
      ? loadPortalFieldPolicy(input.sessionClient, "missionary", "donors")
      : Promise.resolve(null),
    input.assignment
      ? loadPortalFieldPolicy(input.sessionClient, "missionary", "missionaries")
      : Promise.resolve(null),
  ]);

  let missionary = rawMissionary;
  if (input.assignment && missionaryPolicies) {
    const projectedSelf = projectPortalRow({
      surface: "missionary",
      recordType: "missionaries",
      purpose: "missionary.portal.snapshot",
      policies: missionaryPolicies,
      assignment: input.assignment,
      readableFields: MISSIONARY_PROJECTED_SELF_FIELDS,
      row: rawMissionary as unknown as Record<string, unknown>,
    });
    missionary = {
      id: rawMissionary.id,
      tenant_id: rawMissionary.tenant_id,
      worker_public_profile: rawMissionary.worker_public_profile ?? null,
      timezone: rawMissionary.timezone ?? null,
      region: rawMissionary.region ?? null,
      bio: (projectedSelf.bio as string | null | undefined) ?? null,
      mission_field:
        (projectedSelf.mission_field as string | null | undefined) ?? null,
      funding_goal:
        (projectedSelf.funding_goal as number | null | undefined) ?? null,
      current_funding:
        (projectedSelf.current_funding as number | null | undefined) ?? null,
      tagline: (projectedSelf.tagline as string | null | undefined) ?? null,
      location: (projectedSelf.location as string | null | undefined) ?? null,
      phone: (projectedSelf.phone as string | null | undefined) ?? null,
      cover_url: (projectedSelf.cover_url as string | null | undefined) ?? null,
      social_links:
        (projectedSelf.social_links as
          Record<string, unknown> | null | undefined) ?? null,
    };
  }

  const rawLegacyDonations = assertArrayResult(
    donationsResult,
    "Unable to load missionary gifts",
  );
  const legacyAdjustments =
    rawLegacyDonations.length > 0
      ? await loadOwnLegacyAdjustments(
          input.sessionClient,
          rawLegacyDonations.map((donation) => donation.id),
          (error) => {
            throw toApiHttpError(
              error,
              error.message || "Unable to load gift corrections",
            );
          },
        )
      : new Map();
  const legacyDonations = rawLegacyDonations.flatMap((donation) => {
    const worker = toWorkerLegacyGift(
      donation,
      legacyAdjustments.get(donation.id) ?? [],
      rawMissionary.id,
    );
    return worker ? [worker] : [];
  });
  const postedByGift = new Map<string, MissionaryPortalDonationRow>();
  for (const line of postedLines) {
    const lineDonorId = line.is_anonymous ? null : line.donor_id || null;
    const existing = postedByGift.get(line.posted_gift_id);
    if (existing) {
      existing.amount += Math.max(0, line.effective_amount_cents);
      if (line.is_anonymous) existing.donor_id = null;
    } else {
      postedByGift.set(line.posted_gift_id, {
        id: line.posted_gift_id,
        donor_id: lineDonorId,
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
  const mergedDonations = [...legacyDonations, ...postedDonations]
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
    const mergedDonor = posted
      ? {
          ...donor,
          gift_count: (donor.gift_count ?? 0) + posted.giftCount,
          last_gift_date:
            posted.lastGiftDate &&
            (!donor.last_gift_date ||
              posted.lastGiftDate.localeCompare(donor.last_gift_date) > 0)
              ? posted.lastGiftDate
              : donor.last_gift_date,
        }
      : donor;

    if (!input.assignment || !donorPolicies) {
      return { ...mergedDonor, status: null, tags: [] };
    }

    const anonymous = isAnonymousToRecipient({
      givingPreferences: mergedDonor.giving_preferences,
      restrictedParty: mergedDonor.donor_is_restricted_party,
    });
    const projected = projectPortalRow({
      surface: "missionary",
      recordType: "donors",
      purpose: "missionary.portal.snapshot",
      policies: donorPolicies,
      assignment: input.assignment,
      readableFields: MISSIONARY_PROJECTED_DONOR_FIELDS,
      anonymous,
      identityFields: MISSIONARY_DONOR_IDENTITY_FIELDS,
      row: mergedDonor as unknown as Record<string, unknown>,
    });

    return {
      id: mergedDonor.id,
      status: null,
      tags: Array.isArray(projected.tags) ? (projected.tags as string[]) : [],
      giving_preferences: mergedDonor.giving_preferences,
      donor_is_restricted_party: mergedDonor.donor_is_restricted_party,
      name: (projected.name as string | null | undefined) ?? null,
      email: (projected.email as string | null | undefined) ?? null,
      phone: (projected.phone as string | null | undefined) ?? null,
      mobile: (projected.mobile as string | null | undefined) ?? null,
      preferred_contact:
        (projected.preferred_contact as string | null | undefined) ?? null,
      avatar_url: (projected.avatar_url as string | null | undefined) ?? null,
      location: (projected.location as string | null | undefined) ?? null,
      total_given: (projected.total_given as number | null | undefined) ?? null,
      last_gift_date:
        (projected.last_gift_date as string | null | undefined) ?? null,
      last_gift_amount:
        (projected.last_gift_amount as number | null | undefined) ?? null,
      gift_count: (projected.gift_count as number | null | undefined) ?? null,
      frequency: (projected.frequency as string | null | undefined) ?? null,
      has_active_pledge:
        (projected.has_active_pledge as boolean | null | undefined) ?? null,
    };
  });

  const pledges: PledgePageRow[] = [];
  let afterId: string | undefined;
  for (;;) {
    let query = input.sessionClient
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
    tasks: tasksResult
      .map((row) => toTaskRow(row, input.profileId))
      .filter(
        (row) => !CLOSED_TASK_STATUSES.has(mapMissionaryTask(row).status),
      ),
    posts: assertArrayResult(postsResult, "Unable to load ministry updates"),
  });
}

export async function listMissionaryTasks(
  input: ScopedClient & { donorId?: string | null },
): Promise<MissionaryPortalTask[]> {
  let query = input.sessionClient
    .rpc("missionary_own_tasks")
    .order("sort_key", { ascending: true })
    .order("created_at", { ascending: false });

  if (input.donorId) {
    query = query.eq("donor_id", input.donorId);
  }

  const rows = assertArrayResult(
    (await query) as unknown as SupabaseResult<OwnTaskRpcRow[]>,
    "Unable to load missionary tasks",
  );

  return rows.map((row) => mapMissionaryTask(toTaskRow(row, input.profileId)));
}

export async function writeMissionaryTask(
  input: ScopedClient,
  operation: "create" | "update" | "delete",
  id: string | null,
  patch: Record<string, unknown> = {},
) {
  const row = assertResult(
    (await input.sessionClient
      .rpc("write_missionary_task", {
        p_tenant_id: input.tenantId,
        p_operation: operation,
        p_task_id: id,
        p_patch: patch,
      })
      .select(
        operation === "delete"
          ? "id"
          : "id, missionary_id, donor_id, title, description, task_type, status, priority, sort_key, due_date, completed_at, created_at, updated_at",
      )
      .single()) as unknown as SupabaseResult<WrittenTaskRow>,
    "Missionary task or donor relationship not found",
  );
  if (operation === "delete") return;

  let donor: MissionaryPortalTaskRow["donor"] = null;
  if (row.donor_id) {
    try {
      const partnerRes = (await input.sessionClient
        .rpc("missionary_own_partners", { p_donor_ids: [row.donor_id] })
        .select(
          "id, name, email, avatar_url, giving_preferences, donor_is_restricted_party",
        )
        .maybeSingle()) as unknown as SupabaseResult<{
        id: string;
        name: string | null;
        email: string | null;
        avatar_url: string | null;
        giving_preferences?: MissionaryPortalDonorRow["giving_preferences"];
        donor_is_restricted_party?: boolean | null;
      }>;
      if (partnerRes.error && partnerRes.error.code !== "PGRST116") {
        console.error(
          "[missionary-portal] Post-write task donor enrichment failed",
          partnerRes.error,
        );
      } else {
        donor = partnerRes.data ?? null;
      }
    } catch (enrichError) {
      console.error(
        "[missionary-portal] Post-write task donor enrichment threw",
        enrichError,
      );
    }
  }

  return mapMissionaryTask({
    ...row,
    updated_at: row.updated_at ?? row.created_at,
    donor,
  });
}
