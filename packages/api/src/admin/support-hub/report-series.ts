import { createHash } from "node:crypto";

import { normalizeSupportClockTime } from "@asym/database/collections/support-hub.schema";
import { z } from "zod";

import { SUPPORT_SENT_DELIVERY_STATES } from "./answers";
import { ApiHttpError } from "../../shared/http-errors";

import type { RequestSessionClient } from "../../shared/request-session-client";

export const SUPPORT_REPORT_SLICES = [
  "volume",
  "messages-received",
  "messages-sent",
  "customer-waiting",
  "resolution-count",
  "open-count",
  "snoozed-count",
  "first-response",
  "resolution",
  "label-mix",
  "agent-mix",
  "team-mix",
] as const;

export type SupportReportSlice = (typeof SUPPORT_REPORT_SLICES)[number];

export type SupportReportGroupBy = "day" | "week" | "month";

export type SupportReportScopeKind =
  | "all"
  | "inbox"
  | "agent"
  | "team"
  | "label";

export interface SupportReportExportParams {
  slice: SupportReportSlice;
  format: "csv" | "json";
  from: string;
  to: string;
  groupBy: SupportReportGroupBy;
  scopeKind: SupportReportScopeKind;
  scopeId: string | null;
  businessHoursOnly: boolean;
  tz?: string;
  columns: string[] | null;
}

export interface ServerSupportReportBucket {
  key: string;
  label: string;
  value: number;
  secondary: number | null;
  revision: string;
}

export interface ServerSupportReportSeries {
  slice: SupportReportSlice;
  generatedAt: string;
  unit: "count" | "minutes" | "percent";
  total: number;
  buckets: ServerSupportReportBucket[];
}

export interface BuildSupportReportOptions {
  pageSize?: number;
  maxRows?: number;
  now?: Date;
}

export const SUPPORT_REPORT_PAGE_SIZE = 1000;
export const SUPPORT_REPORT_MAX_ROWS = 50_000;

const rawConversationSchema = z.object({
  id: z.string(),
  inbox_id: z.string(),
  status: z.string(),
  assignee_agent_id: z.string().nullable().optional().default(null),
  team_id: z.string().nullable().optional().default(null),
  first_message_at: z.string().nullable().optional().default(null),
  first_responded_at: z.string().nullable().optional().default(null),
  last_customer_message_at: z.string().nullable().optional().default(null),
  last_message_direction: z.string().nullable().optional().default(null),
  snoozed_until: z.string().nullable().optional().default(null),
  resolved_at: z.string().nullable().optional().default(null),
  created_at: z.string(),
});

const rawMessageSchema = z.object({
  id: z.string(),
  conversation_id: z.string(),
  type: z.string(),
  direction: z.string(),
  is_private: z.boolean().optional().default(false),
  posted_at: z.string(),
});

const rawNamedSchema = z.object({
  id: z.string(),
  name: z.string(),
});

const rawJoinSchema = z.object({
  conversation_id: z.string(),
  label_id: z.string(),
});

const businessHoursDaySchema = z.object({
  day: z.string(),
  enabled: z.boolean(),
  openTime: z.string(),
  closeTime: z.string(),
});

const businessHoursHolidaySchema = z.object({
  date: z.string(),
});

const rawBusinessHoursSchema = z.object({
  id: z.string(),
  is_default: z.boolean().optional().default(false),
  weekly_schedule: z.array(businessHoursDaySchema).optional().default([]),
  holidays: z.array(businessHoursHolidaySchema).optional().default([]),
});

type RawBusinessHours = z.infer<typeof rawBusinessHoursSchema>;

const DAY_ORDER = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;

function parseClockMinutes(value: string): number | null {
  const normalized = normalizeSupportClockTime(value);

  if (!normalized) {
    return null;
  }

  const [hoursRaw, minutesRaw] = normalized.split(":");
  const hours = Number(hoursRaw);
  const minutes = Number(minutesRaw);

  if (Number.isNaN(hours) || Number.isNaN(minutes)) {
    return null;
  }

  return hours * 60 + minutes;
}

