import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, assert, describe, expect, it, vi } from "vitest";

import {
  oneGiftEnvFromStatus,
  oneGiftRunEnv,
} from "../../../scripts/e2e/run-one-gift.mjs";
import { journeySteps } from "../../e2e/helpers/one-gift/journey-steps";
import NothingSkipped from "../../e2e/helpers/one-gift/nothing-skipped";
import {
  JOURNEY_JOB,
  JOURNEY_STEP,
  LOCAL_SUPABASE_WORKFLOW,
  MAIL_GATE,
  RUNS_ONLY_AFTER_A_FAILURE,
  SETUP_AND_BROWSER_READY,
  stepsWithTheWrongCondition,
} from "../helpers/local-supabase-steps";
import {
  LOCAL_SUPABASE,
  planted,
  plantedNames,
  startedWith,
} from "../helpers/planted-credentials";
import { runJobSteps } from "../helpers/step-outcomes";
import {
  ifExpression,
  loadWorkflowJobs,
  needsList,
  normalizeWorkflowExpression,
  QUEUE_TEST_GUARD,
} from "../helpers/workflow-yaml";

const DATABASE = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const STATUS = [
  `API_URL="${LOCAL_SUPABASE}"`,
  'ANON_KEY="stack-anon"',
  'SERVICE_ROLE_KEY="stack-service"',
  'SECRET_KEY="stack-secret"',
  'MAILPIT_URL="http://127.0.0.1:54324"',
  `DB_URL="${DATABASE}"`,
].join("\n");

const jobs = loadWorkflowJobs(LOCAL_SUPABASE_WORKFLOW);

describe("WP9 (#2682): one gift through every surface is a required check", () => {
  it("runs on every merge group in a job that the required gate needs", () => {
    const job = jobs[JOURNEY_JOB];
    const gate = jobs[MAIL_GATE];
    assert.isDefined(job);
    assert.isDefined(job.steps);
    assert.isDefined(gate);

    expect(needsList(gate)).toContain(JOURNEY_JOB);
    expect(normalizeWorkflowExpression(ifExpression(job))).toBe(
      QUEUE_TEST_GUARD,
    );

    const journey = job.steps.find(({ name }) => name === JOURNEY_STEP);
    assert.isDefined(journey);
    expect(journey.run).toBe("node scripts/e2e/run-one-gift.mjs");
    expect(journey.env).toEqual({ CI: "1" });
    expect(journey.if).toBe(SETUP_AND_BROWSER_READY);
    expect(stepsWithTheWrongCondition(job.steps)).toEqual([]);
    expect(job["continue-on-error"]).toBeUndefined();
    expect(
      job.steps.filter((step) => step["continue-on-error"] !== undefined),
    ).toEqual([]);

    expect(runJobSteps(job.steps).outcomes.get(journey)).toBe("success");

    const failed = runJobSteps(job.steps, { failing: [journey] });
    expect(failed.result).toBe("failure");

    const outcomesByName = new Map(
      [...failed.outcomes].map(([step, outcome]) => [step.name, outcome]),
    );

    for (const name of RUNS_ONLY_AFTER_A_FAILURE) {
      expect(outcomesByName.get(name), name).toBe("success");
    }
  });

  it("gives the journey the stack's own keys, new secrets and no credential of the shell", () => {
    const shell = {
      ...process.env,
      ...planted,
      NODE_ENV: process.env.NODE_ENV,
      ONE_GIFT_DONOR_PORT: "4171",
      ONE_GIFT_CHROME: "1",
    };

    const env = oneGiftRunEnv(oneGiftEnvFromStatus(STATUS), shell);
    const received = startedWith({ NODE_ENV: "test", ...env });

    expect(plantedNames(received)).toEqual([]);
    expect(received).toMatchObject({
      NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE,
      SUPABASE_SERVICE_ROLE_KEY: "stack-service",
      ONE_GIFT_DB_URL: DATABASE,
      ONE_GIFT_DONOR_PORT: "4171",
      ONE_GIFT_CHROME: "1",
      STRIPE_SECRET_KEY: "",
    });

    const again = oneGiftRunEnv(oneGiftEnvFromStatus(STATUS), shell);

    for (const secret of [
      "ONE_GIFT_SEALING_KEY",
      "ONE_GIFT_WEBHOOK_SECRET",
      "ONE_GIFT_PAYLOAD_SECRET",
    ]) {
      expect(received[secret], secret).toMatch(/\w{32}/);
      expect(again[secret], secret).not.toBe(received[secret]);
    }
  });
});

