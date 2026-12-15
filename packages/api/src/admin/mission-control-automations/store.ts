import { resolveMissionControlAutomationLifecycle } from "@asym/database/mission-control-automations";
import { rpcArgs } from "@asym/database/types";
import type { Database, Json } from "@asym/database/types";
import { z } from "zod";

import { getActivationReadinessFailure } from "./preview";
import type { AutomationActivationReadiness } from "./preview";
import { automationRuleSchema } from "./schemas";
import { commandHttpError } from "../../shared/command-rpc";
import { ApiHttpError } from "../../shared/http-errors";

import type {
  AutomationActivationStatus,
  AutomationRule,
  AutomationRuleRecentActivity,
  MissionControlAutomationDashboard,
  MissionControlAutomationSummary,
} from "./types";
import type { RequestSessionClient } from "../../shared/request-session-client";

type AutomationClient = RequestSessionClient;

type ActivityLogSummaryRow = Pick<
  Database["public"]["Tables"]["mission_control_automation_activity_logs"]["Row"],
  "rule_id" | "failures" | "created_at"
>;

interface PersistedAutomationRuleInput {
  id?: string | null;
  name?: string | null;
  mode?: string | null;
  trigger?: Json;
  conditions?: Json;
  actions?: Json;
  run_mode?: string | null;
  enabled?: boolean | null;
  activation_status?: string | null;
}

const persistedAutomationRuleRowSchema = z.object({
  id: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  mode: z.string().nullable().optional(),
  trigger: z.json().optional(),
  conditions: z.json().optional(),
  actions: z.json().optional(),
  run_mode: z.string().nullable().optional(),
  enabled: z.boolean().nullable().optional(),
  activation_status: z.string().nullable().optional(),
});

const ACTIVITY_LOG_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** PostgREST max_rows (supabase/config.toml): the activity read pages. */
const ACTIVITY_LOG_PAGE_SIZE = 1000;

const activationStatusSchema = z.enum([
  "draft",
  "ready",
  "active",
  "paused",
  "disabled",
]);

function toActivationStatus(
  value: string | null | undefined,
): AutomationActivationStatus {
  const parsed = activationStatusSchema.safeParse(value);

  return parsed.success ? parsed.data : "draft";
}

const RETIRED_AUTOMATION_ACTION_TASKS = new Map<string, string>([
  ["crm_repost", "crm_post_failed"],
  ["stripe_replay", "provider_failed"],
]);

const retiredContributionActionSchema = z.object({
  kind: z.literal("contribution_action"),
  actionType: z.string(),
});

function retiredAutomationActionTask(action: Json): string | null {
  const parsed = retiredContributionActionSchema.safeParse(action);

  if (!parsed.success) {
    return null;
  }

  return RETIRED_AUTOMATION_ACTION_TASKS.get(parsed.data.actionType) ?? null;
}

interface NormalizedPersistedAutomationActions {
  actions: Json[];
  retiredActionRemoved: boolean;
}

function normalizePersistedAutomationActions(
  value: Json | undefined,
): NormalizedPersistedAutomationActions {
  const rawActions = Array.isArray(value) ? value : [];
  const retiredTasks: string[] = [];
  const actions: Json[] = [];

  for (const action of rawActions) {
    const retiredTask = retiredAutomationActionTask(action);

    if (retiredTask === null) {
      actions.push(action);
    } else {
      retiredTasks.push(retiredTask);
    }
  }

  const [firstRetiredTask] = retiredTasks;

  if (firstRetiredTask && actions.length === 0) {
    actions.push({ kind: "create_task", issueType: firstRetiredTask });
  }

  return { actions, retiredActionRemoved: retiredTasks.length > 0 };
}

function toAutomationRule(row: PersistedAutomationRuleInput): AutomationRule {
  const normalizedActions = normalizePersistedAutomationActions(row.actions);

  return automationRuleSchema.parse({
    id: row.id ?? undefined,
    name: row.name ?? "Untitled automation",
    mode: row.mode ?? "advanced",
    trigger: row.trigger,
    conditions: Array.isArray(row.conditions) ? row.conditions : [],
    actions: normalizedActions.actions,
    runMode: row.run_mode ?? "automatic",
    enabled: normalizedActions.retiredActionRemoved
      ? false
      : row.enabled === true,
    activationStatus: normalizedActions.retiredActionRemoved
      ? "disabled"
      : toActivationStatus(row.activation_status),
  });
}

function countRuleSummary(
  automationRules: AutomationRule[],
): Pick<
  MissionControlAutomationSummary,
  | "activeRules"
  | "draftRules"
  | "invalidRules"
  | "pausedRules"
  | "readyRules"
  | "totalRules"
