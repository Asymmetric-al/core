import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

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
  loadWorkflowDocument,
  loadWorkflowJobs,
  needsList,
  scenarioContext,
} from "../helpers/workflow-yaml";
import { runJobSteps, stepsWithOutcome } from "../helpers/step-outcomes";
import type {
  EventScenario,
  WorkflowJob,
  WorkflowStep,
} from "../helpers/workflow-yaml";

const CI = ".github/workflows/ci.yml";
const CI_INTEGRATION = ".github/workflows/ci-integration.yml";

const LONG_TESTS = {
  [CI]: ["test-unit", "acceptance-tests"],
  ".github/workflows/ci-integration.yml": [
    "migrate",
    "migrate-release",
    "migrate-program-1",
    "migrate-program-2",
    "migrate-program-3",
    "migrate-program-4",
    "migrate-program-5",
    "migrate-program-6",
    "smoke",
    "test-e2e-smoke",
    "test-e2e",
    "test-e2e-cms",
    "test-e2e-data-tools",
    "e2e-smoke-gate",
    "integration-gate",
  ],
  ".github/workflows/api-contract.yml": ["api-contract"],
  ".github/workflows/local-supabase.yml": [
    "local-supabase",
    "local-supabase-auth-mail-a",
    "local-supabase-auth-mail-b-1",
    "local-supabase-auth-mail-b-2",
    "local-supabase-auth-mail-b-3",
    "local-supabase-auth-mail-b-4",
    "local-supabase-auth-mail-b-5",
    "local-supabase-journey",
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

const NOT_IN_QUEUE = new Set([
  "test-e2e",
  "test-e2e-cms",
  "test-e2e-data-tools",
]);

const longTests = Object.entries(LONG_TESTS).flatMap(([file, ids]) => {
  const jobs = loadWorkflowJobs(file);

  return ids.map((id) => {
    const job = jobs[id];
    assert(job, `${file} has no job ${id}`);

    return [id, job] as const;
  });
});

const longTestIds = new Set(longTests.map(([id]) => id));

function runs(
  job: WorkflowJob,
  scenario: EventScenario,
  notRun: ReadonlySet<string> = new Set(),
) {
  const needs = Object.fromEntries(
    needsList(job).map((id) => [
      id,
      {
        result: notRun.has(id) ? "skipped" : "success",
        outputs: { requested: "true" },
      },
    ]),
  );

  return evaluateIfCondition(
    ifExpression(job) || undefined,
    scenarioContext(scenario, needs),
  );
}

const sameRepository = EVENT_SCENARIOS.filter((scenario) => !scenario.fork);
const deferred = EVENT_SCENARIOS.filter(leavesTestsToQueue);

const stacked = deferred.map((scenario): EventScenario => {
  const github = z.looseObject({}).parse(scenario.github);

  return {
    ...scenario,
    label: `${scenario.label} (stacked)`,
    github: { ...github, base_ref: "feature/base" },
  };
});

describe("each change runs the long tests once, in the merge queue (AL-3450)", () => {
  it("leaves the tests to the queue only for same-repository pull requests into develop", () => {
    expect(deferred.map((scenario) => scenario.label)).toEqual([
      "pull_request same-repo -> develop",
      "pull_request same-repo -> develop [values B]",
    ]);
  });

  it.each(longTests)("%s is skipped on those pull requests", (_id, job) => {
    for (const scenario of [...deferred, ...stacked]) {
      expect(runs(job, scenario, longTestIds), scenario.label).toBe(false);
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

    for (const scenario of [...sameRepository, ...stacked]) {
      expect(runs(job, scenario), scenario.label).toBe(true);
    }
  });
});

describe("the browser cases that need production builds of their own (AL-3618)", () => {
  const job = loadWorkflowJobs(CI_INTEGRATION)["tenant-address-production"];
  assert(job, `${CI_INTEGRATION} has no job tenant-address-production`);

  it("run for a production release or by hand, and compile nothing for develop", () => {
    for (const scenario of [...EVENT_SCENARIOS, ...stacked]) {
      expect(runs(job, scenario), scenario.label).toBe(
        /^(?:push production|pull_request same-repo -> production|workflow_dispatch)\b/.test(
          scenario.label,
        ),
      );
    }
  });

  it("fail the run when a case fails", () => {
    for (const step of job.steps ?? []) {
      expect(step["continue-on-error"], step.name).toBeUndefined();
    }

    expect(job.steps?.map((step) => step.run)).toContain(
      "bun run test:e2e:tenant-address:production",
    );
  });
});

describe("a change runs the tests that name its files before it joins the queue (AL-3450)", () => {
  const job = loadWorkflowJobs(CI)["affected-tests"];
  assert(job, `${CI} has no job affected-tests`);

  it("runs exactly where the long tests are left to the queue, stacked pull requests included", () => {
    expect(stacked.map(leavesTestsToQueue)).toEqual([true, true]);

    for (const scenario of [...EVENT_SCENARIOS, ...stacked]) {
      expect(runs(job, scenario), scenario.label).toBe(
        leavesTestsToQueue(scenario),
      );
    }
  });

  it("compares with the pull request's own base, with the history that needs", () => {
    const steps = job.steps ?? [];

    const checkout = steps.find((step) =>
      step.uses?.startsWith("actions/checkout@"),
    );

    const tests = steps.at(-1);

    expect(checkout?.with).toMatchObject({ "fetch-depth": 0 });
    expect(tests?.env).toEqual({
      AFFECTED_BASE: `origin/\${{ github.base_ref }}`,
    });
    expect(tests?.run).toBe(
      'node scripts/verify/tests-naming-changes.mjs --base "$AFFECTED_BASE" --run',
    );
  });

  it("cannot be waved through", () => {
    expect(job["continue-on-error"]).toBeUndefined();

    for (const step of job.steps ?? []) {
      expect(step.if).toBeUndefined();
      expect(step["continue-on-error"]).toBeUndefined();
    }
  });
});

describe.each([
  ["affected-database", "database"],
  ["affected-cms", "cms"],
])("%s waits for the plan's %s answer", (id, output) => {
  const job = loadWorkflowJobs(CI)[id];

  it("runs only when the plan asks for it, and only for a same-repository pull request", () => {
    assert(job, `${CI} has no job ${id}`);
    const scenarios = [...EVENT_SCENARIOS, ...stacked];

    const labels = (wanted: (scenario: EventScenario) => boolean) =>
      scenarios.flatMap((scenario) =>
        wanted(scenario) ? [scenario.label] : [],
      );

    const runsWhen = (result: string, answer: string) =>
      labels((scenario) =>
        evaluateIfCondition(
          ifExpression(job) || undefined,
          scenarioContext(scenario, {
            "compilation-plan": { result, outputs: { [output]: answer } },
          }),
        ),
      );

    expect(needsList(job)).toEqual(["compilation-plan"]);
    expect(runsWhen("success", "true")).toEqual(
      labels(
        (scenario) =>
          !scenario.fork && scenario.label.startsWith("pull_request"),
      ),
    );
    expect(runsWhen("success", "false")).toEqual([]);
    expect(runsWhen("success", "")).toEqual([]);
    expect(runsWhen("failure", "true")).toEqual([]);
  });
});

describe("a change to the database runs the schema-wide suites before it joins the queue (AL-3450)", () => {
  const job = loadWorkflowJobs(CI)["affected-database"];
  assert(job, `${CI} has no job affected-database`);
  const queued = loadWorkflowJobs(CI_INTEGRATION).migrate;
  assert(queued, `${CI_INTEGRATION} has no job migrate`);
  const release = loadWorkflowJobs(CI_INTEGRATION)["migrate-release"];
  assert(release, `${CI_INTEGRATION} has no job migrate-release`);

  it("prepares the same database, the same way, as the merge queue's jobs and verifies non-superuser replay", () => {
    const queueOnly = new Set([
      "Reject fork pull requests",
      "Verify donation fee replay",
    ]);

    const queuedSteps = queued.steps ?? [];
    const queuedEnv = z.record(z.string(), z.string()).parse(queued.env);

    const upToSeedCounts = queuedSteps.slice(
      0,
      queuedSteps.findIndex((step) => step.name === "Verify seed counts") + 1,
    );

    const nosuperuserStep = (release.steps ?? []).find(
      (step) =>
        step.name ===
        "Verify hosted non-superuser migration replay (--nosuperuser)",
    );

    assert(
      nosuperuserStep,
      "migrate-release missing --nosuperuser replay step",
    );
    const { if: _releaseIf, ...expectedNosuperuser } = nosuperuserStep;

    expect(job.services).toEqual(queued.services);
    expect(job.env).toEqual({
      ...queuedEnv,
      TENANT_GUARD_IT_ADMIN_DATABASE_URL: queuedEnv.DATABASE_URL,
      RELEASE_IT_ADMIN_DATABASE_URL: queuedEnv.DATABASE_URL,
    });
    expect(job.steps?.slice(0, -1)).toEqual([
      ...upToSeedCounts
        .filter((step) => !queueOnly.has(step.name ?? ""))
        .map(({ if: _condition, ...step }) => step),
      expectedNosuperuser,
    ]);
  });

  it("ends with the suites for the change, read from the same two commits as the plan", () => {
    const tests = job.steps?.at(-1);

    const plan = loadWorkflowJobs(CI)["compilation-plan"]?.steps?.find(
      (step) => step.id === "plan",
    );

    expect(tests?.env).toEqual({
      CI_BASE_SHA: plan?.env?.CI_BASE_SHA,
      CI_HEAD_SHA: plan?.env?.CI_HEAD_SHA,
    });
    expect(tests?.run).toBe(
      'node scripts/verify/database-suites-for-change.mjs --base "$CI_BASE_SHA" --head "$CI_HEAD_SHA"',
    );
  });

  it("cannot be waved through", () => {
    expect(job["continue-on-error"]).toBeUndefined();

    for (const step of job.steps ?? []) {
      expect(step.if).toBeUndefined();
      expect(step["continue-on-error"]).toBeUndefined();
    }
  });
});

describe("a change to Web Studio runs its browser steps before it joins the queue (AL-3618)", () => {
  const BROWSER_STEPS = [
    "Run Playwright CMS E2E",
    "Web Studio tenant (admin app)",
  ];

  const jobSteps = (file: string, id: string) => {
    const job = loadWorkflowJobs(file)[id];
    assert(job, `${file} has no job ${id}`);

    return { job, steps: job.steps ?? [] };
  };

  const cms = () => jobSteps(CI, "affected-cms");
  const full = () => jobSteps(CI_INTEGRATION, "test-e2e-cms");

  const named = (steps: readonly WorkflowStep[], name: string) => {
    const step = steps.find((candidate) => candidate.name === name);
    assert(step, `missing step ${name}`);

    return step;
  };

  const names = (steps: readonly WorkflowStep[]) =>
    steps.map((step) => step.name ?? step.uses);

  const outcome = (failing: string[]) => {
    const { steps } = cms();

    const run = runJobSteps(steps, {
      failing: failing.map((name) => named(steps, name)),
    });

    return {
      result: run.result,
      ran: names(stepsWithOutcome(run, "success")).filter((name) =>
        BROWSER_STEPS.includes(name ?? ""),
      ),
    };
  };

  it("prepares its database the way affected-database does", () => {
    const database = jobSteps(CI, "affected-database").steps;

    const setup = database.slice(
      0,
      database.findIndex((step) => step.name === "Apply demo seed"),
    );

    expect(cms().job.services).toEqual(full().job.services);
    expect(cms().job.env).toEqual(full().job.env);
    expect(cms().steps.slice(0, setup.length)).toEqual(setup);
  });

  it("runs the two steps, and the seeds and servers they need, exactly as test-e2e-cms does", () => {
    const { steps } = cms();
    const first = steps.findIndex((step) => step.name === "Apply demo seed");

    const last = steps.findIndex((step) => step.name === BROWSER_STEPS.at(-1));

    const copied = steps.slice(first, last + 1);

    expect(names(copied)).toEqual([
      "Apply demo seed",
      "Seed CMS fixtures (loopback)",
      "Install Playwright Chromium",
      "Start donor app",
      "Wait for donor health endpoint",
      "Start admin app",
      "Wait for admin health endpoint",
      ...BROWSER_STEPS,
    ]);

    const extended = full();
    expect(extended.steps.slice(0, -2)).toEqual(steps.slice(0, last + 1));
    expect(extended.job["continue-on-error"]).toBeUndefined();
    expect(extended.steps.slice(last + 1).map((step) => step.if)).toEqual(
      steps.slice(last + 1).map((step) => step.if),
    );

    expect(steps.slice(last + 1).map((step) => step.if)).toEqual([
      `\${{ failure() || cancelled() }}`,
      `\${{ failure() || cancelled() }}`,
    ]);
  });

  it("shares the tests between the same runners as test-e2e-cms, and keeps the report of each", () => {
    for (const { job, steps } of [cms(), full()]) {
      expect(job.strategy).toEqual(full().job.strategy);
      expect(job.strategy).toMatchObject({ "fail-fast": false });
      expect(steps.at(-1)?.with?.name).toMatch(/-\$\{\{ matrix\.shard \}\}$/);
    }
  });

  it("is red when either step fails, and still runs the other", () => {
    expect(outcome([])).toEqual({ result: "success", ran: BROWSER_STEPS });

    for (const step of BROWSER_STEPS) {
      expect(outcome([step]), step).toEqual({
        result: "failure",
        ran: BROWSER_STEPS.filter((other) => other !== step),
      });
    }
  });

  it.each([
    "Apply Payload migrations",
    "Seed CMS fixtures (loopback)",
    "Install Playwright Chromium",
    "Wait for donor health endpoint",
    "Wait for admin health endpoint",
  ])("is red and starts no browser when %s fails", (step) => {
    expect(outcome([step])).toEqual({ result: "failure", ran: [] });
  });

  it("cannot be waved through, and may read the repository and its images only", () => {
    const { job, steps } = cms();
    expect(job["continue-on-error"]).toBeUndefined();
    expect(job.permissions).toEqual({ contents: "read", packages: "read" });

    for (const step of steps) {
      expect(step["continue-on-error"]).toBeUndefined();
    }
  });

  it("has time for its setup and both steps", () => {
    const { job, steps } = cms();

    const minutes = BROWSER_STEPS.map((name) =>
      Number(named(steps, name)["timeout-minutes"]),
    );

    expect(Number(job["timeout-minutes"])).toBeGreaterThanOrEqual(
      minutes.reduce((total, limit) => total + limit, 10),
    );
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

  it("passes a same-repository pull request, stacked ones included, whose fast checks passed", () => {
    for (const scenario of [...deferred, ...stacked]) {
      const execution = run(scenario, skipped);
      expect([execution.jobRan, execution.status]).toEqual([true, 0]);
    }
  });

  it("fails skipped tests on every other event, the merge queue included", () => {
    for (const scenario of TEST_SCENARIOS) {
      expect(run(scenario, skipped).status, scenario.label).not.toBe(0);
    }
  });

  it.each([
    "format",
    "integrity",
    "lint",
    "typecheck",
    "build",
    "affected-tests",
  ])("fails that pull request when %s did not succeed", (id) => {
    for (const scenario of deferred) {
      for (const result of ["failure", "cancelled", "skipped"]) {
        expect(run(scenario, { ...skipped, [id]: result }).status).not.toBe(0);
      }
    }
  });

  it("asks for the tests that name the change only where they run", () => {
    for (const scenario of TEST_SCENARIOS) {
      if (scenario.fork) {
        continue;
      }

      expect(
        run(scenario, { "affected-tests": "skipped" }).status,
        scenario.label,
      ).toBe(0);

      for (const result of ["failure", "cancelled"]) {
        expect(
          run(scenario, { "affected-tests": result }).status,
          `${scenario.label} ${result}`,
        ).not.toBe(0);
      }
    }
  });

  it("fails when only one of the two was skipped, or one failed", () => {
    const passed = {
      plan: "success",
      format: "success",
      integrity: "success",
      lint: "success",
      typecheck: "success",
      build: "success",
      affected: "success",
      database: "success",
      cms: "success",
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

describe("ci.yml carries the plan's answer to the gate", () => {
  const jobs = loadWorkflowJobs(CI);

  it("runs the policy script on the pull request's commits and passes its answers out", () => {
    const plan = jobs["compilation-plan"];
    const step = plan?.steps?.find((entry) => entry.id === "plan");

    expect(step?.run).toBe("node scripts/verify/ci-build-policy.mjs");
    expect(step?.env).toEqual({
      CI_BASE_SHA: `\${{ github.event.pull_request.base.sha }}`,
      CI_HEAD_SHA: `\${{ github.event.pull_request.head.sha }}`,
      CI_HEAD_REPOSITORY: `\${{ github.event.pull_request.head.repo.full_name }}`,
    });
    expect(plan?.outputs).toEqual({
      requested: `\${{ steps.plan.outputs.requested }}`,
      apps: `\${{ steps.plan.outputs.apps }}`,
      "tests-deferred": `\${{ steps.plan.outputs.tests-deferred }}`,
      database: `\${{ steps.plan.outputs.database }}`,
      cms: `\${{ steps.plan.outputs.cms }}`,
    });
  });

  it("the policy script asks for each early check only for a change of its own that the queue has yet to test", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "ci-plan-early-"));

    const git = (...args: string[]) => {
      const run = spawnSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args],
        { cwd: directory, encoding: "utf-8" },
      );

      expect(run.status, run.stderr).toBe(0);

      return run.stdout.trim();
    };

    const commit = (file: string) => {
      mkdirSync(path.join(directory, path.dirname(file)), { recursive: true });
      writeFileSync(path.join(directory, file), "x");
      git("add", ".");
      git("commit", "-q", "-m", file);

      return git("rev-parse", "HEAD");
    };

    const answer = (env: Record<string, string>) => {
      const output = path.join(directory, "plan.txt");
      rmSync(output, { force: true });

      const run = spawnSync(
        process.execPath,
        [path.resolve("scripts/verify/ci-build-policy.mjs")],
        {
          cwd: directory,
          encoding: "utf-8",
          env: {
            PATH: process.env.PATH ?? "",
            CI_HEAD_REPOSITORY: "Asymmetric-al/core",
            GITHUB_BASE_REF: "develop",
            GITHUB_EVENT_NAME: "pull_request",
            GITHUB_OUTPUT: output,
            GITHUB_REPOSITORY: "Asymmetric-al/core",
            ...env,
          },
        },
      );

      expect(run.status, run.stderr).toBe(0);

      const written = readFileSync(output, "utf-8");

      return ["database", "cms"].map(
        (check) => new RegExp(`^${check}=(.*)$`, "m").exec(written)?.[1],
      );
    };

    try {
      git("init", "-q");
      const base = commit("docs/a.md");
      const docs = commit("docs/b.md");
      const migration = commit("supabase/migrations/20270101000000_a.sql");
      const studio = commit("apps/admin/src/cms-ui/editor.tsx");
      const both = { CI_BASE_SHA: base, CI_HEAD_SHA: studio };

      expect({
        migration: answer({ CI_BASE_SHA: docs, CI_HEAD_SHA: migration }),
        "Web Studio": answer({ CI_BASE_SHA: migration, CI_HEAD_SHA: studio }),
        "documents only": answer({ CI_BASE_SHA: base, CI_HEAD_SHA: docs }),
        "unreadable change": answer({}),
        "into production": answer({ ...both, GITHUB_BASE_REF: "production" }),
        fork: answer({ ...both, CI_HEAD_REPOSITORY: "someone/core" }),
        "merge queue": answer({ ...both, GITHUB_EVENT_NAME: "merge_group" }),
      }).toEqual({
        migration: ["true", "false"],
        "Web Studio": ["false", "true"],
        "documents only": ["false", "false"],
        "unreadable change": ["true", "true"],
        "into production": ["false", "false"],
        fork: ["false", "false"],
        "merge queue": ["false", "false"],
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("the policy script writes the answer the gate accepts", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "ci-plan-"));

    const policy = (args: string[], env: Record<string, string>) =>
      spawnSync(
        process.execPath,
        ["scripts/verify/ci-build-policy.mjs", ...args],
        { encoding: "utf-8", env: { PATH: process.env.PATH ?? "", ...env } },
      );

    const answer = (headRepository: string) => {
      const output = path.join(directory, `${headRepository.length}.txt`);

      const run = policy([], {
        CI_HEAD_REPOSITORY: headRepository,
        GITHUB_BASE_REF: "develop",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_OUTPUT: output,
        GITHUB_REPOSITORY: "Asymmetric-al/core",
      });

      expect(run.status, run.stderr).toBe(0);

      return /^tests-deferred=(.*)$/m.exec(readFileSync(output, "utf-8"))?.[1];
    };

    const gate = (
      deferredAnswer: string,
      { database = "false", cms = "false" } = {},
    ) =>
      policy(["--gate"], {
        CI_BUILD_REQUESTED: "false",
        CI_CMS_REQUESTED: cms,
        CI_DATABASE_REQUESTED: database,
        CI_RESULTS: JSON.stringify({
          plan: "success",
          format: "success",
          integrity: "success",
          lint: "success",
          typecheck: "success",
          affected: "success",
          database: "skipped",
          cms: "skipped",
          unit: "skipped",
          acceptance: "skipped",
          build: "skipped",
        }),
        CI_TESTS_DEFERRED: deferredAnswer,
      }).status;

    try {
      expect(answer("Asymmetric-al/core")).toBe("true");
      expect(answer("outside-contributor/core")).toBe("false");
      expect([gate("true"), gate("false"), gate("")]).toEqual([0, 1, 1]);

      for (const asked of ["true", "", "TRUE"]) {
        expect(gate("true", { database: asked }), asked).toBe(1);
        expect(gate("true", { cms: asked }), asked).toBe(1);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("a pull request moved onto production cannot reuse its skipped tests", () => {
  it("the production source check waits for an event that also starts CI", () => {
    const { on } = loadWorkflowDocument(".github/workflows/release-source.yml");

    expect(on).toEqual({
      pull_request_target: {
        types: ["opened", "synchronize", "reopened"],
        branches: ["production"],
      },
    });

    for (const file of [CI, ".github/workflows/ci-integration.yml"]) {
      expect(loadWorkflowDocument(file).on, file).toHaveProperty(
        "pull_request",
        null,
      );
    }
  });
});
