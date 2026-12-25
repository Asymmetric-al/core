import {
  buildNeedsAttentionGroups,
  mapGiftUnderReview,
  mapNeedsAttentionRow,
  mergeGiftsUnderReview,
  NEEDS_ATTENTION_LIMIT,
  RETIRED_NEEDS_ATTENTION_ISSUE_TYPES,
  withoutRetiredNeedsAttention,
} from "./read-model";
import { createMissionControlTask } from "./service";
import { asString, isRecord } from "../../shared/json-coerce";
import { postgrestQuoted } from "../shared/postgrest-filter-values";

import type { NeedsAttentionItem } from "./read-model";
import type {
  MissionControlIssueType,
  MissionControlLinkedRecord,
  MissionControlTaskAssignmentMode,
} from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { toJsonObject } from "@asym/database/types";

type SupabaseAdmin = AdminSupabaseClient;

export async function ensureMissionControlQueue(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  key: string;
  name: string;
}) {
  const { data, error } = await input.supabaseAdmin
    .from("mission_control_queues")
    .upsert(
      {
        tenant_id: input.tenantId,
        key: input.key,
        name: input.name,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "tenant_id,key" },
    )
    .select("id")
    .single();

  if (error || !isRecord(data)) {
    throw new Error(
      error?.message ?? "Failed to ensure Mission Control queue.",
    );
  }

  return asString(data.id) ?? "";
}

export async function createMissionControlTaskInSupabase(input: {
  supabaseAdmin: SupabaseAdmin;
  tenantId: string;
  title: string;
  description: string;
  issueType: MissionControlIssueType;
  actorProfileId: string | null;
  assignmentMode?: MissionControlTaskAssignmentMode;
  linkedRecords: MissionControlLinkedRecord[];
}) {
  const queueId = await ensureMissionControlQueue({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    key: "finance_operations",
    name: "Finance Operations",
  });

  return await createMissionControlTask({
    tenantId: input.tenantId,
    source: "contribution_operations",
    issueType: input.issueType,
    title: input.title,
    description: input.description,
    actorProfileId: input.actorProfileId,
    queueId,
    assignmentMode: input.assignmentMode ?? "actor_and_queue",
    linkedRecords: input.linkedRecords,
    dependencies: {
      insertTask: async (task) => {
        const { data, error } = await input.supabaseAdmin
          .from("mission_control_tasks")
          .insert({
            tenant_id: task.tenantId,
            source_module: task.source,
            issue_type: task.issueType,
            title: task.title,
            description: task.description,
            urgency: task.urgency,
            assignee_profile_id: task.assigneeProfileId,
            queue_id: task.queueId,
            due_at: task.dueAt,
            created_by_profile_id: task.createdByProfileId,
            created_by_kind: task.createdByKind,
          })
          .select("id")
          .single();

        if (error || !isRecord(data)) {
          throw new Error(error?.message ?? "Failed to create task.");
        }

        return asString(data.id) ?? "";
      },
      insertLinks: async (taskId, records) => {
        if (records.length === 0) {
          return;
        }

        const { error } = await input.supabaseAdmin
          .from("mission_control_task_links")
          .insert(
            records.map((record) => ({
              tenant_id: input.tenantId,
              task_id: taskId,
              record_type: record.type,
              record_id: record.id,
              relationship: record.relationship ?? null,
              metadata: toJsonObject(record.metadata ?? {}),
            })),
          );

        if (error) {
          throw new Error(error.message);
        }
      },
      appendEvent: async (taskId, event) => {
        const { error } = await input.supabaseAdmin
          .from("mission_control_task_events")
          .insert({
            tenant_id: input.tenantId,
            task_id: taskId,
            actor_profile_id: input.actorProfileId,
            event_type: event.type || "created",
            details: toJsonObject(event),
          });

        if (error) {
          throw new Error(error.message);
        }
      },
    },
  });
}

