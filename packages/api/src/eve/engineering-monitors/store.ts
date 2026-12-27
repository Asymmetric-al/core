import { z } from "zod";

import {
  EVE_ENGINEERING_FINDING_SEVERITIES,
  EVE_ENGINEERING_FINDING_STATUSES,
  EVE_ENGINEERING_FINDINGS_VIEW_LIMIT,
  EVE_ENGINEERING_MONITOR_RUN_STATUSES,
  EVE_ENGINEERING_MONITOR_TYPES,
} from "./types";
import type {
  EveEngineeringFinding,
  EveEngineeringMonitorAdminView,
  EveEngineeringMonitorConfig,
} from "./types";
import { commandClient } from "../../posts/command-client";
import { isFalsyJson, isPlainObject } from "../value-guards";

import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { rpcArgs, toJsonObject } from "@asym/database/types";
import type { JsonObject } from "@asym/database/types";

const configRowSchema = z.object({
  id: z.string(),
  tenant_id: z.uuid(),
  monitor_type: z.enum(EVE_ENGINEERING_MONITOR_TYPES),
  enabled: z.boolean(),
  paused: z.boolean(),
  source_type: z.enum(["event", "schedule"]),
  schedule: z.string(),
  threshold: z.record(
    z.string(),
    z.union([z.number(), z.string(), z.boolean()]),
  ),
  severity_rules: z.record(
    z.string(),
    z.enum(EVE_ENGINEERING_FINDING_SEVERITIES),
  ),
  destination_policy: z.object({
    kind: z.enum(["comment", "issue", "none"]),
    minimumSeverity: z.enum(EVE_ENGINEERING_FINDING_SEVERITIES),
  }),
  owner_key: z.string(),
  repo_owner: z.literal("Asymmetric-al"),
  repo_name: z.literal("core"),
  dedupe_window_seconds: z.number().int().positive(),
  freshness_window_seconds: z.number().int().positive(),
  policy_version: z.number().int().positive(),
  checkpoint: z.string().nullable(),
  next_run_at: z.string(),
  lease_token: z.uuid().nullable().optional(),
});

const findingRowSchema = z.object({
  id: z.uuid(),
  tenant_id: z.uuid(),
  monitor_id: z.string(),
  run_id: z.uuid(),
  signal_type: z.enum(EVE_ENGINEERING_MONITOR_TYPES),
  target_id: z.string(),
  target_revision: z.string(),
  first_observed_at: z.string(),
  last_observed_at: z.string(),
  severity: z.enum(EVE_ENGINEERING_FINDING_SEVERITIES),
  status: z.enum(EVE_ENGINEERING_FINDING_STATUSES),
  dedupe_key: z.string(),
  policy_version: z.number().int().positive(),
  safe_evidence: z.record(z.string(), z.json()),
  decision_summary: z.string(),
  observation_count: z.number().int().positive(),
});

type ConfigRow = z.output<typeof configRowSchema>;

type FindingRow = z.output<typeof findingRowSchema>;

function toConfig(value: ConfigRow): EveEngineeringMonitorConfig {
  return {
    id: value.id,
    tenantId: value.tenant_id,
    type: value.monitor_type,
    enabled: value.enabled,
    paused: value.paused,
    source: value.source_type,
    schedule: value.schedule,
    threshold: value.threshold,
    severityRules: value.severity_rules,
    destinationPolicy: value.destination_policy,
    owner: value.owner_key,
    repoOwner: value.repo_owner,
    repoName: value.repo_name,
    dedupeWindowSeconds: value.dedupe_window_seconds,
    freshnessWindowSeconds: value.freshness_window_seconds,
    policyVersion: value.policy_version,
    checkpoint: value.checkpoint ?? undefined,
    nextRunAt: value.next_run_at,
    leaseToken: value.lease_token ?? undefined,
  };
}

function toFinding(value: FindingRow): EveEngineeringFinding {
  return {
    id: value.id,
    tenantId: value.tenant_id,
    monitorId: value.monitor_id,
    runId: value.run_id,
    signalType: value.signal_type,
    targetId: value.target_id,
    targetRevision: value.target_revision,
    firstObservedAt: value.first_observed_at,
    lastObservedAt: value.last_observed_at,
    severity: value.severity,
    status: value.status,
    dedupeKey: value.dedupe_key,
    policyVersion: value.policy_version,
    safeEvidence: value.safe_evidence,
    decisionSummary: value.decision_summary,
    observationCount: value.observation_count,
  };
}

