import { expect, it } from "vitest";
import { loadWorkflowJobs } from "../helpers/workflow-yaml";
import { SETUP_READY } from "../helpers/local-supabase-steps";

it("runs the discovered suites in one blocking step on the fingerprinted stack", () => {
  const steps = loadWorkflowJobs(".github/workflows/local-supabase.yml")[
    "local-supabase"
  ]!.steps!;
  const index = steps.findIndex(
    (s) => s.run === "node scripts/github/run-local-stack-suites.mjs",
  );
  expect(index).toBeGreaterThan(
    steps.findIndex(
      (s) => s.name === "The replay fingerprints exactly as the stack does",
    ),
  );
  expect(steps[index]?.if).toBe(SETUP_READY);
  expect(steps[index]?.["continue-on-error"]).toBeUndefined();
  expect(
    steps.some((s) => s.run?.includes(".postgrest.acceptance.test.ts")),
  ).toBe(false);
});
