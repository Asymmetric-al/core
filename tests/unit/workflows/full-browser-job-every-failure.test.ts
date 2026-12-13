import { describe, expect, it } from "vitest";

import { runJobSteps } from "../helpers/step-outcomes";
import { allSteps, loadWorkflowJobs } from "../helpers/workflow-yaml";
import type { WorkflowStep } from "../helpers/workflow-yaml";

const steps = allSteps(
  loadWorkflowJobs(".github/workflows/ci-integration.yml")["test-e2e"]!,
);

const names = (list: readonly WorkflowStep[]) => list.map((step) => step.name);
const named = (name: string) => steps.find((step) => step.name === name)!;

const answered = (...servers: string[]) =>
  `\${{ !cancelled() && ${servers
    .map((server) => `steps.${server}-ready.outcome == 'success'`)
    .join(" && ")} }}`;

const SERVERS: Record<string, string[]> = {
  "Demo auth preflight": ["donor", "admin"],
  "Run Playwright production gate": ["donor", "admin"],
  "Boneyard smoke (admin app)": ["admin"],
  "Tenant address (admin app)": ["admin"],
  "Request scope (admin app)": ["admin"],
  "Boneyard smoke (missionary app)": ["missionary"],
  "Donor and missionary layout stability": ["donor", "missionary"],
  "Tenant address (missionary app)": ["missionary"],
  "Request scope (missionary app)": ["missionary"],
  "Request scope (donor app)": ["donor"],
  "Run Playwright CMS E2E": ["donor", "admin"],
  "Web Studio tenant (admin app)": ["donor", "admin"],
};

const SETUP_AND_TEARDOWN: Record<string, string | null> = {
  "Start donor app": null,
  "Wait for donor health endpoint": null,
  "Start admin app": null,
  "Wait for admin health endpoint": null,
  "Start missionary app":
    "${{ !cancelled() && steps.chromium.outcome == 'success' }}",
  "Wait for missionary health endpoint":
    "${{ !cancelled() && steps.missionary-start.outcome == 'success' }}",
  "Show dev server logs on failure": "${{ failure() || cancelled() }}",
  "Upload artifact on failure": "${{ failure() || cancelled() }}",
  "Upload dev server logs on failure": "${{ failure() || cancelled() }}",
};

const browser = steps.find((step) => step.id === "chromium")!;
const after = browser ? steps.slice(steps.indexOf(browser) + 1) : [];
const browserSteps = steps.filter((step) => String(step.name) in SERVERS);

const expected = (step: WorkflowStep): string | null | undefined => {
  const name = String(step.name ?? "");

  if (name in SERVERS) {
    return answered(...SERVERS[name]!);
  }

  return name in SETUP_AND_TEARDOWN ? SETUP_AND_TEARDOWN[name] : undefined;
};

const wrong = (list: readonly WorkflowStep[]) =>
  list
    .filter((step) => (step.if ?? null) !== expected(step))
    .map((step) => `${step.name}: ${JSON.stringify(step.if ?? null)}`);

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
        ...browserSteps.filter((step) =>
          SERVERS[String(step.name)]!.includes("missionary"),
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
      const wait = steps.find((step) => step.id === `${server}-ready`)!;
      const run = runJobSteps(steps, { failing: [wait] });
      expect(run.result).toBe("failure");
      expect(
        notSkipped(
          run,
          browserSteps.filter((step) =>
            SERVERS[String(step.name)]!.includes(server),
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
