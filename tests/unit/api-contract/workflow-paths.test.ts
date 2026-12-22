import { assert, describe, expect, it } from "vitest";

import { isObject } from "../helpers/workflow-values";
import {
  QUEUE_TEST_GUARD,
  ifExpression,
  loadWorkflowDocument,
  normalizeWorkflowExpression,
} from "../helpers/workflow-yaml";

const WORKFLOW = ".github/workflows/api-contract.yml";
const JOB = "api-contract";

const workflow = loadWorkflowDocument(WORKFLOW);
const triggers = workflow.on;

describe("api-contract, a required check on develop, reports on every pull request and in the merge queue", () => {
  it("runs on every pull request: the pull_request trigger has no filter", () => {
    assert(isObject(triggers));
    expect(Object.keys(triggers)).toContain("pull_request");

    assert("pull_request" in triggers);
    const filters = Object.keys(triggers.pull_request ?? {});

    expect(
      filters,
      `${WORKFLOW} on.pull_request filters by ${filters.join(", ")}; GitHub never reports a required check on the pull requests a branch, path or activity-type filter skips, so they wait forever`,
    ).toEqual([]);
  });

  it("runs in the merge queue", () => {
    assert(isObject(triggers));
    expect(
      Object.keys(triggers),
      `${WORKFLOW} has no merge_group trigger, so a merge queue entry waits for a required check that never runs`,
    ).toContain("merge_group");
  });

  it("fails fork pull requests instead of skipping them: only same-repository pull requests wait for the merge queue", () => {
    const job = workflow.jobs?.[JOB];
    assert(job, `${WORKFLOW} has no ${JOB} job`);
    expect(
      normalizeWorkflowExpression(ifExpression(job)),
      `${WORKFLOW} jobs.${JOB} has another if; GitHub counts a job its own if skips as a passing required check, so a fork pull request would pass instead of failing at "Reject fork pull requests"`,
    ).toBe(QUEUE_TEST_GUARD);
  });
});
