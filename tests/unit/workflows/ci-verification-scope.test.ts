/**
 * Workflow structure for openspec/changes/rebalance-ci-test-scope: the
 * sharded unit-test job, the design-system verifier in lint, the
 * failure-only debug-prerender rebuild, the parallel browser smoke and the
 * instant-nav trigger. It reads parsed workflow structure, never bytes.
 * tests/unit/scripts/unit-test-shards.test.ts checks which files the shards
 * run.
 */
import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import { SMOKE_GATE_NEEDS } from "../helpers/migrate-jobs";
import {
  EVENT_SCENARIOS,
  evaluateFlag,
  evaluateIfCondition,
  ifExpression,
  loadWorkflowJobs,
  needsList,
  scenarioContext,
} from "../helpers/workflow-yaml";
import type {
  WorkflowJob,
  WorkflowJobs,
  WorkflowStep,
} from "../helpers/workflow-yaml";

const strategySchema = z.object({
  "fail-fast": z.union([z.boolean(), z.string()]).optional(),
  "max-parallel": z.number().optional(),
});

const githubScenarioSchema = z.object({
  event_name: z.string(),
  base_ref: z.string(),
  ref: z.string(),
});

const CI = loadWorkflowJobs(".github/workflows/ci.yml");
const CII = loadWorkflowJobs(".github/workflows/ci-integration.yml");

function requireJob(jobs: WorkflowJobs, id: string): WorkflowJob {
  const found = jobs[id];

  if (!found) {
    throw new Error(`Missing job "${id}"`);
  }

  return found;
}

const stepsOf = (job: WorkflowJob | undefined): WorkflowStep[] =>
  (job?.steps ?? []).filter(Boolean);

const checkoutOf = (job: WorkflowJob | undefined) =>
  stepsOf(job).find((step) => step.uses?.startsWith("actions/checkout@"));

const PR_SHAS = {
  CI_BASE_SHA: `\${{ github.event.pull_request.base.sha }}`,
  CI_HEAD_SHA: `\${{ github.event.pull_request.head.sha }}`,
};

describe("test-unit runs every unit test as shards", () => {
  const job = requireJob(CI, "test-unit");
  const strategy = strategySchema.parse(job.strategy ?? {});
  const steps = stepsOf(job);
  const tests = steps.find((s) => s.name === "Run unit tests");

  it("stops the other shards at the first failure in the merge queue, and nowhere else (AL-3450)", () => {
    for (const scenario of EVENT_SCENARIOS) {
      expect(
        evaluateFlag(strategy["fail-fast"], scenarioContext(scenario, {})),
        scenario.label,
      ).toBe(scenario.label.startsWith("merge_group"));
    }

    expect(strategy["max-parallel"]).toBeUndefined();
  });

  it("starts after lint and typecheck, so the gate reports their errors without waiting for the shards (AL-3450)", () => {
    expect(needsList(job)).toEqual(["lint", "typecheck"]);

    for (const failed of ["lint", "typecheck"]) {
      for (const scenario of EVENT_SCENARIOS) {
        expect(
          evaluateIfCondition(
            ifExpression(job),
            scenarioContext(scenario, {
              lint: { result: "success", outputs: {} },
              typecheck: { result: "success", outputs: {} },
              [failed]: { result: "failure", outputs: {} },
            }),
          ),
          `${failed} ${scenario.label}`,
        ).toBe(false);
      }
    }
  });

  it("hands each shard its index and the shard count, and collects no coverage (AL-3537)", () => {
    expect(tests?.run).toBe(
      `bun run test:unit --no-coverage --shard=\${{ matrix.shard }}/\${{ strategy.job-total }}`,
    );
    expect(tests?.env).toBeUndefined();
    expect(tests?.if).toBeUndefined();
    expect(tests?.["continue-on-error"]).toBeUndefined();
  });

  it("is still needed and read by ci-gate, which accepts only success", () => {
    const gate = requireJob(CI, "ci-gate");
    expect(needsList(gate)).toContain("test-unit");
    expect(JSON.stringify(gate.steps)).toContain(
      `\\"unit\\":\\"\${{ needs.test-unit.result }}\\"`,
    );
  });
});

