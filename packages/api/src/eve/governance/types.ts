import { z } from "zod";

import type { JsonObject } from "@asym/database/types";

export const EVE_POLICY_STATUSES = [
  "not_configured",
  "ready",
  "blocked",
  "degraded",
] as const;

export type EvePolicyStatus = (typeof EVE_POLICY_STATUSES)[number];

export const EVE_KILL_SWITCH_KEYS = [
  "all_automation",
  "active_runs",
  "github_actions",
  "production_writes",
  "sandbox_networking",
  "dynamic_workflows",
  "model_policy_changes",
  "force_approval",
] as const;

export type EveKillSwitchKey = (typeof EVE_KILL_SWITCH_KEYS)[number];

export const EVE_AUTONOMOUS_DOMAINS = [
  "active_runs",
  "github_actions",
  "production_writes",
  "sandbox_networking",
  "dynamic_workflows",
  "model_policy_changes",
] as const;

export type EveAutonomousDomain = (typeof EVE_AUTONOMOUS_DOMAINS)[number];

export type EveKillSwitchState = Record<EveKillSwitchKey, boolean>;

export const eveKillSwitchStateSchema = z.object({
  all_automation: z.boolean(),
  active_runs: z.boolean(),
  github_actions: z.boolean(),
  production_writes: z.boolean(),
  sandbox_networking: z.boolean(),
  dynamic_workflows: z.boolean(),
  model_policy_changes: z.boolean(),
  force_approval: z.boolean(),
});

function createEveKillSwitchStateWithAll(value: boolean): EveKillSwitchState {
  return {
    all_automation: value,
    active_runs: value,
    github_actions: value,
    production_writes: value,
    sandbox_networking: value,
    dynamic_workflows: value,
    model_policy_changes: value,
    force_approval: value,
  };
}

export function createClearedEveKillSwitchState(): EveKillSwitchState {
  return createEveKillSwitchStateWithAll(false);
}

export function createEngagedEveKillSwitchState(): EveKillSwitchState {
  return createEveKillSwitchStateWithAll(true);
}

export type EveGovernanceBlockReason =
  | "decision_record_failed"
  | "approval_required"
  | "emergency_off"
  | "governance_unavailable"
  | "kill_switch_active"
  | "policy_not_ready"
  | "release_disabled";

export interface EveGovernanceSnapshot {
  source: "missing" | "persisted";
  releaseEnabled: boolean;
  emergencyOff: boolean;
  killSwitchState: EveKillSwitchState;
  policyStatus: EvePolicyStatus;
  policySummary?: string;
  stateVersion: number;
  updatedAt: string;
}

export interface EveGovernanceDecisionRecord {
  id: string;
  action: string;
  target?: string;
  decision: "allowed" | "blocked";
  reason: EveGovernanceBlockReason | "governance_allowed";
  status: "completed" | "failed" | "skipped" | "started" | "stopped";
  stateVersion?: number;
  initiatedByProfileId?: string;
  accountableTrigger?: string;
  summary?: JsonObject;
}

export interface EveGovernanceStore {
  loadSnapshot: () => Promise<EveGovernanceSnapshot | null>;
  recordDecision: (record: EveGovernanceDecisionRecord) => Promise<void>;
}

export interface EveRunSummary {
  id: string;
  action: string;
  target?: string;
  decision: "allowed" | "blocked";
  reason: string;
  status: "completed" | "failed" | "skipped" | "started" | "stopped";
  updatedAt: string;
}

export interface EveGovernanceAdminView {
  system: EveGovernanceSnapshot;
  recentRuns: EveRunSummary[];
}

export interface EveKillSwitchMutationResult {
  auditId: string;
  changed: boolean;
  enabled: boolean;
  killSwitchState: EveKillSwitchState;
  stateVersion: number;
  switchKey: EveKillSwitchKey;
  updatedAt: string;
}