function configRow(config: EveEngineeringMonitorConfig) {
  return {
    id: config.id,
    tenant_id: config.tenantId,
    monitor_type: config.type,
    enabled: config.enabled,
    paused: config.paused,
    source_type: config.source,
    schedule: config.schedule,
    threshold: config.threshold,
    severity_rules: config.severityRules,
    destination_policy: config.destinationPolicy,
    owner_key: config.owner,
    repo_owner: config.repoOwner,
    repo_name: config.repoName,
    dedupe_window_seconds: config.dedupeWindowSeconds,
    freshness_window_seconds: config.freshnessWindowSeconds,
    policy_version: config.policyVersion,
    checkpoint: config.checkpoint ?? null,
    next_run_at: config.nextRunAt,
  };
}

export async function ensureEveEngineeringMonitorConfigs(input: {
  configs: EveEngineeringMonitorConfig[];
  supabaseAdmin: AdminSupabaseClient;
}): Promise<void> {
  const { error } = await input.supabaseAdmin
    .from("eve_engineering_monitor_configs")
    .upsert(input.configs.map(configRow), {
      onConflict: "tenant_id,id",
      ignoreDuplicates: true,
    });

  if (error) {
    throw new Error(error.message);
  }
}

export async function claimDueEveEngineeringMonitors(input: {
  leaseSeconds: number;
  limit: number;
  now: string;
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
}): Promise<EveEngineeringMonitorConfig[]> {
  const { data, error } = await input.supabaseAdmin.rpc(
    "claim_due_eve_engineering_monitors",
    {
      p_tenant_id: input.tenantId,
      p_now: input.now,
      p_limit: input.limit,
      p_lease_seconds: input.leaseSeconds,
    },
  );

  if (error) {
    throw new Error(error.message);
  }

  return z
    .array(configRowSchema)
    .parse(data ?? [])
    .map(toConfig);
}

