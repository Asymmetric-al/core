import { createHash } from "node:crypto";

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
  "all" | "inbox" | "agent" | "team" | "label";

export interface SupportReportExportParams {
  slice: SupportReportSlice;
  format: "csv" | "json";
  from: string;
  to: string;
  groupBy: SupportReportGroupBy;
  scopeKind: SupportReportScopeKind;
  scopeId: string | null;
  businessHoursOnly: boolean;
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

interface RawConversation {
  id: string;
  inbox_id: string;
  status: string;
  assignee_agent_id: string | null;
  team_id: string | null;
  first_responded_at: string | null;
  last_customer_message_at: string | null;
  resolved_at: string | null;
  created_at: string;
}

interface RawMessage {
  id: string;
  conversation_id: string;
  type: string;
  direction: string;
  is_private: boolean;
  posted_at: string;
}

interface RawLabel {
  id: string;
  name: string;
}

interface RawJoin {
  conversation_id: string;
  label_id: string;
}

interface RawNamed {
  id: string;
  name: string;
}

function periodKey(iso: string, groupBy: SupportReportGroupBy): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown";
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  if (groupBy === "month") return `${y}-${m}`;
  if (groupBy === "week") {
    const start = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    );
    const day = start.getUTCDay();
    const diff = (day + 6) % 7;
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
  if (!iso) return false;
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

function countByPeriod(
  dates: string[],
  groupBy: SupportReportGroupBy,
  tenantId: string,
  slice: SupportReportSlice,
): ServerSupportReportBucket[] {
  const counts = new Map<string, number>();
  for (const iso of dates) {
    const key = periodKey(iso, groupBy);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => {
      const base = { key, label: key, value, secondary: null };
      return { ...base, revision: bucketRevision(tenantId, slice, base) };
    });
}

function durationBuckets(
  values: Array<{ date: string; minutes: number }>,
  groupBy: SupportReportGroupBy,
  tenantId: string,
  slice: SupportReportSlice,
): ServerSupportReportBucket[] {
  const grouped = new Map<string, number[]>();
  for (const entry of values) {
    const key = periodKey(entry.date, groupBy);
    const list = grouped.get(key) ?? [];
    list.push(entry.minutes);
    grouped.set(key, list);
  }
  return [...grouped.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, list]) => {
      const avg = Math.round(
        list.reduce((sum, n) => sum + n, 0) / Math.max(list.length, 1),
      );
      const base = { key, label: key, value: avg, secondary: list.length };
      return { ...base, revision: bucketRevision(tenantId, slice, base) };
    });
}