describe("lint enforces the design-system configuration", () => {
  it("runs verify:shadcn-config as a blocking step", () => {
    const step = stepsOf(CI.lint).find(
      (s) => s.run === "bun run verify:shadcn-config",
    );

    expect(step).toBeDefined();
    expect(step?.if).toBeUndefined();
    expect(step?.["continue-on-error"]).toBeUndefined();
  });

  it("checks the service-key ceiling against the base right after the comment ratchet (D-18: AL-2671 ruling-pin-tax Q1)", () => {
    const steps = stepsOf(CI.lint);
    const run = "bun run verify:service-role-clients -- --require-base";

    const matching = steps.filter((s) =>
      s.run?.includes("verify:service-role-clients"),
    );

    expect(matching).toHaveLength(1);
    const step = matching[0];
    assert.isDefined(step);
    expect(step.run).toBe(run);
    expect(step.if).toBeUndefined();
    expect(step["continue-on-error"]).toBeUndefined();
    expect(step.env).toEqual({
      SERVICE_ROLE_CEILING_BASE: `\${{ github.event_name == 'pull_request' && format('origin/{0}', github.base_ref) || '' }}`,
      SERVICE_ROLE_CEILING_PUSHED_FROM: `\${{ github.event_name == 'push' && github.event.before || '' }}`,
    });

    const ratchet = steps.findIndex(
      (s) => s.name === "Check the comment ratchet",
    );

    expect(ratchet).toBeGreaterThanOrEqual(0);
    expect(steps.indexOf(step)).toBe(ratchet + 1);
  });
});

describe("a failed build prints prerender diagnostics", () => {
  const steps = stepsOf(CI.build);
  const compile = steps.findIndex((s) => s.name === "Compile requested apps");

  const debug = steps.findIndex((s) =>
    s.run?.includes("scripts/verify/ci-build.mjs --debug-prerender"),
  );

  it("rebuilds failed apps only after a failure, after the compile step", () => {
    expect(debug).toBeGreaterThan(compile);
    expect(compile).toBeGreaterThanOrEqual(0);
    expect(steps[debug]?.if).toBe("failure()");
  });

  it("never adds the flag to the compile step Vercel shares", () => {
    expect(steps[compile]?.run).not.toContain("debug-prerender");
  });

  // Review round 6 (c2.2): without its own limit the rebuild could use up the
  // job's budget, so the job would end cancelled at its limit instead of
  // failed with the compile step's error.
  it("bounds the rebuild by its own timeout, at most half the job's budget", () => {
    const rawStepLimit = steps[debug]?.["timeout-minutes"];
    const jobLimit = CI.build?.["timeout-minutes"];
    expect(Number.isInteger(rawStepLimit)).toBe(true);
    const stepLimit = z.number().parse(rawStepLimit);
    assert.isDefined(jobLimit);
    expect(stepLimit).toBeGreaterThan(0);
    expect(2 * stepLimit).toBeLessThanOrEqual(jobLimit);
  });
});

describe("the required browser smoke starts beside migrate", () => {
  it("test-e2e-smoke waits for no other job", () => {
    expect(needsList(requireJob(CII, "test-e2e-smoke"))).toEqual([]);
  });

  it("Run Playwright smoke suite runs unconditionally and blocks on failure", () => {
    const step = stepsOf(CII["test-e2e-smoke"]).find(
      (candidate) => candidate.name === "Run Playwright smoke suite",
    );

    expect(step?.run).toBe("bun run test:e2e:smoke");
    expect(
      step?.if,
      "Run Playwright smoke suite must have no if condition",
    ).toBeUndefined();
    expect(
      step?.["continue-on-error"],
      "Run Playwright smoke suite must have no continue-on-error",
    ).toBeUndefined();
  });

  it("smoke still waits for migrate and the gate reads all seven dependencies", () => {
    expect(needsList(requireJob(CII, "smoke"))).toEqual(["migrate"]);
    expect(needsList(requireJob(CII, "e2e-smoke-gate"))).toEqual(
      SMOKE_GATE_NEEDS,
    );
  });
});

