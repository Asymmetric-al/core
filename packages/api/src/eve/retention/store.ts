import { z } from "zod";

import {
  EVE_ARTIFACT_KINDS,
  EVE_RETENTION_HOLD_TYPES,
  EVE_RETENTION_SCOPE_TYPES,
} from "./types";
import { commandClient } from "../../posts/command-client";
import { newestFirst } from "../../shared/newest-first";
import { readAllAfterId } from "../../shared/read-all-pages";

import type {
  EveReplayArtifact,
  EveRetentionAdminView,
  EveRetentionCategory,
  EveRetentionHold,
  EveRetentionLifecycleEvent,
} from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const categorySchema = z.object({
  category: z.string(),
  retention_days: z.number().int(),
  metadata_only: z.boolean(),
  description: z.string(),
});

const artifactSchema = z.object({
  id: z.uuid(),
  run_id: z.uuid().nullable(),
  category: z.string(),
  artifact_kind: z.enum(EVE_ARTIFACT_KINDS),
  redacted_summary: z.string(),
  content_type: z.string().nullable(),
  byte_size: z.number().int().nullable(),
  sha256: z.string().nullable(),
  status: z.enum(["upload_pending", "available", "delete_pending", "expired"]),
  expires_at: z.string(),
  created_at: z.string(),
});

const holdSchema = z.object({
  id: z.uuid(),
  hold_type: z.enum(EVE_RETENTION_HOLD_TYPES),
  scope_type: z.enum(EVE_RETENTION_SCOPE_TYPES),
  target_id: z.string(),
  reason: z.string(),
  status: z.enum(["active", "cleared"]),
  created_at: z.string(),
  cleared_at: z.string().nullable(),
});

const lifecycleSchema = z.object({
  id: z.uuid(),
  action: z.string(),
  target_type: z.string(),
  target_id: z.string(),
  detail: z.record(z.string(), z.json()),
  created_at: z.string(),
});

const HOLD_COLUMNS =
  "id, hold_type, scope_type, target_id, reason, status, created_at, cleared_at";

const CLEARED_HOLD_HISTORY = 50;

type CategoryRow = z.output<typeof categorySchema>;

type ArtifactRow = z.output<typeof artifactSchema>;

type HoldRow = z.output<typeof holdSchema>;

type LifecycleRow = z.output<typeof lifecycleSchema>;

function mapCategory(row: CategoryRow): EveRetentionCategory {
  return {
    category: row.category,
    retentionDays: row.retention_days,
    metadataOnly: row.metadata_only,
    description: row.description,
  };
}

function mapArtifact(row: ArtifactRow, nowMs: number): EveReplayArtifact {
  const abandoned =
    row.status === "upload_pending" && Date.parse(row.expires_at) <= nowMs;

  return {
    id: row.id,
    runId: row.run_id ?? undefined,
    category: row.category,
    artifactKind: row.artifact_kind,
    redactedSummary: row.redacted_summary,
    contentType: row.content_type ?? undefined,
    byteSize: row.byte_size ?? undefined,
    sha256: row.sha256 ?? undefined,
    status: abandoned ? "expired" : row.status,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

function mapHold(row: HoldRow): EveRetentionHold {
  return {
    id: row.id,
    holdType: row.hold_type,
    scopeType: row.scope_type,
    targetId: row.target_id,
    reason: row.reason,
    status: row.status,
    createdAt: row.created_at,
    clearedAt: row.cleared_at ?? undefined,
  };
}

function mapLifecycle(row: LifecycleRow): EveRetentionLifecycleEvent {
  return {
    id: row.id,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    detail: row.detail,
    createdAt: row.created_at,
  };
}

async function readEveRetentionHolds(
  client: RequestSessionClient | AdminSupabaseClient,
  tenantId: string,
): Promise<HoldRow[]> {
  const active = await readAllAfterId((afterId, pageSize) => {
    const holds = client
      .from("eve_retention_holds")
      .select(HOLD_COLUMNS)
      .eq("tenant_id", tenantId)
      .eq("status", "active");

    return (afterId === null ? holds : holds.gt("id", afterId))
      .order("id", { ascending: true })
      .limit(pageSize);
  });

  const { data, error } = await client
    .from("eve_retention_holds")
    .select(HOLD_COLUMNS)
    .eq("tenant_id", tenantId)
    .eq("status", "cleared")
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(CLEARED_HOLD_HISTORY);

  if (error) {
    throw new Error(error.message);
  }

  const cleared = data.map((row) => holdSchema.parse(row));
  const clearedIds = new Set(cleared.map((hold) => hold.id));

  return [
    ...active
      .map((row) => holdSchema.parse(row))
      .filter((hold) => !clearedIds.has(hold.id))
      .sort(newestFirst("created_at")),
    ...cleared,
  ];
}

export async function loadEveRetentionAdminView(input: {
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId: string;
  ownerProfileId: string;
}): Promise<EveRetentionAdminView> {
  const client = input.sessionClient ?? input.supabaseAdmin;

  if (!client) {
    throw new Error("Eve retention store client is unavailable.");
  }

  const [categories, artifacts, holds, lifecycle, expired] = await Promise.all([
    input.sessionClient
      ? commandClient(input.sessionClient).rpc(
          "read_eve_retention_categories_for_session",
          { p_tenant_id: input.tenantId },
        )
      : client
          .from("eve_retention_categories")
          .select("category, retention_days, metadata_only, description")
          .order("category"),
    client
      .from("eve_replay_artifacts")
      .select(
        "id, run_id, category, artifact_kind, redacted_summary, content_type, byte_size, sha256, status, expires_at, created_at",
      )
      .eq("tenant_id", input.tenantId)
      .eq("owner_profile_id", input.ownerProfileId)
      .order("created_at", { ascending: false })
      .limit(50),
    readEveRetentionHolds(client, input.tenantId),
    client
      .from("eve_retention_lifecycle_events")
      .select("id, action, target_type, target_id, detail, created_at")
      .eq("tenant_id", input.tenantId)
      .neq("action", "records.expired")
      .order("created_at", { ascending: false })
      .limit(100),
    client
      .from("eve_retention_lifecycle_events")
      .select("created_at", { count: "exact" })
      .eq("tenant_id", input.tenantId)
      .eq("action", "records.expired")
      .order("created_at", { ascending: false })
      .limit(1),
  ]);

  for (const result of [categories, artifacts, lifecycle, expired]) {
    if (result.error) {
      throw new Error(result.error.message);
    }
  }

  const categoryRows = Array.isArray(categories.data) ? categories.data : [];
  const newest = expired.data?.[0];
  const nowMs = Date.now();

  return {
    categories: categoryRows.map((row) =>
      mapCategory(categorySchema.parse(row)),
    ),
    artifacts: (artifacts.data ?? []).map((row) =>
      mapArtifact(artifactSchema.parse(row), nowMs),
    ),
    holds: holds.map(mapHold),
    lifecycle: (lifecycle.data ?? []).map((row) =>
      mapLifecycle(lifecycleSchema.parse(row)),
    ),
    expiredRecords: {
      count: expired.count ?? 0,
      newestAt: newest
        ? lifecycleSchema.pick({ created_at: true }).parse(newest).created_at
        : null,
    },
  };
}