export async function releaseEveEngineeringMonitorLease(input: {
  checkpoint?: string;
  config: EveEngineeringMonitorConfig;
  errorSummary?: string;
  nextRunAt: string;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<void> {
  if (!input.config.leaseToken) {
    throw new Error("Engineering monitor lease token is missing.");
  }

  const { error } = await input.supabaseAdmin.rpc(
    "release_eve_engineering_monitor_lease",
    rpcArgs("release_eve_engineering_monitor_lease", {
      p_tenant_id: input.config.tenantId,
      p_monitor_id: input.config.id,
      p_lease_token: input.config.leaseToken,
      p_next_run_at: input.nextRunAt,
      p_checkpoint: input.checkpoint ?? null,
      p_error_summary: input.errorSummary ?? null,
    }),
  );

  if (error) {
    throw new Error(error.message);
  }
}

export async function createEveEngineeringMonitorRun(input: {
  config: EveEngineeringMonitorConfig;
  runId: string;
  sessionId: string;
  startedAt: string;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<void> {
  const { error } = await input.supabaseAdmin
    .from("eve_engineering_monitor_runs")
    .insert({
      id: input.runId,
      tenant_id: input.config.tenantId,
      monitor_id: input.config.id,
      session_id: input.sessionId,
      policy_version: input.config.policyVersion,
      status: "running",
      finding_count: 0,
      started_at: input.startedAt,
    });

  if (error) {
    throw new Error(error.message);
  }
}

export async function finishEveEngineeringMonitorRun(input: {
  completedAt: string;
  findingCount: number;
  reason?: string;
  runId: string;
  status: "blocked" | "failed" | "succeeded" | "suppressed";
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
}): Promise<void> {
  const { error } = await input.supabaseAdmin
    .from("eve_engineering_monitor_runs")
    .update({
      completed_at: input.completedAt,
      finding_count: input.findingCount,
      reason: input.reason ?? null,
      status: input.status,
    })
    .eq("tenant_id", input.tenantId)
    .eq("id", input.runId);

  if (error) {
    throw new Error(error.message);
  }
}

export async function loadEveEngineeringFindingByDedupe(input: {
  dedupeKey: string;
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
}): Promise<EveEngineeringFinding | undefined> {
  const { data, error } = await input.supabaseAdmin
    .from("eve_engineering_findings")
    .select("*")
    .eq("tenant_id", input.tenantId)
    .eq("dedupe_key", input.dedupeKey)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return data ? toFinding(findingRowSchema.parse(data)) : undefined;
}

export async function upsertEveEngineeringFinding(input: {
  finding: EveEngineeringFinding;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<EveEngineeringFinding> {
  const value = input.finding;

  const { data, error } = await input.supabaseAdmin.rpc(
    "upsert_eve_engineering_finding",
    {
      p_id: value.id,
      p_tenant_id: value.tenantId,
      p_monitor_id: value.monitorId,
      p_run_id: value.runId,
      p_signal_type: value.signalType,
      p_target_id: value.targetId,
      p_target_revision: value.targetRevision,
      p_observed_at: value.lastObservedAt,
      p_severity: value.severity,
      p_status: value.status,
      p_dedupe_key: value.dedupeKey,
      p_policy_version: value.policyVersion,
      p_safe_evidence: toJsonObject(value.safeEvidence),
      p_decision_summary: value.decisionSummary,
    },
  );

  if (error || !isPlainObject(data)) {
    throw new Error(error?.message ?? "Finding was not saved.");
  }

  return toFinding(findingRowSchema.parse(data));
}

export async function recordEveEngineeringFindingDownstreamOutcome(input: {
  findingId: string;
  outcome: JsonObject;
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
}): Promise<void> {
  const { error } = await input.supabaseAdmin
    .from("eve_engineering_findings")
    .update({
      downstream_outcome: toJsonObject(input.outcome),
      updated_at: new Date().toISOString(),
    })
    .eq("tenant_id", input.tenantId)
    .eq("id", input.findingId);

  if (error) {
    throw new Error(error.message);
  }
}

export async function listDueEveEngineeringMonitorsForWorker(input: {
  limit: number;
  now: string;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<{ id: string; tenantId: string }[]> {
  const { data, error } = await commandClient(input.supabaseAdmin).rpc(
    "list_due_eve_engineering_monitors",
    {
      p_now: input.now,
      p_limit: input.limit,
    },
  );

  if (error) {
    throw new Error(error.message);
  }

  return z
    .array(z.object({ id: z.string(), tenant_id: z.uuid() }))
    .parse(data ?? [])
    .map((row) => ({ id: row.id, tenantId: row.tenant_id }));
}

export async function claimEveEngineeringMonitorForWorker(input: {
  expectedTenantId: string;
  leaseSeconds: number;
  monitorId: string;
  now: string;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<EveEngineeringMonitorConfig | null> {
  const { data, error } = await commandClient(input.supabaseAdmin).rpc(
    "claim_eve_engineering_monitor_for_worker",
    {
      p_expected_tenant_id: input.expectedTenantId,
      p_monitor_id: input.monitorId,
      p_now: input.now,
      p_lease_seconds: input.leaseSeconds,
    },
  );

  if (error) {
    throw new Error(error.message);
  }

  if (isFalsyJson(data)) {
    return null;
  }

  return toConfig(configRowSchema.parse(data));
}

export async function releaseEveEngineeringMonitorLeaseForWorker(input: {
  checkpoint?: string;
  config: EveEngineeringMonitorConfig;
  errorSummary?: string;
  nextRunAt: string;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<void> {
  if (!input.config.leaseToken) {
    throw new Error("Engineering monitor lease token is missing.");
  }

  const { error } = await commandClient(input.supabaseAdmin).rpc(
    "release_eve_engineering_monitor_lease_for_worker",
    rpcArgs("release_eve_engineering_monitor_lease_for_worker", {
      p_expected_tenant_id: input.config.tenantId,
      p_monitor_id: input.config.id,
      p_lease_token: input.config.leaseToken,
      p_next_run_at: input.nextRunAt,
      p_checkpoint: input.checkpoint ?? null,
      p_error_summary: input.errorSummary ?? null,
    }),
  );

  if (error) {
    throw new Error(error.message);
  }
}

export async function startEveEngineeringMonitorRunForWorker(input: {
  config: EveEngineeringMonitorConfig;
  runId: string;
  sessionId: string;
  startedAt: string;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<void> {
  const { error } = await commandClient(input.supabaseAdmin).rpc(
    "start_eve_engineering_monitor_run_for_worker",
    {
      p_expected_tenant_id: input.config.tenantId,
      p_monitor_id: input.config.id,
      p_run_id: input.runId,
      p_session_id: input.sessionId,
      p_policy_version: input.config.policyVersion,
      p_started_at: input.startedAt,
    },
  );

  if (error) {
    throw new Error(error.message);
  }
}

export async function finishEveEngineeringMonitorRunForWorker(input: {
  completedAt: string;
  findingCount: number;
  reason?: string;
  runId: string;
  status: "blocked" | "failed" | "succeeded" | "suppressed";
  supabaseAdmin: AdminSupabaseClient;
}): Promise<void> {
  const { error } = await commandClient(input.supabaseAdmin).rpc(
    "finish_eve_engineering_monitor_run_for_worker",
    rpcArgs("finish_eve_engineering_monitor_run_for_worker", {
      p_run_id: input.runId,
      p_status: input.status,
      p_finding_count: input.findingCount,
      p_completed_at: input.completedAt,
      p_reason: input.reason ?? null,
    }),
  );

  if (error) {
    throw new Error(error.message);
  }
}

export async function recordEveEngineeringFindingDownstreamOutcomeForWorker(input: {
  findingId: string;
  outcome: JsonObject;
  supabaseAdmin: AdminSupabaseClient;
}): Promise<void> {
  const { error } = await commandClient(input.supabaseAdmin).rpc(
    "record_eve_engineering_finding_outcome_for_worker",
    {
      p_finding_id: input.findingId,
      p_outcome: toJsonObject(input.outcome),
    },
  );

  if (error) {
    throw new Error(error.message);
  }
}

const runSummaryRowSchema = z.object({
  status: z.enum(EVE_ENGINEERING_MONITOR_RUN_STATUSES),
  finding_count: z.number().int().nonnegative(),
});

const adminConfigRowSchema = configRowSchema.extend({
  last_run: z.array(runSummaryRowSchema).max(1),
});

export async function loadEveEngineeringMonitorAdminView(input: {
  findingsOffset?: number;
  supabaseAdmin?: AdminSupabaseClient;
  sessionClient?: RequestSessionClient;
  tenantId: string;
}): Promise<EveEngineeringMonitorAdminView> {
  const client = input.sessionClient ?? input.supabaseAdmin;

  if (!client) {
    throw new Error("Eve engineering monitor store client is unavailable.");
  }

  const findingsOffset = input.findingsOffset ?? 0;

  const findingsQuery = client
    .from("eve_engineering_findings")
    .select("*", { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .order("last_observed_at", { ascending: false })
    .order("id", { ascending: false })
    .range(
      findingsOffset,
      findingsOffset + EVE_ENGINEERING_FINDINGS_VIEW_LIMIT - 1,
    );

  const [configs, findingsPage, runs] = await Promise.all([
    client
      .from("eve_engineering_monitor_configs")
      .select("*, last_run:eve_engineering_monitor_runs(status, finding_count)")
      .eq("tenant_id", input.tenantId)
      .eq("last_run.tenant_id", input.tenantId)
      .order("monitor_type")
      .order("started_at", { referencedTable: "last_run", ascending: false })
      .order("id", { referencedTable: "last_run", ascending: false })
      .limit(1, { referencedTable: "last_run" }),
    findingsQuery,
    client
      .from("eve_engineering_monitor_runs")
      .select(
        "id, monitor_id, status, reason, finding_count, started_at, completed_at",
      )
      .eq("tenant_id", input.tenantId)
      .order("started_at", { ascending: false })
      .limit(50),
  ]);

  const pastEnd = findingsOffset > 0 && findingsPage.error?.code === "PGRST103";

  const findings = pastEnd
    ? await findingsQuery.range(0, 0).limit(0)
    : findingsPage;

  const error = configs.error ?? findings.error ?? runs.error;

  if (error) {
    throw new Error(error.message);
  }

  return {
    configs: (configs.data ?? []).map((row) => {
      const config = adminConfigRowSchema.parse(row);
      const latest = config.last_run[0];

      return {
        ...toConfig(config),
        lastRun: latest
          ? { status: latest.status, findingCount: latest.finding_count }
          : null,
      };
    }),
    findings: (findings.data ?? []).map((row) =>
      toFinding(findingRowSchema.parse(row)),
    ),
    findingsOffset,
    findingsTotal: z.number().int().nonnegative().parse(findings.count),
    recentRuns: z
      .array(
        runSummaryRowSchema.extend({
          id: z.uuid(),
          monitor_id: z.string(),
          reason: z.string().nullable(),
          started_at: z.string(),
          completed_at: z.string().nullable(),
        }),
      )
      .parse(runs.data ?? [])
      .map((run) => ({
        id: run.id,
        monitorId: run.monitor_id,
        status: run.status,
        reason: run.reason ?? undefined,
        findingCount: run.finding_count,
        startedAt: run.started_at,
        completedAt: run.completed_at ?? undefined,
      })),
  };
}
