import { assert, describe, expect, it, test } from "vitest";

import { runJobSteps } from "../helpers/step-outcomes";
import {
  gateEnforcementProblems,
  loadWorkflowDocument,
  workflowJobs,
  loadWorkflowJobs,
  needsList,
} from "../helpers/workflow-yaml";

const jobs = loadWorkflowJobs(".github/workflows/ci-integration.yml");

const ids = [
  "migrate",
  "migrate-release",
  "migrate-program-1",
  "migrate-program-2",
  "migrate-program-3",
  "migrate-program-4",
  "migrate-program-5",
  "migrate-program-6",
];

const condition = `\${{ !cancelled() && steps.seed.outcome == 'success' }}`;

const rehearsalName =
  "Rehearse a seed-free production bootstrap and roll it back";

const seedCondition = `\${{ !cancelled() && (steps.bootstrap.outcome == 'success' || steps.bootstrap.outcome == 'failure') }}`;

test("requires every database job to succeed before e2e-smoke-gate can pass", () => {
  const gate = jobs["e2e-smoke-gate"];
  assert.isDefined(gate);
  expect(needsList(gate)).toEqual([...ids, "smoke", "test-e2e-smoke"]);
  expect(gateEnforcementProblems(gate, ids)).toEqual([]);
});

describe.each(ids)("%s", (id) => {
  it("builds and seeds its own database before proving anything", () => {
    const job = jobs[id];
    assert.isDefined(job, id);
    const migrateJob = jobs.migrate;
    assert.isDefined(migrateJob);
    assert.isDefined(migrateJob.steps);
    expect(job.needs).toBeUndefined();
    expect(job.strategy).toBeUndefined();
    expect(job["continue-on-error"]).toBeUndefined();
    expect(job.env).toEqual(migrateJob.env);
    expect(job.services).toEqual(migrateJob.services);
    const steps = job.steps;
    assert.isDefined(steps);
    const seed = steps.findIndex((step) => step.name === "Apply demo seed");
    expect(seed).toBeGreaterThan(0);
    const step1 = steps[seed];
    assert.isDefined(step1);
    expect(step1.id).toBe("seed");
    const rehearsals = steps.filter((step) => step.name === rehearsalName);
    expect(rehearsals).toHaveLength(id === "migrate-release" ? 1 : 0);
    expect(step1.if).toBe(rehearsals.length > 0 ? seedCondition : undefined);

    expect(
      steps
        .slice(0, seed + 1)
        .filter((step) => !rehearsals.includes(step))
        .map((step) => (step === step1 ? { ...step, if: undefined } : step)),
    ).toEqual(
      migrateJob.steps.slice(
        0,
        migrateJob.steps.findIndex((step) => step.id === "seed") + 1,
      ),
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

    for (const rehearsal of rehearsals) {
      expect(steps.indexOf(rehearsal)).toBe(seed - 1);
      expect(rehearsal.if).toBeUndefined();
      expect(rehearsal["continue-on-error"]).toBeUndefined();
      const run = runJobSteps(steps, { failing: [rehearsal] });
      expect(run.result).toBe("failure");
      expect(
        [step1, ...proofs].every((s) => run.outcomes.get(s) === "success"),
      ).toBe(true);
    }

    const setup = steps
      .slice(1, seed + 1)
      .filter((step) => !rehearsals.includes(step));

    for (const failed of setup) {
      const run = runJobSteps(steps, { failing: [failed] });
      expect(run.result).toBe("failure");
      expect(proofs.every((s) => run.outcomes.get(s) === "skipped")).toBe(true);
      expect(run.outcomes.get(step1)).toBe(
        failed === step1 ? "failure" : "skipped",
      );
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
    const rawJobs = loadWorkflowDocument(workflow).jobs;
    assert.isDefined(rawJobs);
    const rawJob = rawJobs[id];
    assert.isDefined(rawJob);
    const raw = rawJob.steps;
    assert.isDefined(raw);
    const rehearsal = id === "migrate-release" ? [rehearsalName] : [];
    expect(
      raw.slice(0, 4 + rehearsal.length).map((s) => s.uses ?? s.name),
    ).toEqual([
      "Reject fork pull requests",
      expect.stringMatching(/^actions\/checkout@/),
      action,
      ...rehearsal,
      "Apply demo seed",
    ]);
    const raw1 = raw[3 + rehearsal.length];
    assert.isDefined(raw1);
    expect(raw1.id).toBe("seed");
  },
);

test.each(["removed", "reordered"])(
  "rejects a %s setup step inside the composite",
  (change) => {
    const migrateJob = jobs.migrate;
    assert.isDefined(migrateJob?.steps);
    const migrateSteps = migrateJob.steps;

    const setup = migrateSteps
      .slice(
        2,
        migrateSteps.findIndex((s) => s.id === "seed"),
      )
      .map((step) => (step.run ? { ...step, shell: "bash" } : step));

    if (change === "removed") {
      setup.splice(0, 1);
    } else {
      const first = setup[0];
      const second = setup[1];
      assert.isDefined(first);
      assert.isDefined(second);
      setup[0] = second;
      setup[1] = first;
    }

    const mutated = {
      runs: { using: "composite", steps: setup },
    };

    expect(() =>
      workflowJobs(loadWorkflowDocument(workflow), workflow, mutated),
    ).toThrow(/setup.*order|setup.*steps/i);
  },
);
