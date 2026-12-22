import { assert, describe, expect, it } from "vitest";

import {
  deferTestsToQueue,
  validateCiGate,
} from "../../../scripts/verify/ci-build-policy.mjs";
import {
  EVENT_SCENARIOS,
  TEST_SCENARIOS,
  buildNeedResultsForGateJob,
  evaluateIfCondition,
  executeGateJob,
  ifExpression,
  leavesTestsToQueue,
  loadWorkflowJobs,
  needsList,
  scenarioContext,
} from "../helpers/workflow-yaml";
import type { EventScenario, WorkflowJob } from "../helpers/workflow-yaml";

const CI = ".github/workflows/ci.yml";

const LONG_TESTS = {
  [CI]: ["test-unit", "acceptance-tests"],
  ".github/workflows/ci-integration.yml": [
    "migrate",
    "migrate-release",
    "migrate-program-1",
    "migrate-program-2",
    "migrate-program-3",
    "smoke",
    "test-e2e-smoke",
    "test-e2e",
    "e2e-smoke-gate",
    "integration-gate",
  ],
  ".github/workflows/api-contract.yml": ["api-contract"],
  ".github/workflows/local-supabase.yml": [
    "local-supabase",
    "local-supabase-auth-mail-a",
    "local-supabase-auth-mail-b",
  ],
};

const FAST_CHECKS = [
  "compilation-plan",
  "format",
  "integrity",
  "lint",
  "typecheck",
  "build",
  "ci-gate",
];

const NOT_IN_QUEUE = new Set(["test-e2e"]);

const longTests = Object.entries(LONG_TESTS).flatMap(([file, ids]) => {
  const jobs = loadWorkflowJobs(file);

  return ids.map((id) => {
    const job = jobs[id];
    assert(job, `${file} has no job ${id}`);

    return [id, job] as const;
  });
});

function runs(job: WorkflowJob, scenario: EventScenario, result = "success") {
  const needs = Object.fromEntries(
    needsList(job).map((id) => [
      id,
      { result, outputs: { requested: "true" } },
    ]),
  );

  return evaluateIfCondition(
    ifExpression(job) || undefined,
    scenarioContext(scenario, needs),
  );
}

const sameRepository = EVENT_SCENARIOS.filter((scenario) => !scenario.fork);
const deferred = EVENT_SCENARIOS.filter(leavesTestsToQueue);

describe("each change runs the long tests once, in the merge queue (AL-3450)", () => {
  it("leaves the tests to the queue only for same-repository pull requests into develop", () => {
    expect(deferred.map((scenario) => scenario.label)).toEqual([
      "pull_request same-repo -> develop",
      "pull_request same-repo -> develop [values B]",
    ]);
  });

  it.each(longTests)("%s is skipped on those pull requests", (_id, job) => {
    for (const scenario of deferred) {
      expect(runs(job, scenario, "skipped"), scenario.label).toBe(false);
    }
  });

  it.each(longTests)(
    "%s runs on every other same-repository event",
    (id, job) => {
      for (const scenario of sameRepository) {
        if (leavesTestsToQueue(scenario)) {
          continue;
        }

        const queued = scenario.label.startsWith("merge_group");

        expect(runs(job, scenario), scenario.label).toBe(
          !(queued && NOT_IN_QUEUE.has(id)),
        );
      }
    },
  );

  it.each(FAST_CHECKS)("%s still runs on every same-repository event", (id) => {
    const job = loadWorkflowJobs(CI)[id];
    assert(job, `${CI} has no job ${id}`);

    for (const scenario of sameRepository) {
      expect(runs(job, scenario), scenario.label).toBe(true);
    }
  });
});

describe("ci-gate accepts skipped tests only when the queue will run them", () => {
  const gate = loadWorkflowJobs(CI)["ci-gate"];
  assert(gate);

  const run = (scenario: EventScenario, overrides: Record<string, string>) =>
    executeGateJob(
      gate,
      {
        results: buildNeedResultsForGateJob(gate, overrides),
        outputs: { "compilation-plan": { requested: "true" } },
      },
      scenario,
    );

  const skipped = { "test-unit": "skipped", "acceptance-tests": "skipped" };

  it("passes a same-repository develop pull request whose fast checks passed", () => {
    for (const scenario of deferred) {
      const execution = run(scenario, skipped);
      expect([execution.jobRan, execution.status]).toEqual([true, 0]);
    }
  });

  it("fails skipped tests on every other event, the merge queue included", () => {
    for (const scenario of TEST_SCENARIOS) {
      expect(run(scenario, skipped).status, scenario.label).not.toBe(0);
    }
  });

  it.each(["format", "integrity", "lint", "typecheck", "build"])(
    "fails that pull request when %s did not succeed",
    (id) => {
      for (const scenario of deferred) {
        for (const result of ["failure", "cancelled", "skipped"]) {
          expect(run(scenario, { ...skipped, [id]: result }).status).not.toBe(
            0,
          );
        }
      }
    },
  );

  it("fails when only one of the two was skipped, or one failed", () => {
    const passed = {
      plan: "success",
      format: "success",
      integrity: "success",
      lint: "success",
      typecheck: "success",
      build: "success",
    };

    for (const [unit, acceptance] of [
      ["skipped", "success"],
      ["success", "skipped"],
      ["skipped", "failure"],
      ["failure", "skipped"],
      ["cancelled", "cancelled"],
    ]) {
      expect(
        validateCiGate({
          results: { ...passed, unit, acceptance },
          buildRequested: true,
          testsDeferred: true,
        }),
        `${unit} ${acceptance}`,
      ).toBe(false);
    }
  });
});

describe("the plan and the job conditions agree on which events defer", () => {
  const repository = "Asymmetric-al/core";

  it.each([
    ["pull_request", "develop", repository, true],
    ["pull_request", "feature/base", repository, true],
    ["pull_request", "production", repository, false],
    ["pull_request", "develop", "outside-contributor/core", false],
    ["pull_request", "develop", undefined, false],
    ["pull_request", undefined, repository, false],
    ["merge_group", "develop", repository, false],
    ["push", undefined, undefined, false],
    ["workflow_dispatch", undefined, undefined, false],
  ])(
    "%s into %s from %s: %s",
    (event, baseBranch, headRepository, expected) => {
      expect(
        deferTestsToQueue({ event, baseBranch, headRepository, repository }),
      ).toBe(expected);
    },
  );
});
