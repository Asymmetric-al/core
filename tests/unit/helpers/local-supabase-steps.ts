import {
  allSteps,
  loadWorkflowJobs,
  type WorkflowJob,
  type WorkflowStep,
} from "./workflow-yaml";

export const LOCAL_SUPABASE_WORKFLOW = ".github/workflows/local-supabase.yml";

export const STACK_STARTED =
  "${{ !cancelled() && steps.stack.outcome == 'success' }}";

export const STACK_AND_BROWSER_READY =
  "${{ !cancelled() && steps.stack.outcome == 'success' && steps.chromium.outcome == 'success' }}";

export function localSupabaseJob(): WorkflowJob {
  return loadWorkflowJobs(LOCAL_SUPABASE_WORKFLOW)["local-supabase"]!;
}

export function localSupabaseSteps(): WorkflowStep[] {
  return allSteps(localSupabaseJob());
}

const runText = (step: WorkflowStep) => String(step.run ?? "");

export const runsABrowserJourney = (step: WorkflowStep) =>
  /\bbun run test:e2e:/.test(runText(step));

export const runsATest = (step: WorkflowStep) =>
  /\bbunx vitest run\b|\bbun run test:e2e:|\bnode scripts\/e2e\/run-[\w-]+\.mjs\b/.test(
    runText(step),
  );

export const installsTheBrowser = (step: WorkflowStep) =>
  /\bplaywright install\b/.test(runText(step));