export async function buildServerSupportReportSeries(
  sessionClient: Pick<RequestSessionClient, "from">,
  tenantId: string,
  params: SupportReportExportParams,
): Promise<ServerSupportReportSeries> {
  const fromMs = new Date(params.from).getTime();
  const toMs = new Date(params.to).getTime();
  const generatedAt = new Date().toISOString();

  const [convRes, msgRes, labelRes, joinRes, agentRes, teamRes] =
    await Promise.all([
      sessionClient
        .from("support_conversations")
        .select(
          "id, inbox_id, status, assignee_agent_id, team_id, first_responded_at, last_customer_message_at, resolved_at, created_at",
        )
        .eq("tenant_id", tenantId)
        .limit(2000),
      sessionClient
        .from("support_messages")
        .select("id, conversation_id, type, direction, is_private, posted_at")
        .eq("tenant_id", tenantId)
        .limit(5000),
      sessionClient
        .from("support_labels")
        .select("id, name")
        .eq("tenant_id", tenantId),
      sessionClient
        .from("support_conversation_labels")
        .select("conversation_id, label_id")
        .eq("tenant_id", tenantId),
      sessionClient
        .from("support_agents")
        .select("id, name")
        .eq("tenant_id", tenantId),
      sessionClient
        .from("support_teams")
        .select("id, name")
        .eq("tenant_id", tenantId),
    ]);

  if (convRes.error) throw new Error(convRes.error.message);
  if (msgRes.error) throw new Error(msgRes.error.message);
  if (labelRes.error) throw new Error(labelRes.error.message);
  if (joinRes.error) throw new Error(joinRes.error.message);
  if (agentRes.error) throw new Error(agentRes.error.message);
  if (teamRes.error) throw new Error(teamRes.error.message);

  const conversations = (convRes.data ?? []) as unknown as RawConversation[];
  const publicMessages = (
    (msgRes.data ?? []) as unknown as RawMessage[]
  ).filter((msg) => msg.is_private !== true && msg.type !== "note");
  const labels = (labelRes.data ?? []) as unknown as RawLabel[];
  const joins = (joinRes.data ?? []) as unknown as RawJoin[];
  const agents = (agentRes.data ?? []) as unknown as RawNamed[];
  const teams = (teamRes.data ?? []) as unknown as RawNamed[];

  const labelsByConv = new Map<string, Set<string>>();
  for (const join of joins) {
    const set = labelsByConv.get(join.conversation_id) ?? new Set<string>();
    set.add(join.label_id);
    labelsByConv.set(join.conversation_id, set);
  }

  const scoped = conversations.filter((conv) => {
    if (params.scopeKind === "all" || !params.scopeId) return true;
    if (params.scopeKind === "inbox") return conv.inbox_id === params.scopeId;
    if (params.scopeKind === "agent")
      return conv.assignee_agent_id === params.scopeId;
    if (params.scopeKind === "team") return conv.team_id === params.scopeId;
    if (params.scopeKind === "label")
      return labelsByConv.get(conv.id)?.has(params.scopeId) === true;
    return true;
  });

  const scopedIds = new Set(scoped.map((c) => c.id));
  const inRangeConvs = scoped.filter((c) =>
    withinRange(c.created_at, fromMs, toMs),
  );
  const inRangeMessages = publicMessages.filter(
    (m) =>
      scopedIds.has(m.conversation_id) &&
      withinRange(m.posted_at, fromMs, toMs),
  );

  let unit: ServerSupportReportSeries["unit"] = "count";
  let buckets: ServerSupportReportBucket[] = [];

  switch (params.slice) {
    case "volume":
      buckets = countByPeriod(
        inRangeConvs.map((c) => c.created_at),
        params.groupBy,
        tenantId,
        params.slice,
      );
      break;
    case "messages-received":
      buckets = countByPeriod(
        inRangeMessages
          .filter((m) => m.direction === "inbound")
          .map((m) => m.posted_at),
        params.groupBy,
        tenantId,
        params.slice,
      );
      break;
    case "messages-sent":
      buckets = countByPeriod(
        inRangeMessages
          .filter((m) => m.direction === "outbound")
          .map((m) => m.posted_at),
        params.groupBy,
        tenantId,
        params.slice,
      );
      break;
    case "resolution-count":
      buckets = countByPeriod(
        scoped
          .filter((c) => withinRange(c.resolved_at, fromMs, toMs))
          .map((c) => c.resolved_at!),
        params.groupBy,
        tenantId,
        params.slice,
      );
      break;
    case "open-count": {
      const open = scoped.filter((c) => c.status === "open").length;
      const base = { key: "open", label: "Open", value: open, secondary: null };
      buckets = [
        { ...base, revision: bucketRevision(tenantId, params.slice, base) },
      ];
      break;
    }
    case "snoozed-count": {
      const snoozed = scoped.filter((c) => c.status === "snoozed").length;
      const base = {
        key: "snoozed",
        label: "Snoozed",
        value: snoozed,
        secondary: null,
      };
      buckets = [
        { ...base, revision: bucketRevision(tenantId, params.slice, base) },
      ];
      break;
    }
    case "customer-waiting": {
      unit = "minutes";
      const nowMs = Date.now();
      const samples = scoped
        .filter((c) => c.status === "open" && c.last_customer_message_at)
        .map((c) => ({
          date: c.last_customer_message_at!,
          minutes: Math.max(
            0,
            Math.round(
              (nowMs - new Date(c.last_customer_message_at!).getTime()) / 60000,
            ),
          ),
        }));
      buckets = durationBuckets(
        samples,
        params.groupBy,
        tenantId,
        params.slice,
      );
      break;
    }
    case "first-response": {
      unit = "minutes";
      const samples = inRangeConvs
        .filter((c) => c.first_responded_at)
        .map((c) => ({
          date: c.created_at,
          minutes: Math.max(
            0,
            Math.round(
              (new Date(c.first_responded_at!).getTime() -
                new Date(c.created_at).getTime()) /
                60000,
            ),
          ),
        }));
      buckets = durationBuckets(
        samples,
        params.groupBy,
        tenantId,
        params.slice,
      );
      break;
    }
    case "resolution": {
      unit = "minutes";
      const samples = inRangeConvs
        .filter((c) => c.resolved_at)
        .map((c) => ({
          date: c.created_at,
          minutes: Math.max(
            0,
            Math.round(
              (new Date(c.resolved_at!).getTime() -
                new Date(c.created_at).getTime()) /
                60000,
            ),
          ),
        }));
      buckets = durationBuckets(
        samples,
        params.groupBy,
        tenantId,
        params.slice,
      );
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
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, value]) => {
          const base = {
            key,
            label: nameById.get(key) ?? key,
            value,
            secondary: null,
          };
          return {
            ...base,
            revision: bucketRevision(tenantId, params.slice, base),
          };
        });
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
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, value]) => {
          const base = {
            key,
            label:
              key === "unassigned" ? "Unassigned" : (nameById.get(key) ?? key),
            value,
            secondary: null,
          };
          return {
            ...base,
            revision: bucketRevision(tenantId, params.slice, base),
          };
        });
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
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, value]) => {
          const base = {
            key,
            label:
              key === "unassigned" ? "Unassigned" : (nameById.get(key) ?? key),
            value,
            secondary: null,
          };
          return {
            ...base,
            revision: bucketRevision(tenantId, params.slice, base),
          };
        });
      break;
    }
  }

  const total = buckets.reduce((sum, b) => sum + b.value, 0);
  return { slice: params.slice, generatedAt, unit, total, buckets };
}
