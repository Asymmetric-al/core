import { z } from "zod";

import {
  EVE_POLICY_STATUSES,
  createEngagedEveKillSwitchState,
  eveKillSwitchStateSchema,
} from "./types";
import { commandClient } from "../../posts/command-client";

import type {
  EveGovernanceAdminView,
  EveGovernanceDecisionRecord,
  EveGovernanceSnapshot,
  EveGovernanceStore,
  EveRunSummary,
} from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { EveAuditEventRecord } from "../audit/types";
import { isFalsyJson } from "../value-guards";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { toJsonObject } from "@asym/database/types";

const governanceStateRowSchema = z.object({
  release_enabled: z.boolean(),
  emergency_off: z.boolean(),
  kill_switch_state: eveKillSwitchStateSchema,
  policy_status: z.enum(EVE_POLICY_STATUSES),
  policy_summary: z.string().nullable(),
  state_version: z.number().int().positive(),
  updated_at: z.string(),
});

const runSummaryRowSchema = z.object({
  id: z.uuid(),
  action: z.string(),
  target: z.string().nullable(),
  governance_decision: z.enum(["allowed", "blocked"]),
  decision_reason: z.string(),
  status: z.enum(["started", "completed", "failed", "skipped", "stopped"]),
  updated_at: z.string(),
});

type GovernanceStateRow = z.output<typeof governanceStateRowSchema>;

type RunSummaryRow = z.output<typeof runSummaryRowSchema>;

function toGovernanceSnapshot(
  parsed: GovernanceStateRow,
): EveGovernanceSnapshot {
  return {
    source: "persisted",
    releaseEnabled: parsed.release_enabled,
    emergencyOff: parsed.emergency_off,
    killSwitchState: parsed.kill_switch_state,
    policyStatus: parsed.policy_status,
    policySummary: parsed.policy_summary ?? undefined,
    stateVersion: parsed.state_version,
    updatedAt: parsed.updated_at,
  };
}

function toRunSummary(parsed: RunSummaryRow): EveRunSummary {
  return {
    id: parsed.id,
    action: parsed.action,
    target: parsed.target ?? undefined,
    decision: parsed.governance_decision,
    reason: parsed.decision_reason,
    status: parsed.status,
    updatedAt: parsed.updated_at,
  };
}

export async function loadEveGovernanceSnapshot(input: {
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId?: string;
  workerMode?: boolean;
}): Promise<EveGovernanceSnapshot | null> {
  if (input.sessionClient) {
    if (!input.tenantId) {
      throw new Error("Tenant scope is required to read Eve governance state.");
    }

    const { data, error } = await commandClient(input.sessionClient).rpc(
      "read_eve_governance_snapshot_for_session",
      { p_tenant_id: input.tenantId },
    );

    if (error) {
      throw new Error(error.message);
    }

    if (isFalsyJson(data) || (Array.isArray(data) && data.length === 0)) {
      return null;
    }

    return toGovernanceSnapshot(governanceStateRowSchema.parse(data));
  }

  if (!input.supabaseAdmin) {
    throw new Error("Eve governance store client is unavailable.");
  }

  if (input.workerMode) {
    const { data, error } = await commandClient(input.supabaseAdmin).rpc(
      "read_eve_governance_for_worker",
      {},
    );

    if (error) {
      throw new Error(error.message);
    }

    if (isFalsyJson(data) || (Array.isArray(data) && data.length === 0)) {
      return null;
    }

    return toGovernanceSnapshot(governanceStateRowSchema.parse(data));
  }

  const { data, error } = await input.supabaseAdmin
    .from("eve_governance_state")
    .select(
      "release_enabled, emergency_off, kill_switch_state, policy_status, policy_summary, state_version, updated_at",
    )
    .eq("id", "global")
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return data
    ? toGovernanceSnapshot(governanceStateRowSchema.parse(data))
    : null;
}

