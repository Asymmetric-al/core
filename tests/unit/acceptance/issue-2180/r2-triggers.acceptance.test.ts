/**
 * #2180 R2 (trigger allowlist on reachable workflows and their callers):
 * done criterion 4. Hosted-CI amendment keeps these negative fixtures
 * explicitly self-hosted instead of depending on real CI using local runners.
 */
import { describe, expect, it } from "vitest";

import {
  PROXMOX,
  expectProblem,
  guard,
  matching,
  mutated,
  realTree,
  runsOnJob,
  treeWith,
  workflow,
} from "./guard-harness";

/** §1.1 R2's named triggers plus one other unmodelled event (`release`). */
const BANNED = {
  pull_request_target: "",
  workflow_run: "\n    workflows: [CI]\n    types: [completed]",
  issue_comment: "\n    types: [created]",
  pull_request_review: "\n    types: [submitted]",
  pull_request_review_comment: "\n    types: [created]",
  workflow_call: "",
  schedule: '\n    - cron: "0 3 * * *"',
  repository_dispatch: "",
  release: "\n    types: [published]",
};

const block = (t: string, details: string) => `\n  ${t}:${details}`;
const reachable = (on: string) => workflow(on, runsOnJob(PROXMOX));

const caller = (on: string) =>
  workflow(on, "    uses: ./.github/workflows/runner-probe.yml", "call");

describe("#2180 criterion 4: R2 rejects unmodelled triggers, naming them", () => {
  describe.each(Object.entries(BANNED))("%s", (trigger, details) => {
    it.each(["ci.yml", "ci-integration.yml"])(
      "added to %s with reintroduced local reach",
      async (file) => {
        const g = await guard();
        const tree = mutated(file, "\non:", `\non:${block(trigger, details)}`);
        const source = tree[file];

        if (source === undefined) {
          throw new Error(`Missing workflow: ${file}`);
        }

        tree[file] = source.replace(
          "\njobs:\n",
          `\njobs:\n  probe:\n${runsOnJob(PROXMOX)}\n`,
        );
        const problems = g.selfHostedRunnerProblems(tree);
        expect(matching(problems, file, 2, "on")).toContainEqual(
          expect.stringContaining(trigger),
        );
      },
    );

    it("added to a new reachable workflow (not tied to file names)", async () => {
      const g = await guard();
      const on = `\n  pull_request:${block(trigger, details)}`;
      const tree = treeWith("runner-probe.yml", reachable(on));
      const problems = g.selfHostedRunnerProblems(tree);
      expect(matching(problems, "runner-probe.yml", 2, "on")).toContainEqual(
        expect.stringContaining(trigger),
      );
    });

    it("added to a hosted caller of a locally reachable fixture", async () => {
      const g = await guard();
      const on = `\n  pull_request:${block(trigger, details)}`;

      const tree = {
        ...treeWith("caller.yml", caller(on)),
        "runner-probe.yml": reachable("push"),
      };

      const problems = g.selfHostedRunnerProblems(tree);
      expect(matching(problems, "caller.yml", 2, "on")).toContainEqual(
        expect.stringContaining(trigger),
      );
    });
  });

  it("string form `on: pull_request_target` on a reachable workflow", async () => {
    const g = await guard();
    const tree = treeWith("runner-probe.yml", reachable("pull_request_target"));
    const problems = g.selfHostedRunnerProblems(tree);
    expect(matching(problems, "runner-probe.yml", 2, "on")).toContainEqual(
      expect.stringContaining("pull_request_target"),
    );
  });

  it("list form `on: [push, issue_comment]` on a reachable workflow", async () => {
    const g = await guard();

    const tree = treeWith(
      "runner-probe.yml",
      reachable("[push, issue_comment]"),
    );

    const problems = g.selfHostedRunnerProblems(tree);
    expect(matching(problems, "runner-probe.yml", 2, "on")).toContainEqual(
      expect.stringContaining("issue_comment"),
    );
  });

  it("control: modelled triggers on a reachable workflow raise no R2", async () => {
    const g = await guard();
    const on = "[merge_group, pull_request, push, workflow_dispatch]";
    const tree = treeWith("runner-probe.yml", reachable(on));
    const problems = g.selfHostedRunnerProblems(tree);
    expect(matching(problems, "runner-probe.yml", 2)).toEqual([]);
    expectProblem(problems, "runner-probe.yml", 1, "probe");
  });

  it("control: hosted, non-calling workflows may use workflow_call (shadscan.yml)", async () => {
    const g = await guard();
    expect(realTree()["shadscan.yml"]).toContain("workflow_call:");
    expect(g.selfHostedRunnerProblems(realTree())).toEqual([]);
  });
});
