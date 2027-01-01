import { allSteps, loadWorkflowJobs } from "./workflow-yaml";
import type { WorkflowJob, WorkflowStep } from "./workflow-yaml";

export const LOCAL_SUPABASE_WORKFLOW = ".github/workflows/local-supabase.yml";

export const MAIL_GATE = "local-supabase-auth-mail-b";

export const JOURNEY_JOB = "local-supabase-journey";

export const JOURNEY_STEP = "Follow one gift through the four surfaces";

const SPLIT_MAIL_JOBS = [
  "local-supabase-auth-mail-b-1",
  "local-supabase-auth-mail-b-2",
  "local-supabase-auth-mail-b-3",
  "local-supabase-auth-mail-b-4",
  "local-supabase-auth-mail-b-5",
];

export const MAIL_GATE_NEEDS = [...SPLIT_MAIL_JOBS, JOURNEY_JOB];

export const MAIL_JOBS = ["local-supabase-auth-mail-a", ...SPLIT_MAIL_JOBS];

export const SETUP_READY = `\${{ !cancelled() && steps.stack.outcome == 'success' && steps.psql.outcome == 'success' }}`;

export const SETUP_AND_BROWSER_READY = `\${{ !cancelled() && steps.stack.outcome == 'success' && steps.psql.outcome == 'success' && steps.chromium.outcome == 'success' }}`;

export const RUNS_ONLY_WHEN_NOTHING_FAILED = [
  "Install PostgreSQL client",
  "Replay every migration on plain Postgres, as the release job does",
  "The replay fingerprints exactly as the stack does",
];

export const RUNS_ONLY_AFTER_A_FAILURE = [
  "Show Auth logs on failure",
  "Upload artifact on failure",
];

export const BROWSER_INSTALL = "Install Playwright Chromium";

export const BROWSER_JOURNEYS = [
  "Run the auth email round trips",
  "Give as a guest with the switch on and Stripe.js stubbed at the network (AL-2681)",
  "Render the public pages from their live releases with the switch on (AL-2680)",
];

export function localSupabaseJob(): WorkflowJob | undefined {
  return loadWorkflowJobs(LOCAL_SUPABASE_WORKFLOW)["local-supabase"];
}

export function localSupabaseSteps(): WorkflowStep[] {
  const job = localSupabaseJob();

  if (!job) {
    throw new TypeError(
      "Cannot read properties of undefined (reading 'steps')",
    );
  }

  return allSteps(job);
}

export function expectedCondition(step: WorkflowStep): string | undefined {
  const name = step.name ?? "";

  if (RUNS_ONLY_WHEN_NOTHING_FAILED.includes(name)) {
    return undefined;
  }

  if (RUNS_ONLY_AFTER_A_FAILURE.includes(name)) {
    return "failure()";
  }

  if (name === JOURNEY_STEP || BROWSER_JOURNEYS.includes(name)) {
    return SETUP_AND_BROWSER_READY;
  }

  return SETUP_READY;
}

export function stepsAfterTheStack(steps: readonly WorkflowStep[]) {
  const stack = steps.findIndex((step) => step.id === "stack");

  return stack === -1 ? [] : steps.slice(stack + 1);
}

export function stepsWithTheWrongCondition(
  steps: readonly WorkflowStep[],
): string[] {
  return stepsAfterTheStack(steps)
    .filter((step) => step.if !== expectedCondition(step))
    .map(
      (step) =>
        `${step.name ?? step.uses ?? step.run}: ${JSON.stringify(step.if ?? null)}`,
    );
}
