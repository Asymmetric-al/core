import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { readAllAfterId } from "../shared/read-all-pages";

import type { RequestSessionClient } from "../shared/request-session-client";

type QueryError = { message?: string; code?: string } | null;

export const MEMBER_CARE_THREAD_POST_TITLE = "Care thread update";
export const MEMBER_CARE_DIRECTORY_LIMIT = 250;

export type MemberCareSignal = number | null;

export type MemberCarePriority =
  | "Healthy"
  | "Needs Attention"
  | "At Risk"
  | "Crisis";

export type MemberCareActivityType =
  | "Video Call"
  | "In-Person Visit"
  | "Check-in"
  | "Pastoral Note"
  | "Care Plan Update"
  | "Crisis Intervention"
  | "Birthday"
  | "Prayer Request";

export type MemberCarePersonnel = {
  id: string;
  name: string;
  nameMissing: boolean;
  location: string;
  timezone: string;
  status: MemberCarePriority;
  lastCheckIn: string | null;
  initials: string;
  avatarUrl?: string;
  role: string;
  region:
    | "Africa"
    | "SE Asia"
    | "Europe"
    | "Latin America"
    | "Middle East"
    | "North America";
  healthSignals: {
    emotional: MemberCareSignal;
    spiritual: MemberCareSignal;
    physical: MemberCareSignal;
    financial: MemberCareSignal;
  };
  careGaps: string[];
  manualAttention?: boolean;
  birthDate?: string;
};

export type MemberCareActivity = {
  kind: "thread" | "activity";
  id: string;
  personnelId: string;
  type: MemberCareActivityType;
  content: string;
  date: string;
  authorId: string;
  authorName: string;
  isPrivate: boolean;
};

export type MemberCarePrivateNote = {
  id: string;
  personnelId: string;
  content: string;
  date: string;
  authorId: string;
  authorName: string;
};

export type MemberCareGoal = {
  id: string;
  personnelId: string;
  title: string;
  status: "pending" | "active" | "completed";
  targetDate?: string;
};

export type MemberCareRequirement = {
  id: string;
  personnelId: string;
  activityType: MemberCareActivityType;
  intervalDays: number;
  notes?: string;
};

export type MemberCareDashboardSnapshot = {
  lastContacts: MemberCareLastContacts;
  personnelTotal: number;
  personnel: MemberCarePersonnel[];
  activities: MemberCareActivity[];
  goals: MemberCareGoal[];
  requirements: MemberCareRequirement[];
};

export type MemberCareLastContacts = Record<
  string,
  Partial<Record<MemberCareActivityType, string>>
>;

const ACTIVITY_DB_TYPES = [
  "video_call",
  "in_person_visit",
  "check_in",
  "pastoral_note",
  "care_plan_update",
  "crisis_intervention",
  "birthday",
  "prayer_request",
] as const;

type LastContactRow = { id: string } & Partial<
  Record<(typeof ACTIVITY_DB_TYPES)[number], { occurred_at: string }[]>
>;

type HistoryCursor = { before: string; id: string };

export type MemberCarePersonDetail = {
  openGoalCount: number;
  next: Record<HistorySection, HistoryCursor | null>;
  personnel: MemberCarePersonnel | null;
  activities: MemberCareActivity[];
  privateNotes: MemberCarePrivateNote[];
  goals: MemberCareGoal[];
  requirements: MemberCareRequirement[];
};

const regionSchema = z.enum([
  "Africa",
  "SE Asia",
  "Europe",
  "Latin America",
  "Middle East",
  "North America",
]);

const PG_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const memberCareSignalSchema = z
  .number()
  .nullable()
  .transform((value) =>
    value === null ? null : Math.min(100, Math.max(0, Math.round(value))),
  )
  .catch(null);

const healthSignalsSchema = z
  .object({
    emotional: memberCareSignalSchema,
    spiritual: memberCareSignalSchema,
    physical: memberCareSignalSchema,
    financial: memberCareSignalSchema,
  })
  .catch({
    emotional: null,
    spiritual: null,
    physical: null,
    financial: null,
  });

