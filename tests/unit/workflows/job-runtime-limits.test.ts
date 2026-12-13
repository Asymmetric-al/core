import { expect, it } from "vitest";
import { loadWorkflowDocument } from "../helpers/workflow-yaml";

const budgets = {
  ci: {
    "compilation-plan": 5,
    format: 15,
    integrity: 10,
    typecheck: 15,
    "ci-gate": 5,
  },
  "release-source": { "release-source-gate": 5 },
  "configure-resend-production-webhook": { configure: 15 },
  "sync-vercel-production-env": { sync: 15 },
};

for (const [workflow, jobs] of Object.entries(budgets)) {
  it(`bounds ${workflow} jobs with room for observed runtimes`, () => {
    const document = loadWorkflowDocument(`.github/workflows/${workflow}.yml`);

    for (const [id, budget] of Object.entries(jobs)) {
      expect(document.jobs?.[id]?.["timeout-minutes"], id).toBe(budget);
    }
  });
}