> {
  let activeRules = 0;
  let draftRules = 0;
  let invalidRules = 0;
  let pausedRules = 0;
  let readyRules = 0;

  for (const rule of automationRules) {
    const lifecycle = resolveMissionControlAutomationLifecycle(rule);

    if (lifecycle.summaryBucket === "activeRules") {
      activeRules += 1;
      continue;
    }

    if (lifecycle.summaryBucket === "invalidRules") {
      invalidRules += 1;
      continue;
    }

    if (lifecycle.summaryBucket === "pausedRules") {
      pausedRules += 1;
      continue;
    }

    if (lifecycle.summaryBucket === "readyRules") {
      readyRules += 1;
      continue;
    }

    draftRules += 1;
  }

  return {
    totalRules: automationRules.length,
    activeRules,
    pausedRules,
    readyRules,
    draftRules,
    invalidRules,
  };
}

function activityLogHasFailures(row: ActivityLogSummaryRow): boolean {
  return Array.isArray(row.failures) && row.failures.length > 0;
}

function resolveActivationStatusForSave(
  rule: AutomationRule,
): AutomationActivationStatus | undefined {
  if (rule.enabled) {
    return "active";
  }

  if (rule.activationStatus) {
    return rule.activationStatus;
  }

  return rule.id ? undefined : "draft";
}

function assertActiveStatusReady(input: {
  rule: AutomationRule;
  activationStatus: AutomationActivationStatus | undefined;
  activationReady: AutomationActivationReadiness | undefined;
}) {
  if (input.activationStatus !== "active") {
    return;
  }

  if (!input.rule.enabled) {
    throw new ApiHttpError(
      400,
      "Active automation status requires the rule to be enabled.",
    );
  }

  const readinessFailure = getActivationReadinessFailure(input.activationReady);

  if (readinessFailure) {
    throw new ApiHttpError(400, readinessFailure);
  }
}

const AUTOMATION_RULE_COLUMNS =
  "id, name, mode, trigger, conditions, actions, run_mode, enabled, activation_status, updated_at";

const AUTOMATION_RULE_PAGE_LIMIT = 100;

export async function listMissionControlAutomationRules(input: {
  client: AutomationClient;
  tenantId: string;
}) {
  const { data, error } = await input.client
    .from("mission_control_automation_rules")
    .select(AUTOMATION_RULE_COLUMNS)
    .eq("tenant_id", input.tenantId)
    .order("updated_at", { ascending: false })
    .limit(AUTOMATION_RULE_PAGE_LIMIT);

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []).map(toAutomationRule);
}

/**
 * The tenant's rules with these ids. The dashboard reads rules that ran in
 * the window but fell outside the newest page, so their runs land on a
 * listed rule instead of reading as a deleted rule's.
 */
async function listMissionControlAutomationRulesById(input: {
  client: AutomationClient;
  tenantId: string;
  ruleIds: string[];
}): Promise<AutomationRule[]> {
  if (input.ruleIds.length === 0) {
    return [];
  }

  const { data, error } = await input.client
    .from("mission_control_automation_rules")
    .select(AUTOMATION_RULE_COLUMNS)
    .eq("tenant_id", input.tenantId)
    .in("id", input.ruleIds)
    .order("updated_at", { ascending: false })
    .limit(input.ruleIds.length);

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []).map(toAutomationRule);
}

const NO_RECENT_ACTIVITY: AutomationRuleRecentActivity = {
  runs24h: 0,
  failedRuns24h: 0,
  lastFailureAt: null,
};

/**
 * Per-rule runs and failures from the same activity rows the summary
 * counts. Rows with no rule (the foreign key clears it when a rule is
 * deleted) count only in the summary.
 */
function summarizeActivityByRule(
  rows: ActivityLogSummaryRow[],
): Map<string, AutomationRuleRecentActivity> {
  const byRule = new Map<string, AutomationRuleRecentActivity>();

  for (const row of rows) {
    const ruleId = row.rule_id;

    if (!ruleId) {
      continue;
    }

    const current = byRule.get(ruleId) ?? { ...NO_RECENT_ACTIVITY };
    current.runs24h += 1;

    if (activityLogHasFailures(row)) {
      current.failedRuns24h += 1;
      const createdAt = row.created_at;

      if (
        createdAt &&
        (current.lastFailureAt === null ||
          Date.parse(createdAt) > Date.parse(current.lastFailureAt))
      ) {
        current.lastFailureAt = createdAt;
      }
    }

    byRule.set(ruleId, current);
  }

  return byRule;
}