export async function recordEveGovernanceDecision(input: {
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId?: string;
  workerMode?: boolean;
  record: EveGovernanceDecisionRecord;
}): Promise<void> {
  if (input.sessionClient) {
    if (!input.tenantId) {
      throw new Error(
        "Tenant scope is required to record Eve governance decisions.",
      );
    }

    const { error } = await commandClient(input.sessionClient).rpc(
      "record_eve_governance_decision_for_session",
      {
        p_tenant_id: input.tenantId,
        p_record: toJsonObject({
          id: input.record.id,
          action: input.record.action,
          target: input.record.target ?? null,
          decision: input.record.decision,
          reason: input.record.reason,
          status: input.record.status,
          stateVersion: input.record.stateVersion ?? null,
          accountableTrigger: input.record.accountableTrigger ?? null,
          summary: input.record.summary ?? {},
        }),
      },
    );

    if (error) {
      throw new Error(error.message);
    }

    return;
  }

  if (!input.supabaseAdmin) {
    throw new Error("Eve governance store client is unavailable.");
  }

  if (input.workerMode) {
    const { error } = await commandClient(input.supabaseAdmin).rpc(
      "record_eve_governance_decision_for_worker",
      {
        p_record: toJsonObject({
          id: input.record.id,
          action: input.record.action,
          target: input.record.target ?? null,
          decision: input.record.decision,
          reason: input.record.reason,
          status: input.record.status,
          stateVersion: input.record.stateVersion ?? null,
          initiatedByProfileId: input.record.initiatedByProfileId ?? null,
          accountableTrigger: input.record.accountableTrigger ?? null,
          summary: input.record.summary ?? {},
        }),
      },
    );

    if (error) {
      throw new Error(error.message);
    }

    return;
  }

  const now = new Date().toISOString();

  const { error } = await input.supabaseAdmin.from("eve_run_summaries").upsert(
    {
      id: input.record.id,
      action: input.record.action,
      target: input.record.target ?? null,
      governance_decision: input.record.decision,
      decision_reason: input.record.reason,
      status: input.record.status,
      state_version: input.record.stateVersion ?? null,
      initiated_by_profile_id: input.record.initiatedByProfileId ?? null,
      accountable_trigger: input.record.accountableTrigger ?? null,
      summary: toJsonObject(input.record.summary ?? {}),
      updated_at: now,
    },
    { onConflict: "id" },
  );

  if (error) {
    throw new Error(error.message);
  }
}

export function createEveGovernanceStore(
  supabaseAdmin: AdminSupabaseClient,
): EveGovernanceStore {
  return {
    loadSnapshot: () => loadEveGovernanceSnapshot({ supabaseAdmin }),
    recordDecision: (record) =>
      recordEveGovernanceDecision({ supabaseAdmin, record }),
  };
}

export function createWorkerEveGovernanceStore(
  supabaseAdmin: AdminSupabaseClient,
): EveGovernanceStore {
  return {
    loadSnapshot: () =>
      loadEveGovernanceSnapshot({ supabaseAdmin, workerMode: true }),
    recordDecision: (record) =>
      recordEveGovernanceDecision({ supabaseAdmin, workerMode: true, record }),
  };
}

export function createSessionEveGovernanceStore(
  sessionClient: RequestSessionClient,
  tenantId: string,
): EveGovernanceStore {
  return {
    loadSnapshot: () => loadEveGovernanceSnapshot({ sessionClient, tenantId }),
    recordDecision: (record) =>
      recordEveGovernanceDecision({ sessionClient, tenantId, record }),
  };
}

function defaultMissingGovernanceSnapshot(): EveGovernanceSnapshot {
  return {
    source: "missing",
    releaseEnabled: false,
    emergencyOff: false,
    killSwitchState: createEngagedEveKillSwitchState(),
    policyStatus: "not_configured",
    stateVersion: 1,
    updatedAt: new Date(0).toISOString(),
  };
}

