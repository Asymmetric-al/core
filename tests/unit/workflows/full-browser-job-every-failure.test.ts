import { describe, expect, it } from "vitest";

import { runJobSteps } from "../helpers/step-outcomes";
import {
  allSteps,
  loadWorkflowJobs,
  type WorkflowStep,
} from "../helpers/workflow-yaml";

const steps = allSteps(
  loadWorkflowJobs(".github/workflows/ci-integration.yml")["test-e2e"]!,
);
const names = (list: readonly WorkflowStep[]) => list.map((step) => step.name);
const browserSteps = steps.filter((step) =>
  /\bbun run test:e2e:/.test(String(step.run ?? "")),
);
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
  "Tenant address (missionary app)": ["missionary"],
  "Request scope (missionary app)": ["missionary"],
  "Request scope (donor app)": ["donor"],
  "Run Playwright CMS E2E": ["donor", "admin"],
  "Web Studio tenant (admin app)": ["donor", "admin"],
};

describe("the full browser job: one run reports every failure (AL-2671)", () => {
  it("gives every browser step the condition that runs it after an earlier failure, on the servers it drives", () => {
    expect(
      Object.fromEntries(browserSteps.map((step) => [step.name, step.if])),
    ).toEqual(
      Object.fromEntries(
        Object.entries(SERVERS).map(([name, servers]) => [
          name,
          answered(...servers),
        ]),
      ),
    );
  });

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

  it.each(["donor", "admin", "missionary"])(
    "skips exactly the browser steps that drive the %s server when it never answered, and the job fails",
    (server) => {
      const wait = steps.find((step) => step.id === `${server}-ready`)!;
      const run = runJobSteps(steps, { failing: [wait] });
      expect(run.result).toBe("failure");
      const skipped = names(
        browserSteps.filter((step) => run.outcomes.get(step) === "skipped"),
      );
      const driving = Object.entries(SERVERS)
        .filter(([, servers]) => servers.includes(server))
        .map(([name]) => name);
      expect(skipped).toEqual(expect.arrayContaining(driving));
      expect(
        skipped.filter(
          (name) => !driving.includes(String(name)) && server === "missionary",
        ),
      ).toEqual([]);
    },
  );

  it("runs no browser step in a cancelled job", () => {
    const run = runJobSteps(steps, { cancelled: true });
    expect(run.result).toBe("cancelled");
    expect(
      names(
        browserSteps.filter((step) => run.outcomes.get(step) !== "skipped"),
      ),
    ).toEqual([]);
  });
});
