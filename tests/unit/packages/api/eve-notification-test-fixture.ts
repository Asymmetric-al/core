import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";

import type { EveEngineeringFinding } from "@asym/api/eve/engineering-monitors";
import type { EveGovernanceSnapshot } from "@asym/api/eve/governance";

export const TENANT_ID = "11111111-1111-4111-8111-111111111111";
export const NOW = "2026-07-18T09:30:00.000Z";

export const finding: EveEngineeringFinding = {
  id: "22222222-2222-4222-8222-222222222222",
  tenantId: TENANT_ID,
  monitorId: "monitor:ci_failure",
  runId: "33333333-3333-4333-8333-333333333333",
  signalType: "ci_failure",
  targetId: "workflow:42",
  targetRevision: "abc123",
  firstObservedAt: NOW,
  lastObservedAt: NOW,
  severity: "high",
  status: "open",
  dedupeKey: "a".repeat(64),
  policyVersion: 7,
  safeEvidence: {
    checkId: "42",
    workflowName: "CI @core",
    safeUrl: "https://github.com/Asymmetric-al/core/actions/runs/42?token=nope",
    repository: "Asymmetric-al/core",
    ignoredRawLog: "never include this",
  },
  decisionSummary: "The current CI revision failed deterministic checks.",
  observationCount: 1,
};

export const governance: EveGovernanceSnapshot = {
  source: "persisted",
  releaseEnabled: true,
  emergencyOff: false,
  killSwitchState: {
    all_automation: false,
    active_runs: false,
    github_actions: false,
    production_writes: false,
    sandbox_networking: false,
    dynamic_workflows: false,
    model_policy_changes: false,
    force_approval: false,
  },
  policyStatus: "ready",
  stateVersion: 7,
  updatedAt: NOW,
};

export function storedRecord(id: string, tenantId: string) {
  return strictTableClient({
    eve_notification_records: [
      { id, tenant_id: tenantId },
      {
        id: "99999999-9999-4999-8999-999999999990",
        tenant_id: "99999999-9999-4999-8999-999999999999",
      },
    ],
  }).from("eve_notification_records");
}