function isWithinBusinessHours(hours: RawBusinessHours, iso: string): boolean {
  const date = new Date(iso);

  if (Number.isNaN(date.getTime())) {
    return false;
  }

  const dateKey = date.toISOString().slice(0, 10);

  if (hours.holidays.some((holiday) => holiday.date.startsWith(dateKey))) {
    return false;
  }

  const dayName = DAY_ORDER[(date.getUTCDay() + 6) % 7];
  const dayEntry = hours.weekly_schedule.find((entry) => entry.day === dayName);

  if (!dayEntry || !dayEntry.enabled) {
    return false;
  }

  const openMinutes = parseClockMinutes(dayEntry.openTime);
  const closeMinutes = parseClockMinutes(dayEntry.closeTime);

  if (openMinutes === null || closeMinutes === null) {
    return false;
  }

  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes();

  return minutes >= openMinutes && minutes < closeMinutes;
}

function createCalendarPartsFormatter(tz: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

function periodKey(
  iso: string,
  groupBy: SupportReportGroupBy,
  formatter: Intl.DateTimeFormat,
): string {
  const date = new Date(iso);

  if (Number.isNaN(date.getTime())) {
    return "unknown";
  }

  let year = 0;
  let month = 0;
  let day = 0;

  for (const part of formatter.formatToParts(date)) {
    if (part.type === "year") {
      year = Number(part.value);
    } else if (part.type === "month") {
      month = Number(part.value);
    } else if (part.type === "day") {
      day = Number(part.value);
    }
  }

  const y = String(year).padStart(4, "0");
  const m = String(month).padStart(2, "0");
  const d = String(day).padStart(2, "0");

  if (groupBy === "month") {
    return `${y}-${m}`;
  }

  if (groupBy === "week") {
    const start = new Date(Date.UTC(year, month - 1, day));
    const dayOfWeek = start.getUTCDay();
    const diff = (dayOfWeek + 6) % 7;
    start.setUTCDate(start.getUTCDate() - diff);
    const wy = String(start.getUTCFullYear()).padStart(4, "0");
    const wm = String(start.getUTCMonth() + 1).padStart(2, "0");
    const wd = String(start.getUTCDate()).padStart(2, "0");

    return `${wy}-${wm}-${wd}`;
  }

  return `${y}-${m}-${d}`;
}

function withinRange(
  iso: string | null | undefined,
  fromMs: number,
  toMs: number,
): boolean {
  if (!iso) {
    return false;
  }

  const ts = new Date(iso).getTime();

  return !Number.isNaN(ts) && ts >= fromMs && ts < toMs;
}

function bucketRevision(
  tenantId: string,
  slice: SupportReportSlice,
  bucket: {
    key: string;
    label: string;
    value: number;
    secondary: number | null;
  },
): string {
  return createHash("sha256")
    .update(JSON.stringify([tenantId, slice, bucket]))
    .digest("hex");
}

function makeBucket(
  tenantId: string,
  slice: SupportReportSlice,
  base: {
    key: string;
    label: string;
    value: number;
    secondary: number | null;
  },
): ServerSupportReportBucket {
  return { ...base, revision: bucketRevision(tenantId, slice, base) };
}

function compareStrings(a: string, b: string): number {
  if (a < b) {
    return -1;
  }

  if (a > b) {
    return 1;
  }

  return 0;
}

function countByPeriod(
  dates: string[],
  groupBy: SupportReportGroupBy,
  formatter: Intl.DateTimeFormat,
  tenantId: string,
  slice: SupportReportSlice,
): ServerSupportReportBucket[] {
  const counts = new Map<string, number>();

  for (const iso of dates) {
    const key = periodKey(iso, groupBy, formatter);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return [...counts.entries()]
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([key, value]) =>
      makeBucket(tenantId, slice, { key, label: key, value, secondary: null }),
    );
}

function durationBuckets(
  values: { date: string; minutes: number }[],
  groupBy: SupportReportGroupBy,
  formatter: Intl.DateTimeFormat,
  tenantId: string,
  slice: SupportReportSlice,
): ServerSupportReportBucket[] {
  const grouped = new Map<string, number[]>();

  for (const entry of values) {
    const key = periodKey(entry.date, groupBy, formatter);
    const list = grouped.get(key) ?? [];
    list.push(entry.minutes);
    grouped.set(key, list);
  }

  return [...grouped.entries()]
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([key, list]) => {
      const avg = Math.round(
        list.reduce((sum, n) => sum + n, 0) / Math.max(list.length, 1),
      );

      return makeBucket(tenantId, slice, {
        key,
        label: key,
        value: avg,
        secondary: list.length,
      });
    });
}

