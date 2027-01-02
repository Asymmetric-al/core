import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  JOURNEY_JOB,
  MAIL_GATE,
  MAIL_GATE_NEEDS,
  MAIL_JOBS,
} from "../helpers/local-supabase-steps";
import {
  LOCAL_SUPABASE_WORKFLOW,
  localSupabaseStarts,
  matchesPathPattern,
  pullRequestStarts,
  workflowTriggers,
} from "../helpers/local-supabase-trigger";
import {
  QUEUE_GATE_IF,
  QUEUE_TEST_GUARD,
  ifExpression,
  loadWorkflowDocument,
  loadWorkflowJobs,
  needsList,
  normalizeWorkflowExpression,
} from "../helpers/workflow-yaml";

const API_CONTRACT_WORKFLOW = ".github/workflows/api-contract.yml";

const LOCAL_STACK_JOBS = ["local-supabase", ...MAIL_JOBS, JOURNEY_JOB];

const PULL_REQUEST_FILTERS = [
  "paths",
  "paths-ignore",
  "branches",
  "branches-ignore",
  "types",
];

const pullRequestTriggerSchema = z.record(
  z.string(),
  z.union([z.string(), z.boolean(), z.array(z.string()), z.null()]),
);

const concurrencyDocSchema = z.object({
  concurrency: z
    .object({
      group: z.string(),
      "cancel-in-progress": z.union([z.string(), z.boolean()]).optional(),
    })
    .optional(),
});

function expectEveryPullRequestAndQueue(workflow: string) {
  const triggers = workflowTriggers(workflow);
  expect(Object.keys(triggers).sort(), workflow).toEqual([
    "merge_group",
    "pull_request",
    "workflow_dispatch",
  ]);

  const pullRequest = pullRequestTriggerSchema.parse(
    triggers.pull_request ?? {},
  );

  for (const filter of PULL_REQUEST_FILTERS) {
    expect(
      pullRequest,
      `${workflow} pull_request.${filter}`,
    ).not.toHaveProperty(filter);
  }

  expect(triggers.merge_group, workflow).toEqual({
    types: ["checks_requested"],
  });

  return triggers;
}

describe("AL-2671 lane A3: the local-stack suites report on every pull request and run in the merge queue, not again on the push to develop (AL-3537)", () => {
  it("starts the Local Supabase Stack workflow on every pull request with no path or branch filter, in the merge group and on request, and on no push", () => {
    const triggers = expectEveryPullRequestAndQueue(LOCAL_SUPABASE_WORKFLOW);
    expect(triggers, LOCAL_SUPABASE_WORKFLOW).not.toHaveProperty("push");
  });

  it("starts the API contract workflow the same way", () => {
    const triggers = expectEveryPullRequestAndQueue(API_CONTRACT_WORKFLOW);
    expect(triggers, API_CONTRACT_WORKFLOW).not.toHaveProperty("push");
  });

  it.each([
    "README.md",
    "apps/donor/app/(public)/page.tsx",
    "packages/ui/src/button.tsx",
    "supabase/migrations/20270201010000_any.sql",
  ])("starts the local stack when %s alone changes", (file) => {
    expect(localSupabaseStarts(file)).toBe(true);
  });

  it("cancels an older run only on a pull request, so each merge group and requested run goes to the end", () => {
    for (const workflow of [LOCAL_SUPABASE_WORKFLOW, API_CONTRACT_WORKFLOW]) {
      const document = concurrencyDocSchema.parse(
        loadWorkflowDocument(workflow),
      );

      expect(document.concurrency?.["cancel-in-progress"], workflow).toBe(
        `\${{ github.event_name == 'pull_request' }}`,
      );
    }
  });

  it("gives non-PR local-stack runs a unique group and keeps PR supersession", () => {
    const { concurrency } = concurrencyDocSchema.parse(
      loadWorkflowDocument(LOCAL_SUPABASE_WORKFLOW),
    );

    expect(concurrency?.group).toBe(
      `local-supabase-\${{ github.event.pull_request.number && format('pr-{0}', github.event.pull_request.number) || format('run-{0}', github.run_id) }}`,
    );
  });

  it("keeps the local-stack jobs, the gate over two of them and the API contract job as checks named by their job ids that only the queue rule can skip", () => {
    const localJobs = loadWorkflowJobs(LOCAL_SUPABASE_WORKFLOW);
    expect(Object.keys(localJobs).sort()).toEqual(
      [...LOCAL_STACK_JOBS, MAIL_GATE].sort(),
    );
    const apiJobs = loadWorkflowJobs(API_CONTRACT_WORKFLOW);

    for (const [id, job] of [
      ...Object.entries(localJobs),
      ["api-contract", apiJobs["api-contract"]] as const,
    ]) {
      assert(job, id);

      const gate = id === MAIL_GATE;

      expect(normalizeWorkflowExpression(ifExpression(job)), id).toBe(
        gate ? QUEUE_GATE_IF : QUEUE_TEST_GUARD,
      );
      expect(needsList(job), id).toEqual(gate ? MAIL_GATE_NEEDS : []);

      for (const key of ["continue-on-error", "name"]) {
        expect(job, `${id}.${key}`).not.toHaveProperty(key);
      }
    }
  });

  it("matches a path pattern the way GitHub's filter does", () => {
    expect(
      matchesPathPattern("packages/auth/**", "packages/auth/constants.ts"),
    ).toBe(true);
    expect(matchesPathPattern("apps/*/proxy.ts", "apps/admin/proxy.ts")).toBe(
      true,
    );
    expect(matchesPathPattern("apps/*/proxy.ts", "apps/admin/x/proxy.ts")).toBe(
      false,
    );
    expect(
      matchesPathPattern(
        "tests/e2e/helpers/totp.ts",
        "tests/e2e/helpers/totp.tsx",
      ),
    ).toBe(false);
  });

  it("reads a pull request trigger the way GitHub does: a listed path starts it, a later negation or a paths-ignore entry stops it, no filter starts it for every file, and no pull_request trigger never starts it", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "pull-request-trigger-"));

    const write = (name: string, trigger: string) => {
      const file = path.join(dir, name);
      writeFileSync(
        file,
        `on:\n${trigger}jobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n      - run: "true"\n`,
      );

      return file;
    };

    try {
      const filtered = write(
        "filtered.yml",
        '  pull_request:\n    paths:\n      - packages/api/**\n      - "!packages/api/src/generated/**"\n',
      );

      expect(pullRequestStarts(filtered, "packages/api/src/a.ts")).toBe(true);
      expect(
        pullRequestStarts(filtered, "packages/api/src/generated/b.ts"),
      ).toBe(false);
      expect(pullRequestStarts(filtered, "README.md")).toBe(false);

      const ignored = write(
        "ignored.yml",
        "  pull_request:\n    paths-ignore:\n      - docs/**\n",
      );

      expect(pullRequestStarts(ignored, "docs/ci.md")).toBe(false);
      expect(pullRequestStarts(ignored, "README.md")).toBe(true);
      const open = write("open.yml", "  pull_request:\n");
      expect(pullRequestStarts(open, "anything/at/all.ts")).toBe(true);

      const pushOnly = write(
        "push-only.yml",
        "  push:\n    branches: [develop]\n",
      );

      expect(pullRequestStarts(pushOnly, "README.md")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
