import { describe, expect, it, test } from "vitest";

import { runJobSteps } from "../helpers/step-outcomes";
import {
  gateEnforcementProblems,
  loadWorkflowDocument,
  workflowJobs,
  loadWorkflowJobs,
  needsList,
} from "../helpers/workflow-yaml";
import type { WorkflowStep } from "../helpers/workflow-yaml";

const jobs = loadWorkflowJobs(".github/workflows/ci-integration.yml");

const ids = [
  "migrate",
  "migrate-release",
  "migrate-program-2670-2674",
  "migrate-program-2675-2679",
  "migrate-program-2680-2689",
];

const condition = `\${{ !cancelled() && steps.seed.outcome == 'success' }}`;

test("requires every database job to succeed before e2e-smoke-gate can pass", () => {
  const gate = jobs["e2e-smoke-gate"]!;
  expect(needsList(gate)).toEqual([...ids, "smoke", "test-e2e-smoke"]);
  expect(gateEnforcementProblems(gate, ids)).toEqual([]);
});

describe.each(ids)("%s", (id) => {
  it("builds and seeds its own database before proving anything", () => {
    const job = jobs[id]!;
    expect(job, id).toBeDefined();
    expect(job.needs).toBeUndefined();
    expect(job.strategy).toBeUndefined();
    expect(job["continue-on-error"]).toBeUndefined();
    expect(job.env).toEqual(jobs.migrate!.env);
    expect(job.services).toEqual(jobs.migrate!.services);
    const steps = job.steps!;
    const seed = steps.findIndex((step) => step.name === "Apply demo seed");
    expect(seed).toBeGreaterThan(0);
    expect(steps[seed]!.id).toBe("seed");
    expect(steps.slice(0, seed + 1)).toEqual(
      jobs.migrate!.steps!.slice(0, seed + 1),
    );
    const proofs = steps.slice(seed + 1);
    expect(proofs.length).toBeGreaterThan(0);

    for (const proof of proofs) {
      expect(proof.if).toBe(condition);
      expect(proof["continue-on-error"]).toBeUndefined();
    }

    expect(runJobSteps(steps).result).toBe("success");

    for (const failed of proofs) {
      const run = runJobSteps(steps, { failing: [failed] });
      expect(run.result).toBe("failure");
      expect(proofs.map((s) => run.outcomes.get(s))).toEqual(
        proofs.map((s) => (s === failed ? "failure" : "success")),
      );
    }

    for (const failed of steps.slice(1, seed + 1)) {
      const run = runJobSteps(steps, { failing: [failed] });
      expect(run.result).toBe("failure");
      expect(proofs.every((s) => run.outcomes.get(s) === "skipped")).toBe(true);
    }

    const cancelled = runJobSteps(steps, { cancelled: true });
    expect(cancelled.result).toBe("cancelled");
    expect(proofs.every((s) => cancelled.outcomes.get(s) === "skipped")).toBe(
      true,
    );
  });
});

const action = "./.github/actions/setup-migration-database";
const workflow = ".github/workflows/ci-integration.yml";

test.each(ids)(
  "%s keeps fork rejection, checkout and seed around the shared setup",
  (id) => {
    const raw = loadWorkflowDocument(workflow).jobs![id]!.steps!;
    expect(raw.slice(0, 4).map((s) => s.uses ?? s.name)).toEqual([
      "Reject fork pull requests",
      expect.stringMatching(/^actions\/checkout@/),
      action,
      "Apply demo seed",
    ]);
    expect(raw[3]!.id).toBe("seed");
  },
);

test.each(["removed", "reordered"])(
  "rejects a %s setup step inside the composite",
  (change) => {
    const setup = jobs
      .migrate!.steps!.slice(
        2,
        jobs.migrate!.steps!.findIndex((s) => s.id === "seed"),
      )
      .map((step) => (step.run ? { ...step, shell: "bash" } : step));

    if (change === "removed") {
      setup.splice(0, 1);
    } else {
      [setup[0], setup[1]] = [setup[1]!, setup[0]!];
    }

    const mutated = {
      runs: { using: "composite", steps: setup as WorkflowStep[] },
    };

    expect(() =>
      workflowJobs(loadWorkflowDocument(workflow), workflow, mutated),
    ).toThrow(/setup.*order|setup.*steps/i);
  },
);
