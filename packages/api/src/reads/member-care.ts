import { z } from "zod";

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

const activityRowSchema = z.object({
  id: z.string(),
  missionary_id: z.string(),
  author_user_id: z.string(),
  author_name_snapshot: z.string().nullable(),
  type: z.string(),
  title: z.string().nullable(),
  description: z.string(),
  occurred_at: z.string(),
});

const goalRowSchema = z.object({
  id: z.string(),
  missionary_id: z.string(),
  title: z.string(),
  status: z.enum(["pending", "active", "completed"]).catch("pending"),
  target_date: z.string().nullable(),
});

const requirementRowSchema = z.object({
  id: z.string(),
  missionary_id: z.string(),
  activity_type: z.string(),
  interval_days: z.number(),
  notes: z.string().nullable(),
});

const privateNoteRowSchema = z.object({
  id: z.string(),
  missionary_id: z.string(),
  author_user_id: z.string(),
  author_name_snapshot: z.string().nullable(),
  content: z.string(),
  created_at: z.string(),
});

const updatedSchema = z.object({ updated_at: z.string() });

function sectionSchema<Row extends z.ZodType>(row: Row) {
  return z.object({ rows: z.array(row), has_more: z.boolean() });
}

const sectionSchemas = {
  activities: sectionSchema(activityRowSchema),
  thread: sectionSchema(activityRowSchema),
  privateNotes: sectionSchema(privateNoteRowSchema),
  goals: sectionSchema(goalRowSchema.extend(updatedSchema.shape)),
  requirements: sectionSchema(requirementRowSchema.extend(updatedSchema.shape)),
};

const profileAnswerSchema = z.object({
  person: directoryRpcRowSchema,
  open_goals: z.number().int().nonnegative(),
  sections: z.object(sectionSchemas),
});

const profilePageAnswerSchema = z.object({
  sections: z.object(sectionSchemas).partial(),
});

const overviewAnswerSchema = z.object({
  people: z.array(directoryRpcRowSchema),
  goals: z.array(goalRowSchema),
  requirements: z.array(requirementRowSchema),
});

const dashboardAnswerSchema = overviewAnswerSchema.extend({
  activities: z.array(activityRowSchema),
  last_contacts: z.record(z.string(), z.record(z.string(), z.string())),
});

type ActivityRow = z.infer<typeof activityRowSchema>;

type GoalRow = z.infer<typeof goalRowSchema>;

type RequirementRow = z.infer<typeof requirementRowSchema>;

type PrivateNoteRow = z.infer<typeof privateNoteRowSchema>;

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

function historyPage<Row extends { id: string }, Item>(
  { rows, has_more: hasMore }: { rows: Row[]; has_more: boolean },
  date: (row: Row) => string,
  project: (row: Row) => Item,
) {
  const last = rows.at(-1);

  return {
    items: rows.map(project),
    nextCursor: last && hasMore ? { before: date(last), id: last.id } : null,
  };
}

type Sections = z.infer<typeof profileAnswerSchema>["sections"];

const historyPages = {
  activities: (page: Sections["activities"]) =>
    historyPage(page, (row) => row.occurred_at, toActivity),
  thread: (page: Sections["thread"]) =>
    historyPage(page, (row) => row.occurred_at, toActivity),
  privateNotes: (page: Sections["privateNotes"]) =>
    historyPage(page, (row) => row.created_at, toPrivateNote),
  goals: (page: Sections["goals"]) =>
    historyPage(page, (row) => row.updated_at, toGoal),
  requirements: (page: Sections["requirements"]) =>
    historyPage(page, (row) => row.updated_at, toRequirement),
};

