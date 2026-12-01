import { describe, expect, it } from "vitest";

import {
  installsTheBrowser,
  localSupabaseJob,
  localSupabaseSteps,
  runsABrowserJourney,
  runsATest,
  STACK_AND_BROWSER_READY,
  STACK_STARTED,
} from "../helpers/local-supabase-steps";
import { runJobSteps, stepsWithOutcome } from "../helpers/step-outcomes";
import type { WorkflowStep } from "../helpers/workflow-yaml";

const steps = localSupabaseSteps();
const names = (list: readonly WorkflowStep[]) =>
  list.map((step) => step.name ?? step.uses ?? step.run);
const stack = steps.find((step) => step.id === "stack")!;
const browser = steps.find((step) => step.id === "chromium")!;
const tests = steps.filter(runsATest);
const journeys = tests.filter(runsABrowserJourney);
const proofs = tests.filter((step) => !runsABrowserJourney(step));
const comparison = steps.find((step) =>
  String(step.run ?? "").includes("schema-fingerprint.mjs compare"),
)!;
const failureOnly = steps.filter((step) => step.if === "failure()");

describe("Local Supabase Stack workflow: one run reports every failure (AL-2671)", () => {
  it("names the stack start, the browser install, the comparison, the proofs and the journeys", () => {
    expect(stack.name).toBe("Start the local Supabase stack");
    expect(installsTheBrowser(browser)).toBe(true);
    expect(comparison).toBeDefined();
    expect(proofs.length).toBeGreaterThan(0);
    expect(journeys.length).toBeGreaterThan(0);
    expect(failureOnly.length).toBeGreaterThan(0);
    for (const step of [browser, ...tests]) {
      expect(steps.indexOf(step), String(step.name)).toBeGreaterThan(
        steps.indexOf(stack),
      );
    }
    for (const step of journeys) {
      expect(steps.indexOf(step), String(step.name)).toBeGreaterThan(
        steps.indexOf(browser),
      );
    }
  });

  it("gives every test step and the browser install the one condition that runs it after an earlier failure", () => {
    expect(browser.if).toBe(STACK_STARTED);
    expect(
      tests
        .filter(
          (step) =>
            step.if !==
            (runsABrowserJourney(step)
              ? STACK_AND_BROWSER_READY
              : STACK_STARTED),
        )
        .map((step) => `${step.name}: ${JSON.stringify(step.if ?? null)}`),
    ).toEqual([]);
  });

  it("lets no step and not the job turn a failure green", () => {
    expect(localSupabaseJob()["continue-on-error"]).toBeUndefined();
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
    expect(names(stepsWithOutcome(run, "skipped")).sort()).toEqual(
      names(
        steps.filter(
          (step) =>
            step.if === "failure()" ||
            step.name === "Reject fork pull requests",
        ),
      ).sort(),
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

  it("skips every test step and the browser install when the stack did not start, and the job fails", () => {
    const run = runJobSteps(steps, { failing: [stack] });
    expect(run.result).toBe("failure");
    expect(
      names(
        [browser, ...tests].filter(
          (step) => run.outcomes.get(step) !== "skipped",
        ),
      ),
    ).toEqual([]);
  });

  it("skips every test step when a step before the stack fails", () => {
    const install = steps.find((step) => step.name === "Install dependencies")!;
    expect(steps.indexOf(install)).toBeLessThan(steps.indexOf(stack));
    const run = runJobSteps(steps, { failing: [install] });
    expect(run.result).toBe("failure");
    expect(run.outcomes.get(stack)).toBe("skipped");
    expect(
      names(
        [browser, ...tests].filter(
          (step) => run.outcomes.get(step) !== "skipped",
        ),
      ),
    ).toEqual([]);
  });

  it("skips only the browser journeys when the browser install fails, and the job fails", () => {
    const run = runJobSteps(steps, { failing: [browser] });
    expect(run.result).toBe("failure");
    expect(
      names(journeys.filter((step) => run.outcomes.get(step) !== "skipped")),
    ).toEqual([]);
    expect(
      names(proofs.filter((step) => run.outcomes.get(step) !== "success")),
    ).toEqual([]);
  });

  it("runs no test step in a cancelled job", () => {
    const run = runJobSteps(steps, { cancelled: true });
    expect(run.result).toBe("cancelled");
    expect(
      names(
        [browser, ...tests].filter(
          (step) => run.outcomes.get(step) !== "skipped",
        ),
      ),
    ).toEqual([]);
  });
});