async function loadMissionControlAutomationActivitySummary(input: {
  client: AutomationClient;
  tenantId: string;
}): Promise<{
  summary: Pick<
    MissionControlAutomationSummary,
    "activityLogBacked" | "executions24h" | "failedRuns24h"
  >;
  byRule: Map<string, AutomationRuleRecentActivity>;
  /** Failed runs whose log row names no rule (its rule was deleted). */
  failedRunsWithoutRule: number;
}> {
  const cutoff = new Date(Date.now() - ACTIVITY_LOG_LOOKBACK_MS).toISOString();
  // Every run in the window, page by page: a rule past one page must not
  // read as "No runs", and the totals must count every run.
  const rows: ActivityLogSummaryRow[] = [];

  for (let from = 0; ;) {
    const { data, error } = await input.client
      .from("mission_control_automation_activity_logs")
      .select("rule_id, failures, created_at")
      .eq("tenant_id", input.tenantId)
      .gte("created_at", cutoff)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + ACTIVITY_LOG_PAGE_SIZE - 1);

    if (error) {
      throw new Error(error.message);
    }

    const page = data ?? [];

    if (page.length === 0) {
      break;
    }

    rows.push(...page);
    from += page.length;
  }

  return {
    summary: {
      executions24h: rows.length,
      failedRuns24h: rows.filter(activityLogHasFailures).length,
      activityLogBacked: true,
    },
    byRule: summarizeActivityByRule(rows),
    failedRunsWithoutRule: rows.filter(
      (row) => !row.rule_id && activityLogHasFailures(row),
    ).length,
  };
}

export async function loadMissionControlAutomationDashboard(input: {
  client: AutomationClient;
  tenantId: string;
}): Promise<MissionControlAutomationDashboard> {
  const pageRules = await listMissionControlAutomationRules(input);
  const activity = await loadMissionControlAutomationActivitySummary(input);

  // The page holds the newest rules only. A rule that ran in the window but
  // sits past it is read by id, so its runs and failures stay on a rule.
  const listedIds = new Set(
    pageRules.flatMap((rule) => (rule.id ? [rule.id] : [])),
  );

  const ranOutsidePage = [...activity.byRule.keys()].filter(
    (ruleId) => !listedIds.has(ruleId),
  );

  const extraRules = await listMissionControlAutomationRulesById({
    ...input,
    ruleIds: ranOutsidePage,
  });

  const automationRules = [...pageRules, ...extraRules];
  const ruleSummary = countRuleSummary(automationRules);

  // A rule id that could not be read back has no rule to show, so its
  // failures count with the runs that name no rule.
  const readIds = new Set(
    extraRules.flatMap((rule) => (rule.id ? [rule.id] : [])),
  );

  const failedRunsOfUnreadRules = ranOutsidePage
    .filter((ruleId) => !readIds.has(ruleId))
    .reduce(
      (total, ruleId) =>
        total + (activity.byRule.get(ruleId)?.failedRuns24h ?? 0),
      0,
    );

  return {
    automationRules: automationRules.map((rule) => ({
      ...rule,
      ...((rule.id ? activity.byRule.get(rule.id) : undefined) ??
        NO_RECENT_ACTIVITY),
    })),
    summary: {
      ...ruleSummary,
      ...activity.summary,
      failedRunsWithoutRule24h:
        activity.failedRunsWithoutRule + failedRunsOfUnreadRules,
      integrationHealthBacked: false,
    },
  };
}

export async function saveMissionControlAutomationRule(input: {
  client: AutomationClient;
  tenantId: string;
  rule: AutomationRule;
  activationReady?: AutomationActivationReadiness;
}) {
  const rule = automationRuleSchema.parse(input.rule);
  const activationStatus = resolveActivationStatusForSave(rule);
  assertActiveStatusReady({
    rule,
    activationStatus,
    activationReady: input.activationReady,
  });

  const { data, error } = await input.client.rpc(
    "save_mission_control_automation_rule",
    rpcArgs("save_mission_control_automation_rule", {
      p_tenant_id: input.tenantId,
      p_rule_id: rule.id ?? null,
      p_name: rule.name,
      p_mode: rule.mode,
      p_trigger: rule.trigger,
      p_conditions: rule.conditions,
      p_actions: rule.actions,
      p_run_mode: rule.runMode,
      p_enabled: rule.enabled,
      p_activation_status: activationStatus ?? null,
    }),
  );

  if (error) {
    throw commandHttpError(error, {
      fallback: "Failed to save automation rule.",
    });
  }

  const savedRow = persistedAutomationRuleRowSchema.safeParse(data);

  if (!savedRow.success) {
    throw new Error("Failed to save automation rule.");
  }

  return toAutomationRule(savedRow.data);
}