function olderPage(sections: Partial<Sections>, section: HistorySection) {
  const { activities, thread, privateNotes, goals, requirements } = sections;

  const pages = {
    activities: activities && historyPages.activities(activities),
    thread: thread && historyPages.thread(thread),
    privateNotes: privateNotes && historyPages.privateNotes(privateNotes),
    goals: goals && historyPages.goals(goals),
    requirements: requirements && historyPages.requirements(requirements),
  };

  return pages[section];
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

async function readOverview<Schema extends z.ZodType>(
  sessionClient: RequestSessionClient,
  dashboard: boolean,
  schema: Schema,
): Promise<z.output<Schema>> {
  const { data, error } = await sessionClient.rpc("read_member_care_overview", {
    p_dashboard: dashboard,
  });

  if (error) {
    throw toQueryError(error, "Failed to read member care.");
  }

  return schema.parse(data);
}

function directoryOf(answer: z.infer<typeof overviewAnswerSchema>) {
  const goals = answer.goals.map(toGoal);
  const requirements = answer.requirements.map(toRequirement);

  return {
    personnel: applyGoalsAndRequirements(
      answer.people.map(toPersonnel),
      goals,
      requirements,
    ),
    total: Math.max(answer.people[0]?.total_count ?? 0, answer.people.length),
    goals,
    requirements,
  };
}

export async function readMemberCareDirectorySnapshot(
  sessionClient: RequestSessionClient,
): Promise<{ personnel: MemberCarePersonnel[]; total: number }> {
  const { personnel, total } = directoryOf(
    await readOverview(sessionClient, false, overviewAnswerSchema),
  );

  return { personnel, total };
}

export async function readMemberCareDashboardSnapshot(
  sessionClient: RequestSessionClient,
): Promise<MemberCareDashboardSnapshot> {
  const answer = await readOverview(sessionClient, true, dashboardAnswerSchema);

  const { personnel, total, goals, requirements } = directoryOf(answer);

  return {
    lastContacts: Object.fromEntries(
      Object.entries(answer.last_contacts).map(([personnelId, latest]) => [
        personnelId,
        Object.fromEntries(
          Object.entries(latest).map(([type, date]) => [
            toActivityType(type),
            date,
          ]),
        ),
      ]),
    ),
    personnelTotal: total,
    personnel,
    activities: answer.activities.map(toActivity),
    goals,
    requirements,
  };
}

async function readProfile<Schema extends z.ZodType>(
  sessionClient: RequestSessionClient,
  personnelId: string,
  schema: Schema,
  page?: HistoryPageRequest,
): Promise<z.output<Schema>> {
  const { data, error } = await sessionClient.rpc("read_member_care_profile", {
    p_personnel_id: personnelId,
    ...(page && {
      p_section: page.section,
      p_before: page.before,
      p_before_id: page.id,
    }),
  });

  if (error) {
    throw toQueryError(error, "Failed to read member care profile.");
  }

  return schema.parse(data);
}

export async function readMemberCarePersonDetail(
  sessionClient: RequestSessionClient,
  personnelId: string,
): Promise<MemberCarePersonDetail> {
  const answer = await readProfile(
    sessionClient,
    personnelId,
    profileAnswerSchema,
  );

  const activities = historyPages.activities(answer.sections.activities);
  const thread = historyPages.thread(answer.sections.thread);
  const privateNotes = historyPages.privateNotes(answer.sections.privateNotes);
  const goals = historyPages.goals(answer.sections.goals);
  const requirements = historyPages.requirements(answer.sections.requirements);

  return {
    personnel:
      applyGoalsAndRequirements(
        [toPersonnel(answer.person)],
        goals.items,
        requirements.items,
      )[0] ?? null,
    activities: [...activities.items, ...thread.items],
    privateNotes: privateNotes.items,
    goals: goals.items,
    requirements: requirements.items,
    openGoalCount: answer.open_goals,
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
  personnelId: string,
  page: HistoryPageRequest | undefined,
) {
  if (!page) {
    return await readMemberCarePersonDetail(sessionClient, personnelId);
  }

  const { sections } = await readProfile(
    sessionClient,
    personnelId,
    profilePageAnswerSchema,
    page,
  );

  const older = olderPage(sections, page.section);

  if (!older) {
    throw toQueryError(null, "Failed to read member care history.");
  }

  return older;
}
