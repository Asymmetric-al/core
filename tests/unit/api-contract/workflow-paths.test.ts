import { readFileSync } from "node:fs";

import { assert, describe, expect, it, test } from "vitest";

import { isObject } from "../helpers/workflow-values";
import {
  QUEUE_TEST_GUARD,
  allSteps,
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

test("reserves the port PostgREST listens on before any other step downloads (AL-3537)", () => {
  const job = workflow.jobs?.[JOB];
  assert(job, `${WORKFLOW} has no ${JOB} job`);
  const steps = allSteps(job);

  const port = /API_CONTRACT_REST_PORT \|\| ([\d_]+)/
    .exec(readFileSync("scripts/api-contract/stack.mjs", "utf-8"))?.[1]
    ?.replaceAll("_", "");

  assert(port, "stack.mjs names no default PostgREST port");
  expect(JSON.stringify(workflow)).not.toContain("API_CONTRACT_REST_PORT");

  const at = steps.findIndex(
    (step) =>
      step.run?.trim() ===
      `sudo sysctl -w net.ipv4.ip_local_reserved_ports=${port}`,
  );

  expect(steps[at]?.if).toBeUndefined();
  expect(steps.slice(0, Math.max(at, 0)).map((step) => step.name)).toEqual([
    "Reject fork pull requests",
  ]);
});
