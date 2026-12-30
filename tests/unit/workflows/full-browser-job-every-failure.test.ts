import { assert, describe, expect, it } from "vitest";

import { runJobSteps } from "../helpers/step-outcomes";
import { allSteps, loadWorkflowJobs } from "../helpers/workflow-yaml";
import type { WorkflowStep } from "../helpers/workflow-yaml";

const jobs = loadWorkflowJobs(".github/workflows/ci-integration.yml");
const testE2eJob = jobs["test-e2e"];

if (!testE2eJob) {
  throw new Error(
    "Missing test-e2e job in .github/workflows/ci-integration.yml",
  );
}

const steps = allSteps(testE2eJob);

const names = (list: readonly WorkflowStep[]) => list.map((step) => step.name);

const named = (name: string) => {
  const found = steps.find((step) => step.name === name);

  if (!found) {
    throw new Error(`Missing step "${name}"`);
  }

  return found;
};

const answered = (...servers: string[]) =>
  `\${{ !cancelled() && ${servers
    .map((server) => `steps.${server}-ready.outcome == 'success'`)
    .join(" && ")} }}`;

const SERVERS = {
  "Demo auth preflight": ["donor", "admin"],
  "Run Playwright production gate": ["donor", "admin"],
  "Boneyard smoke (admin app)": ["admin"],
  "Tenant address (admin app)": ["admin"],
  "Request scope (admin app)": ["admin"],
  "Support inbox move (admin app)": ["admin"],
  "Boneyard smoke (missionary app)": ["missionary"],
  "Donor and missionary layout stability": ["donor", "missionary"],
  "Tenant address (missionary app)": ["missionary"],
  "Request scope (missionary app)": ["missionary"],
  "Request scope (donor app)": ["donor"],
} satisfies Record<string, string[]>;

const SETUP_AND_TEARDOWN = {
  "Start donor app": null,
  "Wait for donor health endpoint": null,
  "Start admin app": null,
  "Wait for admin health endpoint": null,
  "Start missionary app": `\${{ !cancelled() && steps.chromium.outcome == 'success' }}`,
  "Wait for missionary health endpoint": `\${{ !cancelled() && steps.missionary-start.outcome == 'success' }}`,
  "Show dev server logs on failure": `\${{ failure() || cancelled() }}`,
  "Upload artifact on failure": `\${{ failure() || cancelled() }}`,
  "Upload dev server logs on failure": `\${{ failure() || cancelled() }}`,
} satisfies Record<string, string | null>;

const SERVER_MAP = new Map<string, readonly string[]>(Object.entries(SERVERS));

const SETUP_AND_TEARDOWN_MAP = new Map<string, string | null>(
  Object.entries(SETUP_AND_TEARDOWN),
);

const browser = steps.find((step) => step.id === "chromium");
const after = browser ? steps.slice(steps.indexOf(browser) + 1) : [];
const browserSteps = steps.filter((step) => SERVER_MAP.has(step.name ?? ""));

const expected = (step: WorkflowStep): string | null | undefined => {
  const name = step.name ?? "";
  const requiredServers = SERVER_MAP.get(name);

  if (requiredServers !== undefined) {
    return answered(...requiredServers);
  }

  return SETUP_AND_TEARDOWN_MAP.get(name);
};

const wrong = (list: readonly WorkflowStep[]) =>
  list.flatMap((step) =>
    (step.if ?? null) === expected(step)
      ? []
      : [`${step.name}: ${JSON.stringify(step.if ?? null)}`],
  );

const notSkipped = (
  run: ReturnType<typeof runJobSteps>,
  list: readonly WorkflowStep[],
) => names(list.filter((step) => run.outcomes.get(step) !== "skipped"));

