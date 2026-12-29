import { readdirSync } from "node:fs";

import { expect, test } from "vitest";

import { DATABASE_JOBS } from "../helpers/migrate-jobs";
import {
  allSteps,
  effectiveStepEnv,
  loadWorkflowDocument,
} from "../helpers/workflow-yaml";

const LIMITS = {
  GIT_HTTP_LOW_SPEED_LIMIT: "1000000",
  GIT_HTTP_LOW_SPEED_TIME: "120",
};

const checkouts = readdirSync(".github/workflows")
  .filter((file) => file.endsWith(".yml") && file !== "release.yml")
  .flatMap((file) =>
    Object.entries(
      loadWorkflowDocument(`.github/workflows/${file}`).jobs ?? {},
    ).flatMap(([id, job]) =>
      allSteps(job)
        .filter(
          ({ uses, with: inputs }) =>
            uses?.startsWith("actions/checkout@") &&
            inputs?.["fetch-depth"] === 0,
        )
        .map(({ env }) => ({
          job: `${file} ${id}`,
          id,
          env: effectiveStepEnv(undefined, job.env, env),
        })),
    ),
  );

const pinned: readonly string[] = DATABASE_JOBS;

const free = checkouts.filter(({ id }) => !pinned.includes(id));

test("finds the full-history checkouts of the required checks", () => {
  expect(free.map(({ job }) => job)).toEqual(
    expect.arrayContaining([
      "ci.yml lint",
      "ci.yml affected-cms",
      "ci-integration.yml test-e2e",
      "api-contract.yml api-contract",
    ]),
  );
});

test.each(free)(
  "$job lets Git give up on a stalled download, so that the checkout tries again",
  ({ env }) => {
    expect(env).toMatchObject(LIMITS);
  },
);
