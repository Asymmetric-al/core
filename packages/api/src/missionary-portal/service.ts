import type { Json } from "@asym/database/types";

import { buildMissionaryPortalSnapshot, mapMissionaryTask } from "./model";
import type {
  MissionaryPortalDonationRow,
  MissionaryPortalDonorRow,
  MissionaryPortalMissionaryRow,
  MissionaryPortalProfileRow,
  MissionaryPortalSnapshot,
  MissionaryPortalTask,
  MissionaryPortalTaskRow,
} from "./model";
import { readMonthlySupport } from "./monthly-support";
import { readTaskPage } from "./task-pages";
import { loadPortalFieldPolicy, projectPortalRow } from "../projection/portal";
import type { PortalAssignment } from "../projection/portal";
import { ownLegacyGiftNet } from "../shared/effective-legacy-gifts";
import {
  ApiHttpError,
  isCallerRefusal,
  logApiError,
  toApiHttpError,
} from "../shared/http-errors";
import { isRecord, isText } from "../shared/json-coerce";
import { readAllAfterId } from "../shared/read-all-pages";

import type { FieldPolicySet } from "../field-policies/reader";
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

const HOME_PARTNER_FIELDS = ["name", "email", "avatar_url"] as const;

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

async function readPart<T>(part: string, read: PromiseLike<T>) {
  try {
    return await read;
  } catch (error) {
    if (isCallerRefusal(toApiHttpError(error))) {
      throw error;
    }

    logApiError(`missionary.home.${part}`, error);

    return null;
  }
}