describe("the full browser job: one run reports every failure (AL-2671)", () => {
  it("names the browser install as the last common setup step, with every listed step after it", () => {
    expect(browser?.name).toBe("Install Playwright Chromium");

    for (const name of [
      ...Object.keys(SERVERS),
      ...Object.keys(SETUP_AND_TEARDOWN),
    ]) {
      expect(names(after), name).toContain(name);
    }

    expect(named("Start missionary app").id).toBe("missionary-start");
  });

  it("gives every step after the browser install its condition: a browser step on the servers it drives, a listed setup or teardown step its own, and no step is unlisted", () => {
    expect(after.length).toBeGreaterThan(0);
    expect(wrong(after)).toEqual([]);
  });

  it.each([
    "bun run test:e2e:something",
    "bun run test:a11y",
    "bun run test:e2e",
    "bunx playwright test tests/e2e/x.spec.ts",
  ])(
    "fails on a new step that is not listed, however it is spelled: %s",
    (run) => {
      expect(wrong([...after, { name: "A new browser step", run }])).toEqual([
        "A new browser step: null",
      ]);
    },
  );

  it("lets no step turn a failure green", () => {
    expect(
      names(steps.filter((step) => step["continue-on-error"] !== undefined)),
    ).toEqual([]);
    expect(
      names(
        browserSteps.filter((step) =>
          /\|\||;\s*true\b|\bset \+e\b/.test(String(step.run)),
        ),
      ),
    ).toEqual([]);
  });

  it("passes when every step passes and runs every browser step", () => {
    const run = runJobSteps(steps);
    expect(run.result).toBe("success");
    expect(
      names(
        browserSteps.filter((step) => run.outcomes.get(step) !== "success"),
      ),
    ).toEqual([]);
  });

  it("runs every other browser step when one browser step fails, and the job fails", () => {
    for (const failed of browserSteps) {
      const run = runJobSteps(steps, { failing: [failed] });
      expect(run.result, String(failed.name)).toBe("failure");
      expect(
        names(
          browserSteps.filter((step) => run.outcomes.get(step) === "skipped"),
        ),
        `skipped after ${failed.name} failed`,
      ).toEqual([]);
    }
  });

  it.each([
    "Apply Payload migrations",
    "Apply demo seed",
    "Seed CMS fixtures (loopback)",
    "Install Playwright Chromium",
  ])(
    'runs no browser step and starts no missionary app when the setup step "%s" fails',
    (name) => {
      const run = runJobSteps(steps, { failing: [named(name)] });
      expect(run.result).toBe("failure");
      expect(
        notSkipped(run, [
          ...browserSteps,
          named("Start missionary app"),
          named("Wait for missionary health endpoint"),
        ]),
      ).toEqual([]);
    },
  );

  it("does not wait for a missionary app that failed to start, and runs no missionary browser step", () => {
    const run = runJobSteps(steps, {
      failing: [named("Start missionary app")],
    });

    expect(run.result).toBe("failure");
    expect(
      notSkipped(run, [
        named("Wait for missionary health endpoint"),
        ...browserSteps.filter(
          (step) =>
            SERVER_MAP.get(step.name ?? "")?.includes("missionary") === true,
        ),
      ]),
    ).toEqual([]);
  });

  it("still starts the missionary app after an earlier browser step failed", () => {
    const run = runJobSteps(steps, {
      failing: [named("Run Playwright production gate")],
    });

    expect(run.outcomes.get(named("Start missionary app"))).toBe("success");
    expect(run.outcomes.get(named("Wait for missionary health endpoint"))).toBe(
      "success",
    );
  });

  it.each(["donor", "admin", "missionary"])(
    "skips the browser steps that drive the %s server when it never answered, and the job fails",
    (server) => {
      const wait = steps.find((step) => step.id === `${server}-ready`);
      assert.isDefined(wait);
      const run = runJobSteps(steps, { failing: [wait] });
      expect(run.result).toBe("failure");
      expect(
        notSkipped(
          run,
          browserSteps.filter(
            (step) =>
              SERVER_MAP.get(step.name ?? "")?.includes(server) === true,
          ),
        ),
      ).toEqual([]);
    },
  );

  it("runs no browser step in a cancelled job", () => {
    const run = runJobSteps(steps, { cancelled: true });
    expect(run.result).toBe("cancelled");
    expect(notSkipped(run, browserSteps)).toEqual([]);
  });
});

describe.each([
  {
    id: "test-e2e-cms",
    servers: ["donor", "admin"],
    browserChecks: ["Run Playwright CMS E2E", "Web Studio tenant (admin app)"],
  },
  {
    id: "test-e2e-data-tools",
    servers: ["admin"],
    browserChecks: [
      "Data Tools shell (admin app)",
      "People import (admin app)",
    ],
  },
])("$id reports both failures and preserves evidence", (split) => {
  it("runs both checks after setup and collects evidence on failure or cancellation", () => {
    const job = jobs[split.id];
    assert.isDefined(job);
    const all = allSteps(job);
    const install = all.findIndex((step) => step.id === "chromium");
    expect(install).toBeGreaterThan(0);
    const afterInstall = all.slice(install + 1);
    expect(names(afterInstall)).toEqual([
      ...split.servers.flatMap((server) => [
        `Start ${server} app`,
        `Wait for ${server} health endpoint`,
      ]),
      ...split.browserChecks,
      "Show dev server logs on failure",
      "Upload the report and server logs on failure",
    ]);
    const checks = afterInstall.slice(-4, -2);
    const evidence = afterInstall.slice(-2);
    expect(
      names(all.filter((step) => step["continue-on-error"] !== undefined)),
    ).toEqual([]);

    for (const check of checks) {
      expect(check.if).toBe(answered(...split.servers));
      expect(check.run).not.toMatch(/\|\||;\s*true\b|\bset \+e\b/);
    }

    const passed = runJobSteps(all);
    expect(passed.result).toBe("success");
    expect(notSkipped(passed, checks)).toEqual(names(checks));
    expect(notSkipped(passed, evidence)).toEqual([]);

    for (const failed of all.slice(0, -evidence.length)) {
      const run = runJobSteps(all, { failing: [failed] });
      expect(run.result, String(failed.name ?? failed.uses)).toBe("failure");
      expect(notSkipped(run, checks)).toEqual(
        checks.includes(failed) ? names(checks) : [],
      );
      expect(notSkipped(run, evidence)).toEqual(names(evidence));
    }

    const cancelled = runJobSteps(all, { cancelled: true });
    expect(cancelled.result).toBe("cancelled");
    expect(notSkipped(cancelled, checks)).toEqual([]);
    expect(notSkipped(cancelled, evidence)).toEqual(names(evidence));
  });
});
