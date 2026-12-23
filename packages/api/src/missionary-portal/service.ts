import { rpcArgs, toJsonObject } from "@asym/database/types";
import type { Json, JsonObject } from "@asym/database/types";

import { buildMissionaryPortalSnapshot, mapMissionaryTask } from "./model";
import type {
  MissionaryPortalDonationRow,
  MissionaryPortalMissionaryRow,
  MissionaryPortalPledgeRow,
  MissionaryPortalProfileRow,
  MissionaryPortalSnapshot,
  MissionaryPortalTask,
  MissionaryPortalTaskRow,
} from "./model";
import { isAnonymousToRecipient } from "./redaction";
import { loadPortalFieldPolicy, projectPortalRow } from "../projection/portal";
import type { PortalAssignment } from "../projection/portal";
import { ownLegacyGiftNet } from "../shared/effective-legacy-gifts";
import {
  ApiHttpError,
  logApiError,
  toApiHttpError,
} from "../shared/http-errors";
import { isRecord, isText } from "../shared/json-coerce";
import { loadMissionaryPostedGiftHistory } from "../shared/line-based-gifts";
import { readAllAfterId } from "../shared/read-all-pages";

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
  "id, first_name, last_name, full_name, display_name, phone";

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
  donor_named_to_worker?: boolean | null;
}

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

  if (result.data === null) {
    throw new ApiHttpError(404, fallbackMessage);
  }

  return result.data;
}

function assertArrayResult<T>(
  result: SupabaseResult<T[]>,
  fallbackMessage: string,
): T[] {
  if (result.error) {
    throw toApiHttpError(result.error, fallbackMessage);
  }

  return result.data ?? [];
}

function toTaskRow(row: OwnTaskRpcRow): MissionaryPortalTaskRow {
  return {
    id: row.id,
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
          named_to_worker: row.donor_named_to_worker ?? null,
        }
      : null,
  };
}

async function readOwnTasks(
  sessionClient: RequestSessionClient,
  donorId: string | null = null,
): Promise<OwnTaskRpcRow[]> {
  return await readAllAfterId<OwnTaskRpcRow>(async (afterId, pageSize) => {
    let query = sessionClient
      .rpc("missionary_own_tasks")
      .order("id", { ascending: true })
      .limit(pageSize);

    if (donorId) {
      query = query.eq("donor_id", donorId);
    }

    if (afterId) {
      query = query.gt("id", afterId);
    }

    return {
      data: assertArrayResult(await query, "Unable to load missionary tasks"),
      error: null,
    };
  });
}

function byTaskListOrder(left: OwnTaskRpcRow, right: OwnTaskRpcRow) {
  const bySortKey =
    (left.sort_key ?? Number.POSITIVE_INFINITY) -
    (right.sort_key ?? Number.POSITIVE_INFINITY);

  if (bySortKey !== 0 && !Number.isNaN(bySortKey)) {
    return bySortKey;
  }

  const byCreated = Date.parse(right.created_at) - Date.parse(left.created_at);

  if (byCreated !== 0 && !Number.isNaN(byCreated)) {
    return byCreated;
  }

  return left.id.localeCompare(right.id);
}

function byLastGiftNewest(
  left: { id: string; last_gift_date: string | null },
  right: { id: string; last_gift_date: string | null },
) {
  const leftAt = left.last_gift_date ? Date.parse(left.last_gift_date) : null;

  const rightAt = right.last_gift_date
    ? Date.parse(right.last_gift_date)
    : null;

  if (leftAt !== rightAt) {
    if (leftAt === null) {
      return 1;
    }

    if (rightAt === null) {
      return -1;
    }

    return rightAt - leftAt;
  }

  return left.id.localeCompare(right.id);
}

export type MissionaryPortalContext = {
  profile: MissionaryPortalProfileRow;
  missionary: MissionaryPortalMissionaryRow;
};

type ScopedClient = MissionaryScope & {
  sessionClient: RequestSessionClient;
  assignment?: PortalAssignment | null;
};

type PortalOwner = ScopedClient & { loginEmail: string | null };

function readPublicProfile(value: Json) {
  if (!isRecord(value)) {
    return null;
  }

  return {
    ...value,
    story: isText(value.story) ? value.story : null,
    tagline: isText(value.tagline) ? value.tagline : null,
    photo_url: isText(value.photo_url) ? value.photo_url : null,
  };
}

