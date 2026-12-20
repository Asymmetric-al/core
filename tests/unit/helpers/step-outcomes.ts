import type { EvalContext, ExprValue } from "./github-expression";
import { isObject, isString } from "./workflow-values";
import {
  EVENT_SCENARIOS,
  evaluateFlag,
  evaluateIfCondition,
} from "./workflow-yaml";
import type { WorkflowStep } from "./workflow-yaml";

export type StepOutcome = "success" | "failure" | "skipped";

export type JobRun = {
  outcomes: Map<WorkflowStep, StepOutcome>;
  conclusions: Map<WorkflowStep, StepOutcome>;
  result: "success" | "failure" | "cancelled";
};

const sameRepositoryPullRequest = EVENT_SCENARIOS.find((scenario) => {
  const { github } = scenario;

  return (
    !scenario.fork &&
    isObject(github) &&
    !Array.isArray(github) &&
    github.event_name === "pull_request" &&
    github.base_ref === "develop"
  );
});

export function runJobSteps(
  steps: readonly WorkflowStep[],
  {
    failing = [],
    cancelled = false,
  }: { failing?: readonly WorkflowStep[]; cancelled?: boolean } = {},
): JobRun {
  const outcomes = new Map<WorkflowStep, StepOutcome>();
  const conclusions = new Map<WorkflowStep, StepOutcome>();
  const byId: Record<string, ExprValue> = {};
  let failed = false;

  for (const step of steps) {
    if (!sameRepositoryPullRequest) {
      throw new Error("Missing same-repository develop pull request scenario");
    }

    const context: EvalContext = {
      contexts: { github: sameRepositoryPullRequest.github, steps: byId },
      status: {
        success: !failed && !cancelled,
        failure: failed && !cancelled,
        cancelled,
      },
    };

    let outcome: StepOutcome = "skipped";
    let conclusion: StepOutcome = "skipped";

    if (evaluateIfCondition(step.if, context)) {
      outcome = failing.includes(step) ? "failure" : "success";
      conclusion =
        outcome === "failure" &&
        evaluateFlag(step["continue-on-error"], context)
          ? "success"
          : outcome;

      if (conclusion === "failure") {
        failed = true;
      }
    }

    outcomes.set(step, outcome);
    conclusions.set(step, conclusion);

    if (isString(step.id)) {
      byId[step.id] = { outcome, conclusion };
    }
  }

  const result = failed ? "failure" : "success";

  return {
    outcomes,
    conclusions,
    result: cancelled ? "cancelled" : result,
  };
}

export function stepsWithOutcome(
  run: JobRun,
  outcome: StepOutcome,
): WorkflowStep[] {
  return [...run.outcomes].flatMap(([step, value]) =>
    value === outcome ? [step] : [],
  );
}
