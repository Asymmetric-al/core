import type { EveGovernanceSnapshot } from "@asym/api/eve/governance/types";

export function clearedGovernance(
  overrides: Partial<EveGovernanceSnapshot> = {},
  switches: Partial<EveGovernanceSnapshot["killSwitchState"]> = {},
): EveGovernanceSnapshot {
  return {
    source: "persisted",
    releaseEnabled: true,
    emergencyOff: false,
    policyStatus: "ready",
    stateVersion: 12,
    updatedAt: "2026-07-17T00:00:00.000Z",
    ...overrides,
    killSwitchState: {
      all_automation: false,
      active_runs: false,
      github_actions: false,
      production_writes: false,
      sandbox_networking: false,
      dynamic_workflows: false,
      model_policy_changes: false,
      force_approval: false,
      ...switches,
    },
  };
}

export const STOPS_DURING_RUN = [
  {
    stop: "the emergency stop",
    reason: "emergency_off",
    loadStopped: async () => clearedGovernance({ emergencyOff: true }),
  },
  {
    stop: "a closed release gate",
    reason: "release_disabled",
    loadStopped: async () => clearedGovernance({ releaseEnabled: false }),
  },
  {
    stop: "the all_automation switch",
    reason: "kill_switch_active",
    loadStopped: async () => clearedGovernance({}, { all_automation: true }),
  },
  {
    stop: "the github_actions switch",
    reason: "kill_switch_active",
    loadStopped: async () => clearedGovernance({}, { github_actions: true }),
  },
  {
    stop: "the active_runs switch",
    reason: "kill_switch_active",
    loadStopped: async () => clearedGovernance({}, { active_runs: true }),
  },
  {
    stop: "the production_writes switch",
    reason: "kill_switch_active",
    loadStopped: async () => clearedGovernance({}, { production_writes: true }),
  },
  {
    stop: "a policy that is no longer ready",
    reason: "policy_not_ready",
    loadStopped: async () => clearedGovernance({ policyStatus: "blocked" }),
  },
  {
    stop: "a missing governance state",
    reason: "governance_unavailable",
    loadStopped: async () => null,
  },
  {
    stop: "an unreadable governance state",
    reason: "governance_unavailable",
    loadStopped: async () => {
      throw new Error("database unavailable");
    },
  },
];