async function listGiftsUnderReview(input: {
  sessionClient: Pick<RequestSessionClient, "from">;
  tenantId: string;
}): Promise<NeedsAttentionItem[]> {
  const gifts = new Map<string, NeedsAttentionItem>();

  let last: { id: string; updated_at: string } | undefined;

  while (gifts.size <= NEEDS_ATTENTION_LIMIT) {
    let query = input.sessionClient
      .from("staged_gifts")
      .select("id, donation_id, review_reason, created_at, updated_at")
      .eq("tenant_id", input.tenantId)
      .eq("status", "needs_review")
      .is("fund_id", null)
      .is("missionary_id", null);

    if (last) {
      const updatedAt = postgrestQuoted(last.updated_at);

      query = query.or(
        `updated_at.lt.${updatedAt},and(updated_at.eq.${updatedAt},id.gt.${last.id})`,
      );
    }

    const staged = await query
      .order("updated_at", { ascending: false })
      .order("id", { ascending: true })
      .limit(NEEDS_ATTENTION_LIMIT);

    if (staged.error) {
      throw new Error(staged.error.message);
    }

    const page = staged.data ?? [];

    if (page.length === 0) {
      break;
    }

    const lineBased = await input.sessionClient
      .from("donations")
      .select("id")
      .eq("tenant_id", input.tenantId)
      .eq("intake_format", "line_based")
      .in(
        "id",
        page.map((gift) => gift.donation_id),
      );

    if (lineBased.error) {
      throw new Error(lineBased.error.message);
    }

    const lineBasedIds = new Set((lineBased.data ?? []).map((gift) => gift.id));

    for (const gift of page) {
      if (lineBasedIds.has(gift.donation_id)) {
        gifts.set(gift.id, mapGiftUnderReview(gift));
      }
    }

    if (page.length < NEEDS_ATTENTION_LIMIT) {
      break;
    }

    last = page.at(-1);
  }

  return [...gifts.values()];
}

const WAITING_RECEIPT_ISSUE_TYPE = "receipt_answer_missing";

export async function listContributionNeedsAttention(input: {
  sessionClient: Pick<RequestSessionClient, "from">;
  tenantId: string;
}) {
  const openItems = () =>
    input.sessionClient
      .from("mission_control_attention_items")
      .select(
        "id, task_id, issue_type, urgency, status, summary, dedupe_key, first_seen_at, last_seen_at, details",
      )
      .eq("tenant_id", input.tenantId)
      .eq("status", "open");

  const [attention, waitingReceipts, underReview] = await Promise.all([
    openItems()
      // Retired kinds are excluded in the query so they never use up the row
      // limit; the rows stay in place as history.
      .not(
        "issue_type",
        "in",
        `(${[...RETIRED_NEEDS_ATTENTION_ISSUE_TYPES, WAITING_RECEIPT_ISSUE_TYPE].join(",")})`,
      )
      .order("urgency", { ascending: true })
      .order("last_seen_at", { ascending: false })
      .limit(NEEDS_ATTENTION_LIMIT + 1),
    openItems()
      .eq("issue_type", WAITING_RECEIPT_ISSUE_TYPE)
      .order("first_seen_at", { ascending: true })
      .limit(NEEDS_ATTENTION_LIMIT + 1),
    listGiftsUnderReview(input),
  ]);

  if (attention.error) {
    throw new Error(attention.error.message);
  }

  if (waitingReceipts.error) {
    throw new Error(waitingReceipts.error.message);
  }

  const tasks = attention.data ?? [];
  const receipts = waitingReceipts.data ?? [];

  const merged = mergeGiftsUnderReview(
    withoutRetiredNeedsAttention(
      tasks.slice(0, NEEDS_ATTENTION_LIMIT).map(mapNeedsAttentionRow),
    ),
    underReview,
  );

  const items = [
    ...merged.items,
    ...receipts.slice(0, NEEDS_ATTENTION_LIMIT).map(mapNeedsAttentionRow),
  ];

  return {
    groups: buildNeedsAttentionGroups(items),
    items,
    hasMore:
      merged.hasMore ||
      tasks.length > NEEDS_ATTENTION_LIMIT ||
      receipts.length > NEEDS_ATTENTION_LIMIT,
  };
}