function averageDuration(samples: { minutes: number }[]): number {
  if (samples.length === 0) {
    return 0;
  }

  return Math.round(
    samples.reduce((sum, entry) => sum + entry.minutes, 0) / samples.length,
  );
}

async function fetchAllPages<T>(
  runPage: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  schema: z.ZodType<T>,
  options: { pageSize: number; maxRows: number; resource: string },
): Promise<T[]> {
  const collected: T[] = [];

  for (let offset = 0; ;) {
    const remaining = options.maxRows - collected.length;
    const batchSize = Math.min(options.pageSize, remaining + 1);
    const { data, error } = await runPage(offset, offset + batchSize - 1);

    if (error) {
      throw new Error(error.message);
    }

    const parsed = z.array(schema).parse(data ?? []);
    collected.push(...parsed);

    if (collected.length > options.maxRows) {
      throw new ApiHttpError(
        422,
        `Support report export exceeded the maximum of ${options.maxRows} ${options.resource} rows. Narrow the date range or scope and try again.`,
      );
    }

    if (parsed.length < batchSize) {
      break;
    }

    offset += batchSize;
  }

  return collected;
}

const CREATED_RANGE_SLICES = new Set<SupportReportSlice>([
  "volume",
  "first-response",
  "resolution",
  "label-mix",
  "agent-mix",
  "team-mix",
]);

