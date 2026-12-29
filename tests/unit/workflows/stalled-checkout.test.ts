import { expect, test } from "vitest";

import { loadWorkflowDocument } from "../helpers/workflow-yaml";

test.each([
  ["ci-integration.yml", "test-e2e"],
  ["ci-integration.yml", "test-e2e-cms"],
  ["ci.yml", "affected-cms"],
])(
  "%s %s lets Git give up on a stalled download, so that the checkout tries again",
  (file, id) => {
    const { jobs } = loadWorkflowDocument(`.github/workflows/${file}`);

    expect(jobs?.[id]?.env).toMatchObject({
      GIT_HTTP_LOW_SPEED_LIMIT: "1000000",
      GIT_HTTP_LOW_SPEED_TIME: "60",
    });
  },
);