async function readTogether<T extends readonly Promise<unknown>[]>(
  reads: readonly [...T],
): Promise<{ [K in keyof T]: Awaited<T[K]> }> {
  await Promise.all(
    reads.map(async (read) => {
      try {
        await read;
      } catch (error) {
        if (isCallerRefusal(toApiHttpError(error))) {
          throw error;
        }
      }
    }),
  );

  return await Promise.all(reads);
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

const PORTAL_GIFT_LIMIT = 250;

async function readLegacyGifts(input: PortalOwner) {
  return assertArrayResult(
    await input.sessionClient
      .rpc("missionary_own_legacy_gifts")
      .select(DONATION_SELECT)
      .eq("tenant_id", input.tenantId)
      .order("gift_date", { ascending: false })
      .limit(PORTAL_GIFT_LIMIT),
    "Unable to load missionary gifts",
  ).map(ownLegacyGiftNet);
}

async function readPostedGifts(
  input: PortalOwner,
): Promise<MissionaryPortalDonationRow[]> {
  return assertArrayResult(
    await input.sessionClient.rpc("missionary_recent_gifts"),
    "Unable to load missionary gifts",
  ).map((gift) => ({
    id: gift.posted_gift_id,
    donor_id: gift.donor_id,
    amount: gift.amount_cents,
    currency: gift.currency,
    status: "completed",
    donation_type: gift.is_recurring ? "recurring" : "one_time",
    is_recurring: gift.is_recurring,
    gift_date: gift.gift_date,
    created_at: null,
  }));
}

async function readGivers(
  input: PortalOwner,
  gifts: readonly MissionaryPortalDonationRow[],
  policies: FieldPolicySet | null,
): Promise<MissionaryPortalDonorRow[]> {
  const donorIds = [
    ...new Set(gifts.flatMap((gift) => (gift.donor_id ? [gift.donor_id] : []))),
  ];

  if (donorIds.length === 0) {
    return [];
  }

  const donors = assertArrayResult(
    await input.sessionClient.rpc("missionary_named_partners", {
      p_donor_ids: donorIds,
    }),
    "Unable to load missionary donor relationships",
  );

  const { assignment } = input;

  if (!assignment || !policies) {
    return donors;
  }

  return donors.map((donor) => {
    const projected = projectPortalRow({
      surface: "missionary",
      recordType: "donors",
      purpose: "missionary.portal.snapshot",
      policies,
      assignment,
      readableFields: HOME_PARTNER_FIELDS,
      row: donor,
    });

    return {
      id: donor.id,
      name: projected.name ?? null,
      email: projected.email ?? null,
      avatar_url: projected.avatar_url ?? null,
    };
  });
}

async function readGiving(input: PortalOwner) {
  const [legacyGifts, postedGifts, donorPolicies] = await readTogether([
    readLegacyGifts(input),
    readPostedGifts(input),
    input.assignment
      ? loadPortalFieldPolicy(input.sessionClient, "missionary", "donors")
      : Promise.resolve(null),
  ]);

  const all = [...legacyGifts, ...postedGifts].sort((left, right) => {
    const leftDate = left.gift_date || left.created_at || "";
    const rightDate = right.gift_date || right.created_at || "";
    const byDate = rightDate.localeCompare(leftDate);

    return byDate === 0 ? right.id.localeCompare(left.id) : byDate;
  });

  const giftHistoryComplete =
    legacyGifts.length < PORTAL_GIFT_LIMIT &&
    postedGifts.length < PORTAL_GIFT_LIMIT &&
    all.length <= PORTAL_GIFT_LIMIT;

  const donations = all.slice(0, PORTAL_GIFT_LIMIT);

  return {
    donations,
    donors: await readGivers(input, donations, donorPolicies),
    giftHistoryComplete,
  };
}

async function readUpdates(input: PortalOwner, workerId: string) {
  return assertArrayResult(
    await input.sessionClient
      .from("posts")
      .select(POST_SELECT)
      .eq("tenant_id", input.tenantId)
      .eq("ministry_assignment_id", workerId)
      .eq("status", "published")
      .eq("review_state", "approved")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(10),
    "Unable to load ministry updates",
  );
}

function withoutOwnFields(
  missionary: MissionaryPortalMissionaryRow,
): MissionaryPortalMissionaryRow {
  return {
    id: missionary.id,
    tenant_id: missionary.tenant_id,
    worker_public_profile: missionary.worker_public_profile ?? null,
    timezone: missionary.timezone ?? null,
    region: missionary.region ?? null,
    bio: null,
    mission_field: null,
    funding_goal: null,
    current_funding: null,
    tagline: null,
    location: null,
    phone: null,
    cover_url: null,
    social_links: null,
  };
}

async function projectOwnRecord(
  input: PortalOwner,
  missionary: MissionaryPortalMissionaryRow,
): Promise<MissionaryPortalMissionaryRow> {
  if (!input.assignment) {
    return missionary;
  }

  const projected = projectPortalRow({
    surface: "missionary",
    recordType: "missionaries",
    purpose: "missionary.portal.snapshot",
    policies: await loadPortalFieldPolicy(
      input.sessionClient,
      "missionary",
      "missionaries",
    ),
    assignment: input.assignment,
    readableFields: MISSIONARY_PROJECTED_SELF_FIELDS,
    row: missionary,
  });

  return {
    ...withoutOwnFields(missionary),
    bio: projected.bio ?? null,
    mission_field: projected.mission_field ?? null,
    funding_goal: projected.funding_goal ?? null,
    current_funding: projected.current_funding ?? null,
    tagline: projected.tagline ?? null,
    location: projected.location ?? null,
    phone: projected.phone ?? null,
    cover_url: projected.cover_url ?? null,
    social_links: projected.social_links ?? null,
  };
}

type PortalSnapshotResponse = Omit<MissionaryPortalSnapshot, "tasks"> & {
  tasks?: MissionaryPortalSnapshot["tasks"];
};

export function getMissionaryPortalSnapshot(
  input: PortalOwner & { omitTaskCards?: false },
): Promise<MissionaryPortalSnapshot>;
export function getMissionaryPortalSnapshot(
  input: PortalOwner & { omitTaskCards: boolean },
): Promise<Omit<MissionaryPortalSnapshot, "tasks">>;
export async function getMissionaryPortalSnapshot(
  input: PortalOwner & { omitTaskCards?: boolean },
): Promise<PortalSnapshotResponse> {
  const { profile, missionary } = await resolveMissionaryPortalContext(input);

  const [giving, openTasks, posts, monthlySupport, ownRecord] =
    await Promise.all([
      readPart("gifts", readGiving(input)),
      input.omitTaskCards
        ? undefined
        : readPart(
            "tasks",
            readTaskPage(input.sessionClient, { view: "open", limit: 100 }),
          ),
      readPart("updates", readUpdates(input, missionary.id)),
      readPart("monthly-support", readMonthlySupport(input.sessionClient)),
      readPart("own-record", projectOwnRecord(input, missionary)),
    ]);

  const { tasks: _tasks, ...snapshot } = buildMissionaryPortalSnapshot({
    profile,
    missionary: ownRecord ?? withoutOwnFields(missionary),
    donations: giving?.donations ?? null,
    donors: giving?.donors ?? null,
    giftHistoryComplete: giving?.giftHistoryComplete ?? false,
    monthlySupport,
    tasks: [],
    posts,
  });

  return {
    ...snapshot,
    publicPage: ownRecord && snapshot.publicPage,
    ...(openTasks !== undefined && { tasks: openTasks && openTasks.tasks }),
  };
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