describe("the journey's own configuration", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("runs this one file, once, against three production servers that send provider calls to the fakes", async () => {
    for (const [name, value] of Object.entries(
      oneGiftRunEnv(oneGiftEnvFromStatus(STATUS), {
        NODE_ENV: process.env.NODE_ENV,
        PATH: process.env.PATH,
      }),
    )) {
      vi.stubEnv(name, value);
    }

    vi.stubEnv("ONE_GIFT_REUSE_BUILDS", undefined);
    vi.stubEnv("ONE_GIFT_CHROME", "1");
    vi.resetModules();
    const { default: config } = await import("../../e2e/one-gift.config");

    expect(config.testMatch).toEqual(["one-gift.journey.ts"]);
    expect(config.retries).toBe(0);
    expect(config.use?.channel).toBe("chrome");
    expect(config.reporter).toContainEqual([
      "./helpers/one-gift/nothing-skipped.ts",
    ]);

    const servers = [config.webServer ?? []].flat();
    expect(servers).toHaveLength(3);

    for (const server of servers) {
      expect(server.command).toMatch(/ build && .*--import=.* start -- /);
      expect(server.reuseExistingServer).toBe(false);
      expect(server.env).toMatchObject({ E2E_AUTH_BYPASS: "false" });
    }
  });

  it("never lets a test leave itself out", () => {
    const journey = readFileSync(
      path.resolve("tests/e2e/one-gift.journey.ts"),
      "utf-8",
    );

    expect(journey).not.toMatch(/test\.(?:skip|fixme|fail|only)\b/);
  });
});

describe("the reporter that fails a run with a step left out", () => {
  const caseThat = (title: string, outcome: string, results: number) => ({
    title,
    outcome: () => outcome,
    results: Array.from({ length: results }, () => ({
      status: outcome === "skipped" ? "skipped" : "passed",
    })),
  });

  async function endOf(cases: ReturnType<typeof caseThat>[]) {
    vi.spyOn(console, "error").mockReturnValue();
    const reporter = new NothingSkipped();
    reporter.onBegin({}, { allTests: () => cases });

    return await reporter.onEnd({ status: "passed" });
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const all = Object.values(journeySteps).map((title) =>
    caseThat(title, "expected", 1),
  );

  const withoutRefund = all.filter(
    (step) => step.title !== journeySteps.refund,
  );

  it.each([
    ["a step filtered out before the reporter started", withoutRefund],
    [
      "a duplicate in place of the refund",
      [...withoutRefund, caseThat(journeySteps.claim, "expected", 1)],
    ],
    [
      "a retry",
      [...withoutRefund, caseThat(journeySteps.refund, "expected", 2)],
    ],
    [
      "a skipped step",
      [...withoutRefund, caseThat(journeySteps.refund, "skipped", 1)],
    ],
    [
      "a step that never ran",
      [...withoutRefund, caseThat(journeySteps.refund, "skipped", 0)],
    ],
    ["no step at all", []],
  ])("fails on %s", async (_label, cases) => {
    await expect(endOf(cases)).resolves.toEqual({ status: "failed" });
  });

  it("leaves a whole run as it is", async () => {
    expect(all).toHaveLength(11);
    await expect(endOf(all)).resolves.toEqual({
      status: "passed",
    });
  });
});
