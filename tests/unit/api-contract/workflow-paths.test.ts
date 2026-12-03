import { describe, expect, it } from "vitest";

import { loadWorkflowDocument } from "../helpers/workflow-yaml";

const WORKFLOW = ".github/workflows/api-contract.yml";
const PATH_FILTERS = ["paths", "paths-ignore"];

const triggers = loadWorkflowDocument(WORKFLOW).on as Record<string, unknown>;

describe("api-contract, a required check on develop, reports on every pull request and in the merge queue", () => {
  it("runs on every pull request: the pull_request trigger has no path filter", () => {
    expect(Object.keys(triggers)).toContain("pull_request");
    const filters = Object.keys(
      (triggers.pull_request ?? {}) as Record<string, unknown>,
    ).filter((key) => PATH_FILTERS.includes(key));
    expect(
      filters,
      `${WORKFLOW} on.pull_request filters by path; GitHub never reports a required check on the pull requests it skips, so they wait forever`,
    ).toEqual([]);
  });

  it("runs in the merge queue", () => {
    expect(
      Object.keys(triggers),
      `${WORKFLOW} has no merge_group trigger, so a merge queue entry waits for a required check that never runs`,
    ).toContain("merge_group");
  });
});