const lastContactActivityEntrySchema = z.object({
  occurred_at: z.string(),
});

const lastContactRowSchema = z.object({
  id: z.string(),
  video_call: z.array(lastContactActivityEntrySchema).optional(),
  in_person_visit: z.array(lastContactActivityEntrySchema).optional(),
  check_in: z.array(lastContactActivityEntrySchema).optional(),
  pastoral_note: z.array(lastContactActivityEntrySchema).optional(),
  care_plan_update: z.array(lastContactActivityEntrySchema).optional(),
  crisis_intervention: z.array(lastContactActivityEntrySchema).optional(),
  birthday: z.array(lastContactActivityEntrySchema).optional(),
  prayer_request: z.array(lastContactActivityEntrySchema).optional(),
});

const directoryRpcRowSchema = z.object({
  id: z.string().regex(PG_UUID_REGEX),
  location: z.string().nullable(),
  timezone: z.string().nullable(),
  health_status: z.string().nullable(),
  last_check_in: z.string().nullable(),
  manual_attention: z.boolean().nullable(),
  region: regionSchema,
  mission_field: z.string().nullable(),
  health_signals: healthSignalsSchema,
  birth_date: z.string().nullable(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  full_name: z.string().nullable(),
  display_name: z.string().nullable(),
  avatar_url: z.string().nullable(),
  total_count: z.coerce.number().int().nonnegative(),
});

type DirectoryRpcRow = z.infer<typeof directoryRpcRowSchema>;

type ActivityRow = {
  id: string;
  missionary_id: string;
  author_user_id: string;
  author_name_snapshot: string | null;
  type: string;
  title: string | null;
  description: string;
  occurred_at: string;
};

type GoalRow = {
  id: string;
  missionary_id: string;
  title: string;
  status: "pending" | "active" | "completed";
  target_date: string | null;
};

type RequirementRow = {
  id: string;
  missionary_id: string;
  activity_type: string;
  interval_days: number;
  notes: string | null;
};

type PrivateNoteRow = {
  id: string;
  missionary_id: string;
  author_user_id: string;
  author_name_snapshot: string | null;
  content: string;
  created_at: string;
};

function toQueryError(
  error: QueryError,
  fallback: string,
): Error & { code?: string } {
  const err: Error & { code?: string } = new Error(error?.message || fallback);

  if (error?.code !== undefined) {
    err.code = error.code;
  }

  return err;
}

function toPriority(value: string | null | undefined): MemberCarePriority {
  if (!value) {
    return "Healthy";
  }

  switch (value) {
    case "crisis": {
      return "Crisis";
    }

    case "at_risk": {
      return "At Risk";
    }

    case "needs_attention": {
      return "Needs Attention";
    }

    default: {
      return "Healthy";
    }
  }
}

function initialsFor(name: string): string {
  const parts = name.split(" ").filter(Boolean);

  return `${parts[0]?.[0] ?? "?"}${parts[1]?.[0] ?? ""}`.toUpperCase();
}

function displayNameFor(row: DirectoryRpcRow): string {
  const explicit = row.display_name?.trim() || row.full_name?.trim() || "";

  if (explicit) {
    return explicit;
  }

  return [row.first_name, row.last_name]
    .filter(
      (part): part is string => typeof part === "string" && part.length > 0,
    )
    .join(" ")
    .trim();
}

function toGoalStatus(value: string): GoalRow["status"] {
  switch (value) {
    case "active":
    case "completed":
    case "pending": {
      return value;
    }

    default: {
      return "pending";
    }
  }
}

function toActivityType(
  value: string | null | undefined,
): MemberCareActivityType {
  if (!value) {
    return "Check-in";
  }

  switch (value) {
    case "video_call": {
      return "Video Call";
    }

    case "in_person_visit": {
      return "In-Person Visit";
    }

    case "pastoral_note": {
      return "Pastoral Note";
    }

    case "care_plan_update": {
      return "Care Plan Update";
    }

    case "crisis_intervention": {
      return "Crisis Intervention";
    }

    case "birthday": {
      return "Birthday";
    }

    case "prayer_request": {
      return "Prayer Request";
    }

    default: {
      return "Check-in";
    }
  }
}

function toPersonnel(row: DirectoryRpcRow): MemberCarePersonnel {
  const name = displayNameFor(row);

  return {
    id: row.id,
    name: name || "Name not set",
    nameMissing: !name,
    location: row.location?.trim() || "Location not set",
    timezone: row.timezone || "UTC",
    status: toPriority(row.health_status),
    lastCheckIn: row.last_check_in ?? null,
    initials: name ? initialsFor(name) : "",
    avatarUrl: row.avatar_url ?? undefined,
    role: row.mission_field?.trim() || "Missionary",
    region: row.region,
    healthSignals: row.health_signals,
    careGaps: [],
    manualAttention: row.manual_attention ?? false,
    birthDate: row.birth_date ?? undefined,
  };
}

function toActivity(row: ActivityRow): MemberCareActivity {
  return {
    kind: row.title === MEMBER_CARE_THREAD_POST_TITLE ? "thread" : "activity",
    id: row.id,
    personnelId: row.missionary_id,
    type: toActivityType(row.type),
    content: row.description || row.title || "Care activity",
    date: row.occurred_at,
    authorId: row.author_user_id,
    authorName: row.author_name_snapshot || "Unknown",
    isPrivate: false,
  };
}

function toGoal(row: GoalRow): MemberCareGoal {
  return {
    id: row.id,
    personnelId: row.missionary_id,
    title: row.title,
    status: row.status,
    targetDate: row.target_date ?? undefined,
  };
}

function toRequirement(row: RequirementRow): MemberCareRequirement {
  return {
    id: row.id,
    personnelId: row.missionary_id,
    activityType: toActivityType(row.activity_type),
    intervalDays: row.interval_days,
    notes: row.notes ?? undefined,
  };
}

function toPrivateNote(row: PrivateNoteRow): MemberCarePrivateNote {
  return {
    id: row.id,
    personnelId: row.missionary_id,
    content: row.content,
    date: row.created_at,
    authorId: row.author_user_id,
    authorName: row.author_name_snapshot || "Unknown",
  };
}

async function readDirectoryRows(
  sessionClient: RequestSessionClient,
  tenantId: string,
) {
  const { data, error } = await sessionClient.rpc(
    "member_care_directory_rows",
    rpcArgs("member_care_directory_rows", {
      p_tenant_id: tenantId,
      p_personnel_id: null,
      p_limit: MEMBER_CARE_DIRECTORY_LIMIT,
    }),
  );

  if (error) {
    throw toQueryError(error, "Failed to read member care directory.");
  }

  const rows = z.array(directoryRpcRowSchema).parse(data ?? []);
  const firstRow = rows[0];
  const total = firstRow ? Math.max(firstRow.total_count, rows.length) : 0;

  return { rows, total };
}

async function readDirectoryRowById(
  sessionClient: RequestSessionClient,
  tenantId: string,
  personnelId: string,
): Promise<DirectoryRpcRow | null> {
  const { data, error } = await sessionClient.rpc(
    "member_care_directory_rows",
    {
      p_tenant_id: tenantId,
      p_personnel_id: personnelId,
      p_limit: 1,
    },
  );

  if (error) {
    throw toQueryError(error, "Failed to read member care profile.");
  }

  const rows = z.array(directoryRpcRowSchema).parse(data ?? []);

  return rows[0] ?? null;
}

async function readActivityRows(
  sessionClient: RequestSessionClient,
  tenantId: string,
  missionaryId?: string,
) {
  let query = sessionClient
    .from("member_care_activities")
    .select(
      "id, missionary_id, author_user_id, author_name_snapshot, type, title, description, occurred_at",
    )
    .eq("tenant_id", tenantId)
    .order("occurred_at", { ascending: false })
    .limit(500);

  if (missionaryId) {
    query = query.eq("missionary_id", missionaryId);
  }

  const { data, error } = await query;

  if (error) {
    throw toQueryError(error, "Failed to read member care activities.");
  }

  return data ?? [];
}

function byUpdatedNewest(
  left: { id: string; updated_at: string },
  right: { id: string; updated_at: string },
) {
  const byUpdated = Date.parse(right.updated_at) - Date.parse(left.updated_at);

  return byUpdated === 0 || Number.isNaN(byUpdated)
    ? left.id.localeCompare(right.id)
    : byUpdated;
}

async function readGoalRows(
  sessionClient: RequestSessionClient,
  tenantId: string,
) {
  const rows = await readAllAfterId(async (afterId, pageSize) => {
    let query = sessionClient
      .from("member_care_goals")
      .select("id, missionary_id, title, status, target_date, updated_at")
      .eq("tenant_id", tenantId)
      .order("id", { ascending: true })
      .limit(pageSize);

    if (afterId) {
      query = query.gt("id", afterId);
    }

    const { data, error } = await query;

    if (error) {
      throw toQueryError(error, "Failed to read member care goals.");
    }

    return { data, error: null };
  });

  return rows.sort(byUpdatedNewest).map((row): GoalRow => ({
    id: row.id,
    missionary_id: row.missionary_id,
    title: row.title,
    status: toGoalStatus(row.status),
    target_date: row.target_date,
  }));
}

async function readRequirementRows(
  sessionClient: RequestSessionClient,
  tenantId: string,
) {
  const rows = await readAllAfterId(async (afterId, pageSize) => {
    let query = sessionClient
      .from("member_care_requirements")
      .select(
        "id, missionary_id, activity_type, interval_days, notes, updated_at",
      )
      .eq("tenant_id", tenantId)
      .order("id", { ascending: true })
      .limit(pageSize);

    if (afterId) {
      query = query.gt("id", afterId);
    }

    const { data, error } = await query;

    if (error) {
      throw toQueryError(error, "Failed to read member care requirements.");
    }

    return { data, error: null };
  });

  return rows.sort(byUpdatedNewest);
}

const HISTORY_PAGE_SIZE = 50;

export const historyPageSchema = z.object({
  section: z.enum([
    "activities",
    "thread",
    "privateNotes",
    "goals",
    "requirements",
  ]),
  before: z.iso.datetime({ offset: true }),
  id: z.string().regex(PG_UUID_REGEX),
});

type HistoryPageRequest = z.infer<typeof historyPageSchema>;

type HistorySection = HistoryPageRequest["section"];

function olderRows(column: string, { before, id }: HistoryCursor) {
  return `${column}.lt.${before},and(${column}.eq.${before},id.lt.${id})`;
}

function historyPage<Row extends { id: string }, Item>(
  result: { data: Row[] | null; error: QueryError; count: number | null },
  date: (row: Row) => string,
  project: (row: Row) => Item,
) {
  const { data, error, count } = result;

  if (error || !data || count === null) {
    throw toQueryError(error, "Failed to read member care history.");
  }

  const last = data.at(-1);

  return {
    items: data.map(project),
    nextCursor:
      last && data.length < count ? { before: date(last), id: last.id } : null,
  };
}

function profileReaders(
  sessionClient: RequestSessionClient,
  tenantId: string,
  personnelId: string,
  actorUserId: string,
) {
  async function activityPage(thread: boolean, cursor?: HistoryCursor) {
    const query = sessionClient
      .from("member_care_activities")
      .select(
        "id, missionary_id, author_user_id, author_name_snapshot, type, title, description, occurred_at",
        { count: "exact" },
      )
      .eq("tenant_id", tenantId)
      .eq("missionary_id", personnelId)
      .order("occurred_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(HISTORY_PAGE_SIZE);

    if (thread) {
      query.eq("title", MEMBER_CARE_THREAD_POST_TITLE);
    } else {
      query.or(`title.is.null,title.neq.${MEMBER_CARE_THREAD_POST_TITLE}`);
    }

    if (cursor) {
      query.or(olderRows("occurred_at", cursor));
    }

    return historyPage(await query, (row) => row.occurred_at, toActivity);
  }

  return {
    activities: (cursor?: HistoryCursor) => activityPage(false, cursor),
    thread: (cursor?: HistoryCursor) => activityPage(true, cursor),
    async privateNotes(cursor?: HistoryCursor) {
      const query = sessionClient
        .from("member_care_private_notes")
        .select(
          "id, missionary_id, author_user_id, author_name_snapshot, content, created_at",
          { count: "exact" },
        )
        .eq("tenant_id", tenantId)
        .eq("missionary_id", personnelId)
        .eq("author_user_id", actorUserId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(HISTORY_PAGE_SIZE);

      if (cursor) {
        query.or(olderRows("created_at", cursor));
      }

      return historyPage(await query, (row) => row.created_at, toPrivateNote);
    },
    async goals(cursor?: HistoryCursor) {
      const query = sessionClient
        .from("member_care_goals")
        .select("id, missionary_id, title, status, target_date, updated_at", {
          count: "exact",
        })
        .eq("tenant_id", tenantId)
        .eq("missionary_id", personnelId)
        .order("updated_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(HISTORY_PAGE_SIZE);

      if (cursor) {
        query.or(olderRows("updated_at", cursor));
      }

      return historyPage(
        await query,
        (row) => row.updated_at,
        (row) => toGoal({ ...row, status: toGoalStatus(row.status) }),
      );
    },
    async requirements(cursor?: HistoryCursor) {
      const query = sessionClient
        .from("member_care_requirements")
        .select(
          "id, missionary_id, activity_type, interval_days, notes, updated_at",
          { count: "exact" },
        )
        .eq("tenant_id", tenantId)
        .eq("missionary_id", personnelId)
        .order("updated_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(HISTORY_PAGE_SIZE);

      if (cursor) {
        query.or(olderRows("updated_at", cursor));
      }

      return historyPage(await query, (row) => row.updated_at, toRequirement);
    },
  };
}

function applyGoalsAndRequirements(
  personnel: MemberCarePersonnel[],
  goals: MemberCareGoal[],
  requirements: MemberCareRequirement[],
): MemberCarePersonnel[] {
  const goalMap = new Map<string, MemberCareGoal[]>();
  const requirementMap = new Map<string, MemberCareRequirement[]>();

  for (const goal of goals) {
    const list = goalMap.get(goal.personnelId) ?? [];
    list.push(goal);
    goalMap.set(goal.personnelId, list);
  }

  for (const requirement of requirements) {
    const list = requirementMap.get(requirement.personnelId) ?? [];
    list.push(requirement);
    requirementMap.set(requirement.personnelId, list);
  }

  return personnel.map((person) => {
    const personGoals = goalMap.get(person.id) ?? [];
    const personRequirements = requirementMap.get(person.id) ?? [];

    const derivedGaps = [
      ...personGoals
        .filter((goal) => goal.status !== "completed")
        .map((goal) => goal.title),
      ...personRequirements.map(
        (requirement) =>
          requirement.notes?.trim() ||
          `${requirement.activityType} every ${requirement.intervalDays} days`,
      ),
    ];

    return {
      ...person,
      careGaps: derivedGaps,
    };
  });
}

export async function readMemberCareDirectorySnapshot(
  sessionClient: RequestSessionClient,
  tenantId: string,
): Promise<{ personnel: MemberCarePersonnel[]; total: number }> {
  const [directoryRows, goalRows, requirementRows] = await Promise.all([
    readDirectoryRows(sessionClient, tenantId),
    readGoalRows(sessionClient, tenantId),
    readRequirementRows(sessionClient, tenantId),
  ]);

  return {
    personnel: applyGoalsAndRequirements(
      directoryRows.rows.map(toPersonnel),
      goalRows.map(toGoal),
      requirementRows.map(toRequirement),
    ),
    total: directoryRows.total,
  };
}

async function readLastContacts(
  sessionClient: RequestSessionClient,
  tenantId: string,
): Promise<MemberCareLastContacts> {
  const select = [
    "id",
    ...ACTIVITY_DB_TYPES.map(
      (type) => `${type}:member_care_activities(occurred_at)`,
    ),
  ].join(", ");

  let query = sessionClient
    .from("missionaries")
    .select(select)
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(MEMBER_CARE_DIRECTORY_LIMIT);

  for (const type of ACTIVITY_DB_TYPES) {
    query = query
      .eq(`${type}.type`, type)
      .eq(`${type}.tenant_id`, tenantId)
      .order("occurred_at", { referencedTable: type, ascending: false })
      .limit(1, { referencedTable: type });
  }

  const { data, error } = await query.or(
    `title.is.null,title.neq.${MEMBER_CARE_THREAD_POST_TITLE}`,
    { referencedTable: "pastoral_note" },
  );

  if (error) {
    throw toQueryError(error, "Failed to read member care last contacts.");
  }

  const parsedRows: LastContactRow[] = z
    .array(lastContactRowSchema)
    .parse(data ?? []);

  return Object.fromEntries(
    parsedRows.map((row) => [
      row.id,
      Object.fromEntries(
        ACTIVITY_DB_TYPES.flatMap((type) => {
          const latest = row[type]?.[0]?.occurred_at;

          return latest ? [[toActivityType(type), latest]] : [];
        }),
      ),
    ]),
  );
}

export async function readMemberCareDashboardSnapshot(
  sessionClient: RequestSessionClient,
  tenantId: string,
): Promise<MemberCareDashboardSnapshot> {
  const [directoryRows, activityRows, goalRows, requirementRows, lastContacts] =
    await Promise.all([
      readDirectoryRows(sessionClient, tenantId),
      readActivityRows(sessionClient, tenantId),
      readGoalRows(sessionClient, tenantId),
      readRequirementRows(sessionClient, tenantId),
      readLastContacts(sessionClient, tenantId),
    ]);

  const goals = goalRows.map(toGoal);
  const requirements = requirementRows.map(toRequirement);

  return {
    lastContacts,
    personnelTotal: directoryRows.total,
    personnel: applyGoalsAndRequirements(
      directoryRows.rows.map(toPersonnel),
      goals,
      requirements,
    ),
    activities: activityRows.map(toActivity),
    goals,
    requirements,
  };
}

export async function readMemberCarePersonDetail(
  sessionClient: RequestSessionClient,
  tenantId: string,
  personnelId: string,
  actorUserId: string,
): Promise<MemberCarePersonDetail> {
  const read = profileReaders(
    sessionClient,
    tenantId,
    personnelId,
    actorUserId,
  );

  const [
    personnelRow,
    activities,
    thread,
    privateNotes,
    goals,
    requirements,
    openGoals,
  ] = await Promise.all([
    readDirectoryRowById(sessionClient, tenantId, personnelId),
    read.activities(),
    read.thread(),
    read.privateNotes(),
    read.goals(),
    read.requirements(),
    sessionClient
      .from("member_care_goals")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .eq("missionary_id", personnelId)
      .neq("status", "completed"),
  ]);

  if (openGoals.error || openGoals.count === null) {
    throw toQueryError(openGoals.error, "Failed to count open care goals.");
  }

  const personnel = personnelRow
    ? (applyGoalsAndRequirements(
        [toPersonnel(personnelRow)],
        goals.items,
        requirements.items,
      )[0] ?? null)
    : null;

  return {
    personnel,
    activities: [...activities.items, ...thread.items],
    privateNotes: privateNotes.items,
    goals: goals.items,
    requirements: requirements.items,
    openGoalCount: openGoals.count,
    next: {
      activities: activities.nextCursor,
      thread: thread.nextCursor,
      privateNotes: privateNotes.nextCursor,
      goals: goals.nextCursor,
      requirements: requirements.nextCursor,
    },
  };
}

export async function readMemberCareProfile(
  sessionClient: RequestSessionClient,
  tenantId: string,
  personnelId: string,
  actorUserId: string,
  page: HistoryPageRequest | undefined,
) {
  if (!page) {
    const detail = await readMemberCarePersonDetail(
      sessionClient,
      tenantId,
      personnelId,
      actorUserId,
    );

    return detail.personnel ? detail : null;
  }

  const person = await readDirectoryRowById(
    sessionClient,
    tenantId,
    personnelId,
  );

  if (!person) {
    return null;
  }

  const readers = profileReaders(
    sessionClient,
    tenantId,
    personnelId,
    actorUserId,
  );

  return await readers[page.section](page);
}
