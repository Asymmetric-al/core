import { evaluateAutomationRule } from "./evaluator";

import type {
  AutomationRecord,
  AutomationRule,
  PlannedAutomationAction,
} from "./types";

export interface AutomationActivationReadiness {
  hasFreshPreview: boolean;
  hasSuccessfulTestRun: boolean;
  activityLogConfigured: boolean;
}

export async function createAutomationPreview(input: {
  rule: AutomationRule;
  fetchCandidates: () => Promise<AutomationRecord[]>;
}) {
  const candidates = await input.fetchCandidates();
  const matchedRecords: { id: string }[] = [];

  const proposedChanges: {
    recordId: string;
    action: string;
    details: PlannedAutomationAction;
  }[] = [];

  const skippedRecords: { id: string; reason: string }[] = [];

  for (const record of candidates) {
    const evaluation = evaluateAutomationRule({
      rule: { ...input.rule, enabled: true },
      record,
    });

    if (!evaluation.matches) {
      skippedRecords.push({ id: record.id, reason: "conditions_not_met" });
      continue;
    }

    matchedRecords.push({ id: record.id });

    for (const action of evaluation.plannedActions) {
      proposedChanges.push({
        recordId: record.id,
        action: action.kind,
        details: action,
      });
    }
  }

  return {
    matchedRecords,
    proposedChanges,
    skippedRecords,
    totalCandidates: candidates.length,
  };
}

export function getActivationReadinessFailure(
  input: AutomationActivationReadiness | undefined,
): string | null {
  if (!input?.hasFreshPreview) {
    return "Automation activation requires a fresh preview.";
  }

  if (!input.hasSuccessfulTestRun) {
    return "Automation activation requires a successful test run.";
  }

  if (!input.activityLogConfigured) {
    return "Automation activation requires activity log setup.";
  }

  return null;
}

export function ensureActivationReady(input: AutomationActivationReadiness) {
  const failure = getActivationReadinessFailure(input);

  if (failure) {
    throw new Error(failure);
  }
}