export async function buildServerSupportReportSeries(
  sessionClient: Pick<RequestSessionClient, "from">,
  tenantId: string,
  params: SupportReportExportParams,
  options: BuildSupportReportOptions = {},
): Promise<ServerSupportReportSeries> {
  const pageSize = options.pageSize ?? SUPPORT_REPORT_PAGE_SIZE;
  const maxRows = options.maxRows ?? SUPPORT_REPORT_MAX_ROWS;
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const fromMs = new Date(params.from).getTime();
  const toMs = new Date(params.to).getTime();
  const generatedAt = now.toISOString();
  const formatter = createCalendarPartsFormatter(params.tz ?? "UTC");

  const needsMessages =
    params.slice === "messages-received" || params.slice === "messages-sent";

  const needsLabels = params.slice === "label-mix";

  const needsJoins =
    params.slice === "label-mix" || params.scopeKind === "label";

  const needsAgents = params.slice === "agent-mix";
  const needsTeams = params.slice === "team-mix";
  const needsBusinessHours = params.businessHoursOnly && needsMessages;

  const conversationsPromise = fetchAllPages(
    (from, to) => {
      let query = sessionClient
        .from("support_conversations")
        .select(
          "id, inbox_id, status, assignee_agent_id, team_id, first_message_at, first_responded_at, last_customer_message_at, last_message_direction, snoozed_until, resolved_at, created_at",
        )
        .eq("tenant_id", tenantId);

      if (params.scopeKind === "inbox" && params.scopeId) {
        query = query.eq("inbox_id", params.scopeId);
      } else if (params.scopeKind === "agent" && params.scopeId) {
        query = query.eq("assignee_agent_id", params.scopeId);
      } else if (params.scopeKind === "team" && params.scopeId) {
        query = query.eq("team_id", params.scopeId);
      }

      if (CREATED_RANGE_SLICES.has(params.slice)) {
        query = query
          .gte("created_at", params.from)
          .lt("created_at", params.to);
      } else if (params.slice === "resolution-count") {
        query = query
          .gte("resolved_at", params.from)
          .lt("resolved_at", params.to);
      } else if (params.slice === "open-count") {
        query = query.in("status", ["open", "pending"]);
      } else if (params.slice === "snoozed-count") {
        query = query.eq("status", "snoozed");
      } else if (params.slice === "customer-waiting") {
        query = query
          .neq("status", "resolved")
          .eq("last_message_direction", "inbound");
      }

      return query.order("id", { ascending: true }).range(from, to);
    },
    rawConversationSchema,
    { pageSize, maxRows, resource: "conversation" },
  );

  const messagesPromise = needsMessages
    ? fetchAllPages(
        (from, to) => {
          let query = sessionClient
            .from("support_messages")
            .select(
              "id, conversation_id, type, direction, is_private, posted_at",
            )
            .eq("tenant_id", tenantId)
            .eq("is_private", false)
            .eq("type", "email")
            .gte("posted_at", params.from)
            .lt("posted_at", params.to);

          query =
            params.slice === "messages-sent"
              ? query
                  .eq("direction", "outbound")
                  .in("delivery_state", SUPPORT_SENT_DELIVERY_STATES)
              : query.eq("direction", "inbound");

          return query.order("id", { ascending: true }).range(from, to);
        },
        rawMessageSchema,
        { pageSize, maxRows, resource: "message" },
      )
    : Promise.resolve([]);

  const labelsPromise = needsLabels
    ? fetchAllPages(
        (from, to) =>
          sessionClient
            .from("support_labels")
            .select("id, name")
            .eq("tenant_id", tenantId)
            .order("id", { ascending: true })
            .range(from, to),
        rawNamedSchema,
        { pageSize, maxRows, resource: "label" },
      )
    : Promise.resolve([]);

  const joinsPromise = needsJoins
    ? fetchAllPages(
        (from, to) => {
          let query = sessionClient
            .from("support_conversation_labels")
            .select("conversation_id, label_id")
            .eq("tenant_id", tenantId);

          if (params.scopeKind === "label" && params.scopeId && !needsLabels) {
            query = query.eq("label_id", params.scopeId);
          }

          return query
            .order("conversation_id", { ascending: true })
            .order("label_id", { ascending: true })
            .range(from, to);
        },
        rawJoinSchema,
        { pageSize, maxRows, resource: "conversation label" },
      )
    : Promise.resolve([]);

  const agentsPromise = needsAgents
    ? fetchAllPages(
        (from, to) =>
          sessionClient
            .from("support_agents")
            .select("id, name")
            .eq("tenant_id", tenantId)
            .order("id", { ascending: true })
            .range(from, to),
        rawNamedSchema,
        { pageSize, maxRows, resource: "agent" },
      )
    : Promise.resolve([]);

  const teamsPromise = needsTeams
    ? fetchAllPages(
        (from, to) =>
          sessionClient
            .from("support_teams")
            .select("id, name")
            .eq("tenant_id", tenantId)
            .order("id", { ascending: true })
            .range(from, to),
        rawNamedSchema,
        { pageSize, maxRows, resource: "team" },
      )
    : Promise.resolve([]);

  const businessHoursPromise = needsBusinessHours
    ? fetchAllPages(
        (from, to) =>
          sessionClient
            .from("support_business_hours")
            .select("id, is_default, weekly_schedule, holidays")
            .eq("tenant_id", tenantId)
            .order("id", { ascending: true })
            .range(from, to),
        rawBusinessHoursSchema,
        { pageSize, maxRows, resource: "business hours" },
      )
    : Promise.resolve([]);

  const [
    conversations,
    messages,
    labels,
    joins,
    agents,
    teams,
    businessHoursRows,
  ] = await Promise.all([
    conversationsPromise,
    messagesPromise,
    labelsPromise,
    joinsPromise,
    agentsPromise,
    teamsPromise,
    businessHoursPromise,
  ]);

  const activeBusinessHours = needsBusinessHours
    ? (businessHoursRows.find((row) => row.is_default) ??
      businessHoursRows[0] ??
      null)
    : null;

  const publicMessages = messages.filter(
    (msg) => !msg.is_private && msg.type === "email",
  );

  const labelsByConv = new Map<string, Set<string>>();

  for (const join of joins) {
    const set = labelsByConv.get(join.conversation_id) ?? new Set<string>();
    set.add(join.label_id);
    labelsByConv.set(join.conversation_id, set);
  }

  const scoped = conversations.filter((conv) => {
    if (params.scopeKind === "all" || !params.scopeId) {
      return true;
    }

    if (params.scopeKind === "inbox") {
      return conv.inbox_id === params.scopeId;
    }

    if (params.scopeKind === "agent") {
      return conv.assignee_agent_id === params.scopeId;
    }

    if (params.scopeKind === "team") {
      return conv.team_id === params.scopeId;
    }

    if (params.scopeKind === "label") {
      return labelsByConv.get(conv.id)?.has(params.scopeId) === true;
    }

    return true;
  });

  const scopedIds = new Set(scoped.map((c) => c.id));

  const inRangeConvs = scoped.filter((c) =>
    withinRange(c.created_at, fromMs, toMs),
  );

  const inRangeMessages = publicMessages.filter(
    (m) =>
      scopedIds.has(m.conversation_id) &&
      withinRange(m.posted_at, fromMs, toMs) &&
      (!activeBusinessHours ||
        isWithinBusinessHours(activeBusinessHours, m.posted_at)),
  );

  let unit: ServerSupportReportSeries["unit"] = "count";
  let buckets: ServerSupportReportBucket[] = [];
  let total = 0;

  switch (params.slice) {
    case "volume": {
      buckets = countByPeriod(
        inRangeConvs.map((c) => c.created_at),
        params.groupBy,
        formatter,
        tenantId,
        params.slice,
      );
      total = inRangeConvs.length;
      break;
    }

    case "messages-received": {
      const received = inRangeMessages.filter((m) => m.direction === "inbound");
      buckets = countByPeriod(
        received.map((m) => m.posted_at),
        params.groupBy,
        formatter,
        tenantId,
        params.slice,
      );
      total = received.length;
      break;
    }

    case "messages-sent": {
      const sent = inRangeMessages.filter((m) => m.direction === "outbound");
      buckets = countByPeriod(
        sent.map((m) => m.posted_at),
        params.groupBy,
        formatter,
        tenantId,
        params.slice,
      );
      total = sent.length;
      break;
    }

    case "resolution-count": {
      const resolvedDates: string[] = [];

      for (const c of scoped) {
        if (c.resolved_at && withinRange(c.resolved_at, fromMs, toMs)) {
          resolvedDates.push(c.resolved_at);
        }
      }

      buckets = countByPeriod(
        resolvedDates,
        params.groupBy,
        formatter,
        tenantId,
        params.slice,
      );
      total = resolvedDates.length;
      break;
    }

    case "open-count": {
      const open = scoped.filter((c) => c.status === "open").length;
      const pending = scoped.filter((c) => c.status === "pending").length;
      buckets = [
        makeBucket(tenantId, params.slice, {
          key: "open",
          label: "Open",
          value: open,
          secondary: null,
        }),
        makeBucket(tenantId, params.slice, {
          key: "pending",
          label: "Pending",
          value: pending,
          secondary: null,
        }),
      ];
      total = open + pending;
      break;
    }

    case "snoozed-count": {
      const currentlySnoozed = scoped.filter(
        (c) =>
          c.status === "snoozed" &&
          (c.snoozed_until
            ? new Date(c.snoozed_until).getTime() > nowMs
            : true),
      ).length;

      const readyToWake = scoped.filter(
        (c) =>
          c.status === "snoozed" &&
          c.snoozed_until !== null &&
          new Date(c.snoozed_until).getTime() <= nowMs,
      ).length;

      buckets = [
        makeBucket(tenantId, params.slice, {
          key: "snoozed",
          label: "Currently snoozed",
          value: currentlySnoozed,
          secondary: null,
        }),
        makeBucket(tenantId, params.slice, {
          key: "ready-to-wake",
          label: "Ready to wake",
          value: readyToWake,
          secondary: null,
        }),
      ];
      total = currentlySnoozed + readyToWake;
      break;
    }

    case "customer-waiting": {
      unit = "minutes";
      const samples: { date: string; minutes: number }[] = [];

      for (const c of scoped) {
        if (
          c.status !== "resolved" &&
          c.last_message_direction === "inbound" &&
          c.last_customer_message_at
        ) {
          samples.push({
            date: c.last_customer_message_at,
            minutes: Math.max(
              0,
              Math.round(
                (nowMs - new Date(c.last_customer_message_at).getTime()) /
                  60_000,
              ),
            ),
          });
        }
      }

      buckets = durationBuckets(
        samples,
        params.groupBy,
        formatter,
        tenantId,
        params.slice,
      );
      total = averageDuration(samples);
      break;
    }

    case "first-response": {
      unit = "minutes";
      const samples: { date: string; minutes: number }[] = [];

      for (const c of inRangeConvs) {
        if (c.first_responded_at) {
          samples.push({
            date: c.created_at,
            minutes: Math.max(
              0,
              Math.round(
                (new Date(c.first_responded_at).getTime() -
                  new Date(c.first_message_at ?? c.created_at).getTime()) /
                  60_000,
              ),
            ),
          });
        }
      }

      buckets = durationBuckets(
        samples,
        params.groupBy,
        formatter,
        tenantId,
        params.slice,
      );
      total = averageDuration(samples);
      break;
    }

    case "resolution": {
      unit = "minutes";
      const samples: { date: string; minutes: number }[] = [];

      for (const c of inRangeConvs) {
        if (c.resolved_at) {
          samples.push({
            date: c.created_at,
            minutes: Math.max(
              0,
              Math.round(
                (new Date(c.resolved_at).getTime() -
                  new Date(c.first_message_at ?? c.created_at).getTime()) /
                  60_000,
              ),
            ),
          });
        }
      }

      buckets = durationBuckets(
        samples,
        params.groupBy,
        formatter,
        tenantId,
        params.slice,
      );
      total = averageDuration(samples);
      break;
    }

    case "label-mix": {
      const counts = new Map<string, number>();

      for (const conv of inRangeConvs) {
        for (const labelId of labelsByConv.get(conv.id) ?? []) {
          counts.set(labelId, (counts.get(labelId) ?? 0) + 1);
        }
      }

      const nameById = new Map(labels.map((l) => [l.id, l.name]));
      buckets = [...counts.entries()]
        .sort(([a], [b]) => compareStrings(a, b))
        .map(([key, value]) =>
          makeBucket(tenantId, params.slice, {
            key,
            label: nameById.get(key) ?? key,
            value,
            secondary: null,
          }),
        );
      total = inRangeConvs.length;
      break;
    }

    case "agent-mix": {
      const counts = new Map<string, number>();

      for (const conv of inRangeConvs) {
        const key = conv.assignee_agent_id ?? "unassigned";
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }

      const nameById = new Map(agents.map((a) => [a.id, a.name]));
      buckets = [...counts.entries()]
        .sort(([a], [b]) => compareStrings(a, b))
        .map(([key, value]) =>
          makeBucket(tenantId, params.slice, {
            key,
            label:
              key === "unassigned" ? "Unassigned" : (nameById.get(key) ?? key),
            value,
            secondary: null,
          }),
        );
      total = inRangeConvs.length;
      break;
    }

    case "team-mix": {
      const counts = new Map<string, number>();

      for (const conv of inRangeConvs) {
        const key = conv.team_id ?? "unassigned";
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }

      const nameById = new Map(teams.map((t) => [t.id, t.name]));
      buckets = [...counts.entries()]
        .sort(([a], [b]) => compareStrings(a, b))
        .map(([key, value]) =>
          makeBucket(tenantId, params.slice, {
            key,
            label:
              key === "unassigned" ? "Unassigned" : (nameById.get(key) ?? key),
            value,
            secondary: null,
          }),
        );
      total = inRangeConvs.length;
      break;
    }

    default: {
      const exhaustiveSlice: never = params.slice;

      return exhaustiveSlice;
    }
  }

  return { slice: params.slice, generatedAt, unit, total, buckets };
}
