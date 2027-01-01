import { readFileSync } from "node:fs";

import { assert, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import {
  BROWSER_INSTALL,
  BROWSER_JOURNEYS,
  localSupabaseJob,
  localSupabaseSteps,
  MAIL_GATE,
  MAIL_GATE_NEEDS,
  MAIL_JOBS,
  RUNS_ONLY_AFTER_A_FAILURE,
  RUNS_ONLY_WHEN_NOTHING_FAILED,
  SETUP_AND_BROWSER_READY,
  SETUP_READY,
  stepsAfterTheStack,
  stepsWithTheWrongCondition,
} from "../helpers/local-supabase-steps";
import { runJobSteps, stepsWithOutcome } from "../helpers/step-outcomes";
import {
  QUEUE_TEST_GUARD,
  TEST_SCENARIOS,
  buildNeedResultsForGateJob,
  executeGateJob,
  ifExpression,
  loadWorkflowJobs,
  needsList,
  normalizeWorkflowExpression,
} from "../helpers/workflow-yaml";
import type { WorkflowStep } from "../helpers/workflow-yaml";
import mailConfig from "../../../playwright.auth-mail.config";

const coreJourneys = BROWSER_JOURNEYS.filter(
  (n) => n !== "Run the auth email round trips",
);

const steps = localSupabaseSteps();

const names = (list: readonly WorkflowStep[]) =>
  list.map((step) => step.name ?? step.uses ?? step.run);

const requireStepByName = (list: readonly WorkflowStep[], name: string) => {
  const found = list.find((step) => step.name === name);

  if (!found) {
    throw new Error(`Missing step "${name}"`);
  }

  return found;
};

const requireStepById = (list: readonly WorkflowStep[], id: string) => {
  const found = list.find((step) => step.id === id);

  if (!found) {
    throw new Error(`Missing step id "${id}"`);
  }

  return found;
};

const compareByDefaultStringOrder = (
  left: string | undefined,
  right: string | undefined,
) => {
  const leftText = String(left);
  const rightText = String(right);

  if (leftText < rightText) {
    return -1;
  }

  return leftText > rightText ? 1 : 0;
};

const named = (name: string) => requireStepByName(steps, name);
const stack = requireStepById(steps, "stack");
const client = requireStepById(steps, "psql");
const browser = requireStepById(steps, "chromium");
const after = stepsAfterTheStack(steps);

const listed = [
  ...RUNS_ONLY_WHEN_NOTHING_FAILED,
  ...RUNS_ONLY_AFTER_A_FAILURE,
  BROWSER_INSTALL,
];

const tests = after.filter((step) => !listed.includes(String(step.name)));

const journeys = tests.filter((step) =>
  coreJourneys.includes(String(step.name)),
);

const proofs = tests.filter((step) => !journeys.includes(step));
const comparison = named("The replay fingerprints exactly as the stack does");
const failureOnly = RUNS_ONLY_AFTER_A_FAILURE.map(named);

const skippedIn = (
  run: ReturnType<typeof runJobSteps>,
  list: readonly WorkflowStep[],
) => names(list.filter((step) => run.outcomes.get(step) !== "skipped"));

describe("Local Supabase Stack workflow: one run reports every failure (AL-2671)", () => {
  it("names the stack start, the two setup steps after it, the comparison, the proofs and the journeys", () => {
    expect(stack.name).toBe("Start the local Supabase stack");
    expect(client.name).toBe("Install PostgreSQL client");
    expect(browser.name).toBe(BROWSER_INSTALL);

    for (const name of [...listed, ...coreJourneys]) {
      expect(names(after), name).toContain(name);
    }

    expect(proofs.length).toBeGreaterThan(0);
    expect(journeys).toHaveLength(coreJourneys.length);
    const [firstTest] = tests;
    assert.isDefined(firstTest);
    expect(steps.indexOf(client)).toBeLessThan(steps.indexOf(firstTest));

    for (const step of journeys) {
      expect(steps.indexOf(step), String(step.name)).toBeGreaterThan(
        steps.indexOf(browser),
      );
    }
  });

  it("gives every step after the stack start the one condition, unless it is one of the five listed setup and failure-only steps", () => {
    expect(stepsWithTheWrongCondition(steps)).toEqual([]);
    expect(browser.if).toBe(SETUP_READY);
    expect(
      names(tests.filter((step) => step.if === SETUP_AND_BROWSER_READY)),
    ).toEqual(coreJourneys);
  });

  it.each([
    "bunx vitest run tests/unit/x.test.ts",
    "bun x vitest run tests/unit/x.test.ts",
    "bun run test:unit tests/unit/x.test.ts",
    "bun run test:a11y",
    "node scripts/e2e/run-something.mts",
    "bash scripts/anything.sh",
  ])(
    "fails on a new step without the condition, however it is spelled: %s",
    (run) => {
      const added = { name: "A new step", run };
      const position = steps.indexOf(browser);
      expect(
        stepsWithTheWrongCondition([
          ...steps.slice(0, position),
          added,
          ...steps.slice(position),
        ]),
      ).toEqual(["A new step: null"]);
      expect(
        stepsWithTheWrongCondition([
          ...steps.slice(0, position),
          { ...added, if: SETUP_READY },
          ...steps.slice(position),
        ]),
      ).toEqual([]);
    },
  );

  it("lets no step and not the job turn a failure green", () => {
    const job = localSupabaseJob();
    assert.isDefined(job);
    expect(job["continue-on-error"]).toBeUndefined();
    expect(
      names(steps.filter((step) => step["continue-on-error"] !== undefined)),
    ).toEqual([]);
    expect(
      names(
        tests.filter((step) =>
          /\|\||;\s*true\b|\bset \+e\b/.test(String(step.run)),
        ),
      ),
    ).toEqual([]);
  });

  it("passes when every step passes, skipping only the failure-only steps", () => {
    const run = runJobSteps(steps);
    expect(run.result).toBe("success");
    expect(
      names(stepsWithOutcome(run, "skipped")).sort(compareByDefaultStringOrder),
    ).toEqual(
      ["Reject fork pull requests", ...RUNS_ONLY_AFTER_A_FAILURE].sort(),
    );
  });

  it("runs every other test step when one test step fails, and the job fails", () => {
    for (const failed of tests) {
      const run = runJobSteps(steps, { failing: [failed] });
      expect(run.result, String(failed.name)).toBe("failure");
      expect(
        names(tests.filter((step) => run.outcomes.get(step) === "skipped")),
        `skipped after ${failed.name} failed`,
      ).toEqual([]);
      expect(
        names(
          failureOnly.filter((step) => run.outcomes.get(step) !== "success"),
        ),
        `failure-only steps after ${failed.name} failed`,
      ).toEqual([]);
    }
  });

  it("runs every test step when the replay's comparison fails, and the job fails", () => {
    const run = runJobSteps(steps, { failing: [comparison] });
    expect(run.result).toBe("failure");
    expect(
      names(tests.filter((step) => run.outcomes.get(step) !== "success")),
    ).toEqual([]);
  });

  it.each<[string, () => WorkflowStep]>([
    ["the stack did not start", () => stack],
    ["the PostgreSQL client did not install", () => client],
    ["a step before the stack failed", () => named("Install dependencies")],
  ])(
    "skips every test step and the browser install when %s, and the job fails",
    (_label, failed) => {
      const run = runJobSteps(steps, { failing: [failed()] });
      expect(run.result).toBe("failure");
      expect(skippedIn(run, [browser, ...tests])).toEqual([]);
    },
  );

  it("skips only the browser journeys when the browser install fails, and the job fails", () => {
    const run = runJobSteps(steps, { failing: [browser] });
    expect(run.result).toBe("failure");
    expect(skippedIn(run, journeys)).toEqual([]);
    expect(
      names(proofs.filter((step) => run.outcomes.get(step) !== "success")),
    ).toEqual([]);
  });

  it("runs no test step in a cancelled job", () => {
    const run = runJobSteps(steps, { cancelled: true });
    expect(run.result).toBe("cancelled");
    expect(skippedIn(run, [browser, ...tests])).toEqual([]);
  });
});

test("reserves every high port of the stack, and closes a connection that already holds one, before any other step downloads (AL-3537, AL-3618)", () => {
  const firstPortLinuxHandsOut = 32_768;

  const configuredPorts = Array.from(
    readFileSync("supabase/config.toml", "utf-8").matchAll(
      /^\s*(?:[a-z]+_)?port\s*=\s*(\d+)/gm,
    ),
    ([, port]) => Number(port),
  );

  const stackPorts = configuredPorts.filter(
    (port) => port >= firstPortLinuxHandsOut,
  );

  expect(stackPorts).toContain(54_322);

  const reservation = named("Reserve the stack's ports");

  const [reserved, closed] = String(reservation.run).trim().split("\n");

  const range =
    /^sudo sysctl -w net\.ipv4\.ip_local_reserved_ports=(\d+)-(\d+)$/.exec(
      String(reserved),
    );

  const [first, last] = [Number(range?.[1]), Number(range?.[2])];

  expect(closed).toBe(
    `sudo ss -tKp 'sport >= :${first} and sport <= :${last}'`,
  );

  expect(stackPorts.filter((port) => !(port >= first && port <= last))).toEqual(
    [],
  );
  expect(reservation.if).toBeUndefined();
  expect(steps.indexOf(reservation)).toBeLessThan(
    steps.findIndex((step) => step.uses !== undefined),
  );
});

const jobs = loadWorkflowJobs(".github/workflows/local-supabase.yml");
const mailStep = "Run the auth email round trips";

test.each(["cms-local-happy-path.spec.ts", "cms-scope.local.spec.ts"])(
  "runs %s exactly once with real staff and the release server",
  async (file) => {
    const spec = `tests/e2e/${file}`;

    const owners = MAIL_JOBS.flatMap((id) => {
      const job = jobs[id];
      assert.isDefined(job, id);

      return (job.steps ?? []).filter((step) =>
        step.run?.split(/\s+/).includes(spec),
      );
    });

    expect(owners).toHaveLength(1);
    expect(owners[0]?.env?.CMS_LOCAL_STRICT).toBe("1");
    vi.stubEnv("CMS_LOCAL_STRICT", "1");

    try {
      vi.resetModules();

      const { default: config } =
        await import("../../../playwright.auth-mail.config");

      const pattern = `**/${file}`;
      expect(config.testMatch).toContain(pattern);
      expect(
        config.projects
          ?.filter((project) => ![project.testIgnore].flat().includes(pattern))
          .map((project) => project.name),
      ).toEqual(["auth-mail-admin"]);
      expect(config.webServer).toHaveLength(4);
      expect(config.globalSetup).toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  },
);

test("assigns every configured mail spec to exactly one of the independent mail jobs", () => {
  expect(
    Object.entries(jobs)
      .filter(([, job]) =>
        job.steps?.some((step) => step.run?.includes("test:e2e:auth-mail")),
      )
      .map(([id]) => id)
      .sort(),
    "the jobs that run mail specs",
  ).toEqual([...MAIL_JOBS].sort());

  const assigned = MAIL_JOBS.flatMap((id) => {
    const job = jobs[id];
    assert.isDefined(job, id);
    expect(job.needs).toBeUndefined();
    expect(job["runs-on"]).toBe("ubuntu-latest");
    expect(job["timeout-minutes"]).toBe(60);
    expect(normalizeWorkflowExpression(ifExpression(job))).toBe(
      QUEUE_TEST_GUARD,
    );

    const step = requireStepByName(job.steps ?? [], mailStep);
    expect(
      job.steps?.filter((s) => s.run?.includes("test:e2e:auth-mail")),
    ).toEqual([step]);
    expect(step["timeout-minutes"]).toBe(40);
    expect(step.env?.CI).toBe("1");
    expect(step.env?.PLAYWRIGHT_REUSE_EXISTING_SERVER).toBe("0");
    assert.isDefined(step.run, mailStep);
    const command = step.run.trim().split(/\s+/);

    expect(command.slice(0, 3)).toEqual(["bun", "run", "test:e2e:auth-mail"]);
    expect(command.slice(3).length).toBeGreaterThan(0);

    return command.slice(3).map((spec) => ({ id, spec }));
  });

  const configured = z
    .array(z.string())
    .parse(mailConfig.testMatch)
    .map((p) => p.replace("**/", "tests/e2e/"));

  const owners = Object.fromEntries(
    [...new Set([...configured, ...assigned.map(({ spec }) => spec)])].map(
      (spec) => [
        spec,
        assigned.filter((entry) => entry.spec === spec).map(({ id }) => id),
      ],
    ),
  );

  expect(Object.keys(owners).sort()).toEqual(configured.sort());

  for (const [spec, ids] of Object.entries(owners)) {
    expect(ids, `${spec} runs in exactly one mail job`).toHaveLength(1);
  }

  expect(mailConfig.workers).toBe(1);
  expect(mailConfig.retries).toBe(0);
});

test("the donor account addresses run with their zone, beside no spec that needs the donor app without it", () => {
  const asking = MAIL_JOBS.map((id) =>
    requireStepByName(jobs[id]?.steps ?? [], mailStep),
  ).filter(({ env }) => env?.AUTH_MAIL_DONOR_ACCOUNT_ADDRESSES !== undefined);

  expect(asking).toHaveLength(1);
  expect(asking[0]?.env?.AUTH_MAIL_DONOR_ACCOUNT_ADDRESSES).toBe("1");

  const specs = (asking[0]?.run ?? "").trim().split(/\s+/).slice(3);
  expect(
    specs.filter((spec) =>
      readFileSync(spec, "utf-8").includes("auth-mail-donor"),
    ),
  ).toEqual([
    "tests/e2e/auth-donor-account-addresses.spec.ts",
    "tests/e2e/auth-donor-email-sign-in.spec.ts",
    "tests/e2e/auth-separate-donor-logins.spec.ts",
  ]);
});

test("the required check over the split mail jobs only reads their results and names the one that did not succeed", () => {
  const gate = jobs[MAIL_GATE];
  assert.isDefined(gate, MAIL_GATE);
  expect(gate["runs-on"]).toBe("ubuntu-slim");
  expect(gate["timeout-minutes"]).toBe(5);
  expect(gate.steps).toHaveLength(1);
  expect(needsList(gate)).toEqual(MAIL_GATE_NEEDS);

  for (const scenario of TEST_SCENARIOS) {
    for (const id of MAIL_GATE_NEEDS) {
      for (const result of ["failure", "cancelled", "skipped"]) {
        const run = executeGateJob(
          gate,
          { results: buildNeedResultsForGateJob(gate, { [id]: result }) },
          scenario,
        );

        const at = `${scenario.label}: ${id} ${result}`;
        expect(run.jobRan, at).toBe(true);
        expect(run.status, at).not.toBe(0);
        expect(run.stdout, at).toContain(`Root cause: ${id} (${result})`);
      }
    }
  }
});

test.each(MAIL_JOBS)(
  "%s reports failed setup, browser or journeys and respects cancellation",
  (id) => {
    const job = jobs[id];
    assert.isDefined(job, id);
    assert.isDefined(job.steps, id);
    const mailSteps = job.steps;
    const mail = requireStepByName(mailSteps, mailStep);
    const install = requireStepById(mailSteps, "chromium");
    const stackIndex = mailSteps.findIndex((s) => s.id === "stack");
    expect(mailSteps.slice(0, stackIndex + 1)).toEqual(
      steps.slice(0, steps.indexOf(stack) + 1),
    );
    expect(mailSteps.find((s) => s.id === "psql")).toEqual(client);
    expect(install).toEqual(browser);

    const artifact = requireStepByName(mailSteps, "Upload artifact on failure");

    expect(artifact.with?.name).toBe(`${id}-results`);
    expect(artifact.with?.path).toBe("test-results/auth-mail/");
    expect(artifact.with?.["retention-days"]).toBe(7);
    expect(mail.if).toBe(SETUP_AND_BROWSER_READY);
    expect(stepsWithTheWrongCondition(mailSteps)).toEqual([]);
    expect(job["continue-on-error"]).toBeUndefined();
    expect(mailSteps.every((s) => s["continue-on-error"] === undefined)).toBe(
      true,
    );
    const healthy = runJobSteps(mailSteps);
    expect(healthy.outcomes.get(mail)).toBe("success");

    for (const failed of mailSteps.slice(1, mailSteps.indexOf(mail) + 1)) {
      const run = runJobSteps(mailSteps, { failing: [failed] });
      expect(run.result).toBe("failure");
      expect(run.outcomes.get(mail)).toBe(
        failed === mail ? "failure" : "skipped",
      );

      for (const n of RUNS_ONLY_AFTER_A_FAILURE) {
        expect(run.outcomes.get(requireStepByName(mailSteps, n))).toBe(
          "success",
        );
      }
    }

    expect(runJobSteps(mailSteps, { cancelled: true }).outcomes.get(mail)).toBe(
      "skipped",
    );
  },
);
