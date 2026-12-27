/**
 * Acceptance tests for #2201 (CI on merge_group). Owned by Acceptance. Spec, base b17ce79e:
 * https://github.com/Asymmetric-al/core/issues/2201#issuecomment-6359486159
 */
import { readFileSync, readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { isObject } from "../../helpers/workflow-values";
import { resolveCompilation } from "../../../../scripts/verify/ci-build-policy.mjs";
import * as E from "../../helpers/github-expression";
import * as W from "../issue-2158/workflow-yaml";
import { expectPushBranches, triggerMap } from "../shared/workflow-triggers";

type Job = W.WorkflowJob;

type Scenario = W.EventScenario;

const CI = ".github/workflows/ci.yml";
const CII = ".github/workflows/ci-integration.yml";
const text = (file: string) => readFileSync(file, "utf-8");
const doc = (file: string) => W.parseWorkflowSource(text(file));
const jobs = (file: string) => W.workflowJobs(doc(file), file);
const evalIf = W.evaluateIfCondition;

function githubContext(github: E.ExprValue) {
  if (!isObject(github) || Array.isArray(github)) {
    throw new TypeError("Expected a GitHub context");
  }

  return github;
}

const eventOf = (s: Scenario) => githubContext(s.github).event_name;

function requiredJob(index: W.WorkflowJobs, id: string) {
  const job = index[id];

  if (!job) {
    throw new Error(`Missing workflow job ${id}`);
  }

  return job;
}

const OUT = { requested: "true", database: "false", cms: "false" };
const TRIGGERS = ["merge_group", "pull_request", "push", "workflow_dispatch"];

/** Jobs reading secrets.* that run under merge_group (criterion 9). */
const MG_SECRET_JOBS = "typecheck build";

/** test-e2e's job-level `if:` at b17ce79e (the same-repo guard). */
const OLD_E2E_IF =
  "github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository";

const QUEUE =
  "gh-readonly-queue/develop/pr-2201-b17ce79ebd4b93df71fd0e210056d52da0dfeb92";

const MG: Scenario = {
  label: "merge_group",
  fork: false,
  github: {
    event_name: "merge_group",
    repository: W.REPOSITORY,
    ref_name: QUEUE,
    ref: `refs/heads/${QUEUE}`,
    base_ref: "",
    head_ref: "",
    event: {},
  },
};

const ctxFor = (s: Scenario, job: Job, res: Record<string, string> = {}) =>
  W.scenarioContext(s, needs(job, res));

const needs = (job: Job, res: Record<string, string>) =>
  Object.fromEntries(
    W.needsList(job).map((n) => [
      n,
      { result: res[n] ?? "success", outputs: OUT },
    ]),
  );

const allJobs = [CI, CII].flatMap((f) => Object.entries(jobs(f)));

const ids = (pick: (j: Job) => boolean) =>
  allJobs.flatMap(([id, j]) => (pick(j) ? [id] : [])).join(" ");

const heavyOf = (job: Job, heavy: string) =>
  heavy === "*"
    ? W.needsList(job).filter((id) => runs(requiredJob(jobs(CI), id)))
    : heavy.split(" ");

const usesSecrets = (j: Job) => JSON.stringify(j).includes("secrets");

const runs = (job: Job, res?: Record<string, string>, s = MG) =>
  evalIf(W.ifExpression(job) || undefined, ctxFor(s, job, res));

describe("#2201 criteria 1-3, 13: on: triggers", () => {
  describe.each([
    [CI, ["production"]],
    [CII, ["develop", "production"]],
  ])("%s", (file, pushBranches) => {
    it(`${file}: on: is exactly the four triggers; merge_group unfiltered`, () => {
      const on = triggerMap(doc(file).on);
      expect(Object.keys(on).sort()).toEqual(TRIGGERS);
      expect(on.merge_group).toStrictEqual({ types: ["checks_requested"] });
    });

    it(`${file}: other triggers unfiltered; push runs on ${pushBranches.join(" and ")} only (AL-3537: ci.yml leaves a landed commit to its queue run)`, () => {
      const on = triggerMap(doc(file).on);
      expect(on.workflow_dispatch).toBeNull();
      expect(on.pull_request).toBeNull();
      expectPushBranches(on.push, pushBranches);
    });
  });
});

describe("#2201 criteria 4-6: required checks run and fail closed", () => {
  it("compilation plan requests all three apps under merge_group", () => {
    const plan = resolveCompilation({
      event: "merge_group",
      branch: QUEUE,
      baseBranch: undefined,
      changedFiles: undefined,
    });

    expect(plan).toEqual(["admin", "donor", "missionary"]);
  });

  it.each([
    [CI, "ci-gate", "*"],
    [CII, "e2e-smoke-gate", "test-e2e-smoke"],
    [CII, "integration-gate", "migrate smoke e2e-smoke-gate"],
  ])("%s %s runs, passes on success, fails otherwise", (file, id, heavy) => {
    const out = { "compilation-plan": OUT };
    const job = requiredJob(jobs(file), id);
    const gate = W.gateEnforcementProblems(job, heavyOf(job, heavy), [MG], out);
    expect(gate).toEqual([]);
  });

  it.each("build test-unit migrate smoke test-e2e-smoke".split(" "))(
    "%s runs on hosted Ubuntu without executing fork rejection",
    (id) => {
      const job = requiredJob({ ...jobs(CI), ...jobs(CII) }, id);
      const ctx = ctxFor(MG, job);
      expect(runs(job)).toBe(true);
      const labels = W.evaluateRunsOn(job["runs-on"], ctx);
      expect(labels).toEqual(["ubuntu-latest"]);
      expect(evalIf(W.FORK_REJECT_IF, ctx)).toBe(false);
    },
  );

  it("smoke does not run unless migrate succeeded", () => {
    expect(runs(requiredJob(jobs(CII), "smoke"), { migrate: "failure" })).toBe(
      false,
    );
  });
});

describe("#2201 criteria 7-9, 16: test-e2e skipped by its job-level if:", () => {
  const ci = jobs(CII);

  it("test-e2e (and e2e-gate) job-level if: is false under merge_group", () => {
    expect(runs(requiredJob(ci, "test-e2e"))).toBe(false);
    expect(runs(requiredJob(ci, "e2e-gate"))).toBe(false);
  });

  it("secret users that run under merge_group exclude test-e2e", () => {
    expect(ids((j) => usesSecrets(j) && runs(j))).toBe(MG_SECRET_JOBS);
  });

  it("test-e2e if: matches b17ce79e for every other scenario that runs the long tests, and skips the rest (AL-3450)", () => {
    const job = requiredJob(ci, "test-e2e");

    for (const s of W.EVENT_SCENARIOS) {
      if (eventOf(s) === "merge_group") {
        continue;
      }

      for (const smoke of ["success", "failure"]) {
        const ctx = ctxFor(s, job, { smoke });
        expect(runs(job, { smoke }, s), s.label).toBe(
          !W.leavesTestsToQueue(s) && evalIf(OLD_E2E_IF, ctx),
        );
      }
    }
  });
});

describe("#2201 criteria 9-12: threat-model invariants pinned at b17ce79e", () => {
  it("keeps permissions and environments unchanged and limits secrets to the two cache users", () => {
    expect([CI, CII].map((f) => doc(f).permissions)).toStrictEqual([
      { contents: "read", "pull-requests": "read" },
      { contents: "read", packages: "read" },
    ]);
    expect(ids((j) => Boolean(j.permissions))).toBe(
      "shadscan-report affected-database affected-cms ci-gate-comment",
    );
    expect(ids((j) => Boolean(j.environment))).toBe("");
    // Amended by AL-2674: test-e2e runs hermetically on placeholder Supabase
    // for every event with no repository secrets, so no ci-integration.yml job
    // references secrets.
    expect(ids(usesSecrets)).toBe(MG_SECRET_JOBS);
  });

  it("concurrency unchanged; merge_group group is unique and never cancels", () => {
    for (const prefix of ["ci-", "ci-integration-"]) {
      const cancel = `\${{ github.event_name == 'pull_request' }}`;
      const groupExpr = `\${{ github.event.pull_request.number || github.ref }}`;
      expect(doc(prefix === "ci-" ? CI : CII).concurrency).toStrictEqual({
        group: prefix + groupExpr,
        "cancel-in-progress": cancel,
      });

      const group = (s: Scenario) => {
        const g = githubContext(s.github);

        if (!isObject(g.event) || Array.isArray(g.event)) {
          throw new TypeError("Missing event");
        }

        const github = { ...g, event: { pull_request: null, ...g.event } };

        return E.evaluateExpression(E.parseExpression(groupExpr), {
          contexts: { github },
        });
      };

      expect(group(MG)).toBe(`refs/heads/${QUEUE}`);
      const others = W.EVENT_SCENARIOS.filter((s) => eventOf(s) !== MG.label);
      expect(others.map(group)).not.toContain(group(MG));
      expect(evalIf(cancel, W.scenarioContext(MG, {}))).toBe(false);
    }
  });

  it("no pull_request_target; release-source.yml stays its only user", () => {
    const dir = ".github/workflows";

    const users = readdirSync(dir).filter((f) =>
      text(`${dir}/${f}`).includes("pull_request_target"),
    );

    expect(users).toEqual(["release-source.yml"]);
  });
});

describe("#2201 criteria 14-15: #2160 pin and fork model include merge_group", () => {
  it("#2160 PINNED_TRIGGERS is the sorted four-trigger list", () => {
    const src = text(
      "tests/unit/scripts/ci-self-hosted-workflow-mutations.test.ts",
    );

    const pin = /const PINNED_TRIGGERS = \[([^\]]*)\];/.exec(src)?.[1] ?? "";
    expect([...pin.matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual(TRIGGERS);
  });

  it("EVENT_SCENARIOS has a non-fork merge_group scenario", () => {
    const mg = W.EVENT_SCENARIOS.filter((s) => eventOf(s) === "merge_group");
    expect(mg.length).toBeGreaterThan(0);

    for (const { fork, github } of mg) {
      const g = githubContext(github);

      if (!isObject(g.event)) {
        throw new TypeError("Missing merge_group event");
      }

      expect([fork, g.base_ref, g.head_ref]).toEqual([false, "", ""]);
      expect("pull_request" in g.event).toBe(false);
      expect(g.ref).toMatch(
        /^refs\/heads\/gh-readonly-queue\/develop\/pr-\d+-[0-9a-f]{40}$/,
      );
    }

    expect([...W.MODELED_TRIGGER_EVENTS]).toEqual(TRIGGERS);
  });
});