const operatorViewAuditRowSchema = z.object({
  id: z.uuid(),
  run_id: z.uuid().nullable(),
  tenant_id: z.uuid().nullable(),
  actor_id: z.string(),
  actor_profile_id: z.uuid().nullable(),
  actor_role: z.string().nullable(),
  identity_mode: z.enum(["admin", "service", "github_bot"]),
  initiator_type: z.string(),
  initiator_id: z.string(),
  policy_id: z.string(),
  policy_status: z.string(),
  governance_state_version: z.number().int().positive().nullable(),
  action: z.string(),
  target: z.string().nullable(),
  result: z.enum(["started", "succeeded", "blocked", "failed", "skipped"]),
  tool_name: z.string().nullable(),
  subagent_name: z.string().nullable(),
  model_role: z.string(),
  evidence_summary: z.string(),
  change_summary: z.string(),
  decision_summary: z.string(),
  debug_metadata: z.record(z.string(), z.json()),
  redaction_version: z.literal("eve-audit-v1"),
  created_at: z.string(),
});

const operatorViewSchema = z.object({
  governance: governanceStateRowSchema.nullable(),
  recentRuns: z.array(runSummaryRowSchema),
  auditHistory: z.array(operatorViewAuditRowSchema),
});

export async function loadEveGovernanceOperatorView(input: {
  sessionClient: RequestSessionClient;
  tenantId: string;
}): Promise<EveGovernanceAdminView & { auditHistory: EveAuditEventRecord[] }> {
  const { data, error } = await commandClient(input.sessionClient).rpc(
    "read_eve_governance_view_for_operator",
    { p_tenant_id: input.tenantId },
  );

  if (error) {
    throw new Error(error.message);
  }

  const parsed = operatorViewSchema.parse(data);

  return {
    system: parsed.governance
      ? toGovernanceSnapshot(parsed.governance)
      : defaultMissingGovernanceSnapshot(),
    recentRuns: parsed.recentRuns.map(toRunSummary),
    auditHistory: parsed.auditHistory.map((row) => ({
      id: row.id,
      runId: row.run_id ?? undefined,
      tenantId: row.tenant_id ?? undefined,
      actorId: row.actor_id,
      actorProfileId: row.actor_profile_id ?? undefined,
      actorRole: row.actor_role ?? undefined,
      identityMode: row.identity_mode,
      initiatorType: row.initiator_type,
      initiatorId: row.initiator_id,
      policyId: row.policy_id,
      policyStatus: row.policy_status,
      governanceStateVersion: row.governance_state_version ?? undefined,
      action: row.action,
      target: row.target ?? undefined,
      result: row.result,
      toolName: row.tool_name ?? undefined,
      subagentName: row.subagent_name ?? undefined,
      modelRole: row.model_role,
      evidenceSummary: row.evidence_summary,
      changeSummary: row.change_summary,
      decisionSummary: row.decision_summary,
      debugMetadata: row.debug_metadata,
      redactionVersion: row.redaction_version,
      createdAt: row.created_at,
    })),
  };
}

export async function loadEveGovernanceAdminView(input: {
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId: string;
}): Promise<EveGovernanceAdminView> {
  const client = input.sessionClient ?? input.supabaseAdmin;

  if (!client) {
    throw new Error("Eve governance store client is unavailable.");
  }

  const [snapshot, recentRunsResult] = await Promise.all([
    loadEveGovernanceSnapshot({
      sessionClient: input.sessionClient,
      supabaseAdmin: input.supabaseAdmin,
      tenantId: input.tenantId,
    }),
    client
      .from("eve_run_summaries")
      .select(
        "id, action, target, governance_decision, decision_reason, status, updated_at",
      )
      .eq("tenant_id", input.tenantId)
      .order("updated_at", { ascending: false })
      .limit(20),
  ]);

  if (recentRunsResult.error) {
    throw new Error(recentRunsResult.error.message);
  }

  const system = snapshot ?? defaultMissingGovernanceSnapshot();

  return {
    system,
    recentRuns: (recentRunsResult.data ?? []).map((row) =>
      toRunSummary(runSummaryRowSchema.parse(row)),
    ),
  };
}