export async function resolveMissionaryPortalContext(
  input: PortalOwner,
): Promise<MissionaryPortalContext> {
  const profileResult = await input.sessionClient
    .from("profiles")
    .select(PROFILE_SELECT)
    .eq("id", input.profileId)
    .single();

  const profile = assertResult(profileResult, "Missionary profile not found");

  const missionaryResult = await input.sessionClient
    .rpc("missionary_own_workspace_record")
    .select(MISSIONARY_SELECT)
    .single();

  const missionary = assertResult(
    missionaryResult,
    "Missionary record not found",
  );

  return {
    profile: { ...profile, email: input.loginEmail },
    missionary: {
      ...missionary,
      worker_public_profile: readPublicProfile(
        missionary.worker_public_profile,
      ),
      social_links: isRecord(missionary.social_links)
        ? missionary.social_links
        : null,
    },
  };
}

export async function getMissionaryPortalSnapshot(
  input: PortalOwner,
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
      .rpc("missionary_own_legacy_gifts")
      .select(DONATION_SELECT)
      .eq("tenant_id", input.tenantId)
      .order("gift_date", { ascending: false })
      .limit(250),
    loadMissionaryPostedGiftHistory(input.sessionClient),
    readAllAfterId(async (afterId, pageSize) => {
      let query = input.sessionClient
        .rpc("missionary_own_partners")
        .order("id", { ascending: true })
        .limit(pageSize);

      if (afterId) {
        query = query.gt("id", afterId);
      }

      return {
        data: assertArrayResult(
          await query,
          "Unable to load missionary donor relationships",
        ),
        error: null,
      };
    }),
    readOwnTasks(input.sessionClient),
    input.sessionClient
      .from("posts")
      .select(POST_SELECT)
      .eq("tenant_id", input.tenantId)
      .eq("ministry_assignment_id", rawMissionary.id)
      .order("created_at", { ascending: false })
      .limit(10),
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
      row: rawMissionary,
    });

    missionary = {
      id: rawMissionary.id,
      tenant_id: rawMissionary.tenant_id,
      worker_public_profile: rawMissionary.worker_public_profile ?? null,
      timezone: rawMissionary.timezone ?? null,
      region: rawMissionary.region ?? null,
      bio: projectedSelf.bio ?? null,
      mission_field: projectedSelf.mission_field ?? null,
      funding_goal: projectedSelf.funding_goal ?? null,
      current_funding: projectedSelf.current_funding ?? null,
      tagline: projectedSelf.tagline ?? null,
      location: projectedSelf.location ?? null,
      phone: projectedSelf.phone ?? null,
      cover_url: projectedSelf.cover_url ?? null,
      social_links: projectedSelf.social_links ?? null,
    };
  }

  const legacyDonations = assertArrayResult(
    donationsResult,
    "Unable to load missionary gifts",
  ).map(ownLegacyGiftNet);

  const postedByGift = new Map<string, MissionaryPortalDonationRow>();

  for (const line of postedLines) {
    const lineDonorId = line.is_anonymous ? null : line.donor_id || null;
    const existing = postedByGift.get(line.posted_gift_id);

    if (existing) {
      existing.amount += Math.max(0, line.effective_amount_cents);

      if (line.is_anonymous) {
        existing.donor_id = null;
      }
    } else {
      postedByGift.set(line.posted_gift_id, {
        id: line.posted_gift_id,
        donor_id: lineDonorId,
        amount: Math.max(0, line.effective_amount_cents),
        currency: line.currency,
        status: "completed",
        donation_type: line.is_recurring ? "recurring" : "one_time",
        is_recurring: line.is_recurring,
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

      return byDate === 0 ? right.id.localeCompare(left.id) : byDate;
    })
    .slice(0, 250);

  const postedByDonor = new Map<
    string,
    { giftCount: number; lastGiftDate: string | null }
  >();

  for (const gift of postedDonations) {
    if (!gift.donor_id) {
      continue;
    }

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

  const donors = donorsResult.sort(byLastGiftNewest).map((donor) => {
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
      namedToWorker: mergedDonor.named_to_worker,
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
      row: mergedDonor,
    });

    return {
      id: mergedDonor.id,
      status: null,
      tags: Array.isArray(projected.tags) ? projected.tags : [],
      named_to_worker: mergedDonor.named_to_worker ?? null,
      donor_is_restricted_party: mergedDonor.donor_is_restricted_party,
      name: projected.name ?? null,
      email: projected.email ?? null,
      phone: projected.phone ?? null,
      mobile: projected.mobile ?? null,
      preferred_contact: projected.preferred_contact ?? null,
      avatar_url: projected.avatar_url ?? null,
      location: projected.location ?? null,
      total_given: projected.total_given ?? null,
      last_gift_date: projected.last_gift_date ?? null,
      last_gift_amount: projected.last_gift_amount ?? null,
      gift_count: projected.gift_count ?? null,
      frequency: projected.frequency ?? null,
      has_active_pledge: projected.has_active_pledge ?? null,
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

    if (afterId) {
      query = query.gt("id", afterId);
    }

    const page = assertArrayResult(
      await query,
      "Unable to load missionary pledges",
    );

    pledges.push(...page);

    const last = page.at(-1);

    if (!last || page.length < PLEDGE_PAGE_SIZE) {
      break;
    }

    afterId = last.id;
  }

  pledges.sort((a, b) => {
    if (a.created_at !== b.created_at) {
      if (a.created_at === null) {
        return -1;
      }

      if (b.created_at === null) {
        return 1;
      }

      const dateOrder = Date.parse(b.created_at) - Date.parse(a.created_at);

      if (dateOrder) {
        return dateOrder;
      }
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
      .map(toTaskRow)
      .filter(
        (row) => !CLOSED_TASK_STATUSES.has(mapMissionaryTask(row).status),
      ),
    posts: assertArrayResult(postsResult, "Unable to load ministry updates"),
  });
}

export async function listMissionaryTasks(
  input: ScopedClient & {
    donorId?: string | null;
    mapTask?: typeof mapMissionaryTask<string>;
  },
): Promise<MissionaryPortalTask[]> {
  const rows = await readOwnTasks(input.sessionClient, input.donorId);
  const mapTask = input.mapTask ?? mapMissionaryTask;

  return rows.sort(byTaskListOrder).map((row) => mapTask(toTaskRow(row)));
}

export async function writeMissionaryTask(
  input: ScopedClient,
  operation: "create" | "update" | "delete",
  id: string | null,
  patch: JsonObject = {},
): Promise<MissionaryPortalTask<string | null> | null> {
  const args = rpcArgs("write_missionary_task", {
    p_tenant_id: input.tenantId,
    p_operation: operation,
    p_task_id: id,
    p_patch: toJsonObject(patch),
  });

  if (operation === "delete") {
    assertResult(
      await input.sessionClient
        .rpc("write_missionary_task", args)
        .select("id")
        .single(),
      "Missionary task or donor relationship not found",
    );

    return null;
  }

  const row = assertResult<
    Omit<MissionaryPortalTaskRow<string | null>, "donor">
  >(
    await input.sessionClient
      .rpc("write_missionary_task", args)
      .select(
        "id, donor_id, title, description, task_type, status, priority, sort_key, due_date, completed_at, created_at, updated_at",
      )
      .single(),
    "Missionary task or donor relationship not found",
  );

  let donor: MissionaryPortalTaskRow["donor"] = null;

  if (row.donor_id) {
    try {
      const partnerRes = await input.sessionClient
        .rpc("missionary_own_partners", { p_donor_ids: [row.donor_id] })
        .select("id, name, email, avatar_url, named_to_worker")
        .maybeSingle();

      if (partnerRes.error && partnerRes.error.code !== "PGRST116") {
        logApiError(
          "missionary_portal.task_donor_enrichment",
          partnerRes.error,
        );
      } else {
        donor = partnerRes.data
          ? {
              ...partnerRes.data,
              named_to_worker: partnerRes.data.named_to_worker ?? null,
            }
          : null;
      }
    } catch (enrichError) {
      logApiError("missionary_portal.task_donor_enrichment", enrichError);
    }
  }

  return mapMissionaryTask({
    ...row,
    updated_at: row.updated_at ?? row.created_at,
    donor,
  });
}