describe("instant-nav runs on develop pull requests and pushes as a non-required job", () => {
  const job = requireJob(CII, "instant-nav");

  const github = (scenario: (typeof EVENT_SCENARIOS)[number]) =>
    githubScenarioSchema.parse(scenario.github);

  it.each(EVENT_SCENARIOS.map((scenario) => [scenario.label, scenario]))(
    "%s",
    (_label, scenario) => {
      const { event_name, base_ref, ref } = github(scenario);

      const expected =
        !scenario.fork &&
        (event_name === "workflow_dispatch" ||
          (event_name === "pull_request" &&
            (base_ref === "production" || base_ref === "develop")) ||
          (event_name === "push" &&
            (ref === "refs/heads/production" || ref === "refs/heads/develop")));

      const ctx = scenarioContext(scenario, {});
      expect(evaluateIfCondition(job.if, ctx)).toBe(expected);
      expect(evaluateFlag(job["continue-on-error"], ctx)).toBe(false);
    },
  );

  const steps = stepsOf(job);

  const scope = steps.find(
    (s) => s.run === "node scripts/verify/instant-navigation-scope.mjs",
  );

  if (!scope) {
    throw new Error("Missing instant-navigation-scope step");
  }

  const scopeId = z.string().parse(scope.id);

  // Every step after the scope step does the guards' work, except the report
  // upload, which runs always().
  const work = steps
    .slice(steps.indexOf(scope) + 1)
    .filter((step) => step.if !== "always()");

  const GUARD_STEPS = [
    "Build donor with the testing API exposed",
    "Start donor production server",
    "Instant navigation guards",
  ];

  const IDLE_LIMIT_STEP =
    "Staff idle limit on a production build of Mission Control";

  it("decides from the change set before building, with full history", () => {
    expect(scope?.id).toBeTruthy();
    expect(scope?.env).toMatchObject(PR_SHAS);
    expect(checkoutOf(job)?.with?.["fetch-depth"]).toBe(0);
    expect(work.map((step) => step.name)).toEqual(
      expect.arrayContaining([
        "Install Playwright Chromium",
        ...GUARD_STEPS,
        IDLE_LIMIT_STEP,
      ]),
    );
  });

  // GitHub renders a step output that was never written as '' ("If you
  // attempt to dereference a nonexistent property, it will evaluate to an
  // empty string"), so '' models a scope step that wrote nothing.
  const RUNS_JOB = EVENT_SCENARIOS.filter((scenario) =>
    evaluateIfCondition(job.if, scenarioContext(scenario, {})),
  );

  it.each(
    RUNS_JOB.flatMap((scenario) =>
      ["true", "false", ""].flatMap((run) =>
        ["true", "false", ""].map(
          (idle) =>
            [
              scenario.label,
              JSON.stringify(run),
              JSON.stringify(idle),
              scenario,
            ] as const,
        ),
      ),
    ),
  )(
    "%s with run=%s and idle=%s: only a develop pull request the script clears skips the guards, the idle limit spec, or both with their setup",
    (_label, run, idle, scenario) => {
      const { event_name, base_ref } = github(scenario);
      const ctx = scenarioContext(scenario, {});
      ctx.contexts.steps = {
        [scopeId]: {
          outputs: {
            run: z.string().parse(JSON.parse(run)),
            idle: z.string().parse(JSON.parse(idle)),
          },
        },
      };

      const developPullRequest =
        event_name === "pull_request" && base_ref === "develop";

      const guards = !(developPullRequest && run === '"false"');
      const idleLimit = !(developPullRequest && idle === '"false"');

      for (const step of work) {
        let expected = guards || idleLimit;

        if (GUARD_STEPS.includes(step.name ?? "")) {
          expected = guards;
        } else if (step.name === IDLE_LIMIT_STEP) {
          expected = idleLimit;
        }

        expect(evaluateIfCondition(step.if, ctx), step.name).toBe(expected);
      }
    },
  );

  const loadedDevelopPullRequest = RUNS_JOB.find((scenario) => {
    const { event_name, base_ref } = github(scenario);

    return event_name === "pull_request" && base_ref === "develop";
  });

  if (!loadedDevelopPullRequest) {
    throw new Error("Missing develop pull_request scenario");
  }

  const DEVELOP_PULL_REQUEST = loadedDevelopPullRequest;

  it.each(["maybe", "0", "no", "true ", " false", "false\n", "falsey"])(
    "a develop pull request whose scope step wrote %j runs every step",
    (output) => {
      const ctx = scenarioContext(DEVELOP_PULL_REQUEST, {});
      ctx.contexts.steps = {
        [scopeId]: { outputs: { run: output, idle: output } },
      };

      for (const step of work) {
        expect(evaluateIfCondition(step.if, ctx), step.name).toBe(true);
      }
    },
  );

  it.each(["false", "False", "FALSE"])(
    "a develop pull request whose scope step wrote %j skips every step, as GitHub compares strings in any letter case",
    (output) => {
      const ctx = scenarioContext(DEVELOP_PULL_REQUEST, {});
      ctx.contexts.steps = {
        [scopeId]: { outputs: { run: output, idle: output } },
      };

      for (const step of work) {
        expect(evaluateIfCondition(step.if, ctx), step.name).toBe(false);
      }
    },
  );

  // Review round 8 (c2b.1): the scope step ran on every event, so on
  // production a failing helper skipped every guard (the job failed closed,
  // but a release depended on a helper that matters only on develop).
  it.each(RUNS_JOB.map((scenario) => [scenario.label, scenario] as const))(
    "%s: the scope step runs only on a develop pull request",
    (_label, scenario) => {
      const { event_name, base_ref } = github(scenario);
      expect(
        evaluateIfCondition(scope?.if, scenarioContext(scenario, {})),
      ).toBe(event_name === "pull_request" && base_ref === "develop");
    },
  );

  it.each(RUNS_JOB.map((scenario) => [scenario.label, scenario] as const))(
    "%s: a failed scope step runs no guard step, so the job fails",
    (_label, scenario) => {
      const ctx = scenarioContext(scenario, {});
      // It wrote nothing, which GitHub reads as ''.
      ctx.contexts.steps = {
        [scopeId]: { outputs: { run: "", idle: "" } },
      };
      ctx.status = { success: false, failure: true, cancelled: false };

      for (const step of work) {
        expect(evaluateIfCondition(step.if, ctx), step.name).toBe(false);
      }
    },
  );

  // Review round 8 (c2b.2): production's e2e-gate needs this job, so its
  // steps keep the rule for jobs a required check reaches.
  it("swallows no failure outside failure()-only steps", () => {
    for (const step of steps.filter((s) => s.if !== "failure()")) {
      expect(step.run ?? "", step.name).not.toMatch(
        /\|\|\s*(?:true|:|echo)\b|;\s*true\b|\bset\s+\+e/,
      );
    }
  });

  it("feeds no develop gate; only the production e2e-gate needs it", () => {
    const nonE2eGateEntries = Object.entries(CII).filter(
      ([id]) => id !== "e2e-gate",
    );

    for (const [id, other] of nonE2eGateEntries) {
      expect(needsList(other), id).not.toContain("instant-nav");
    }

    expect(needsList(requireJob(CII, "e2e-gate"))).toContain("instant-nav");
  });
});
