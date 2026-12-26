/**
 * Acceptance tests for #2221: the `ci-gate-comment` job's workflow wiring
 * (criteria 3, 4, 6, 7, 8, 9, 11, 13 and in-scope item I1).
 * Owned by Acceptance; implementers must not edit this file to satisfy their PR.
 * Spec: https://github.com/Asymmetric-al/core/issues/2221#issuecomment-6375001482
 * Rulings: https://github.com/Asymmetric-al/core/issues/2221#issuecomment-6375027774
 */
import { readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { isObject, isString } from "../../helpers/workflow-values";
import * as H from "./harness";
import * as E from "../../helpers/github-expression";
import * as W from "../../helpers/workflow-yaml";
import { expectPushBranches, triggerMap } from "../shared/workflow-triggers";

const TRIGGERS = ["merge_group", "pull_request", "push", "workflow_dispatch"];

/** Spec §1 job contract, verbatim (inside its `${{ }}`). */
const PINNED_IF =
  "!cancelled() && github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository && (needs.ci-gate.result == 'success' || needs.ci-gate.result == 'failure')";

/** Spec §1: the only contexts a step env may read. */
const ENV_ALLOWLIST = new Set([
  "github.event.pull_request.number",
  "github.event.number",
  "github.event.pull_request.head.sha",
  "needs.ci-gate.result",
  "github.run_id",
  "github.run_attempt",
  "github.repository",
  "github.server_url",
  "github.token",
]);

const BASE_CI_GATE_NEEDS = [
  "compilation-plan",
  "format",
  "integrity",
  "lint",
  "typecheck",
  "build",
  "affected-tests",
  "affected-database",
  "affected-cms",
  "test-unit",
  "acceptance-tests",
];

const eventOf = (s: W.EventScenario) => {
  const { github } = s;

  if (!isObject(github) || Array.isArray(github)) {
    throw new TypeError("Expected a GitHub event context");
  }

  return github.event_name;
};

function ciGate() {
  const gate = H.ciJobs()["ci-gate"];

  if (!gate) {
    throw new Error("Missing ci-gate");
  }

  return gate;
}

const allJobs = () =>
  [H.CI, H.CII].flatMap((file) =>
    Object.entries(W.workflowJobs(W.parseWorkflowSource(H.text(file)), file)),
  );

/** Every `${{ }}` body in a value, as normalized text. */
const expressionsIn = (value: unknown): string[] =>
  [...JSON.stringify(value ?? null).matchAll(/\$\{\{([\s\S]*?)\}\}/g)].map(
    (m) => {
      const body: unknown = JSON.parse(`"${m[0].slice(3, -2)}"`);

      if (!isString(body)) {
        throw new TypeError("Expected a workflow expression");
      }

      return W.normalizeWorkflowExpression(body);
    },
  );

const memberPath = (node: E.ExprNode): string | undefined => {
  if (node.kind === "ident") {
    return node.name.toLowerCase();
  }

  if (node.kind === "member") {
    const base = memberPath(node.object);

    return base && `${base}.${node.property.toLowerCase()}`;
  }

  if (node.kind === "index" && node.index.kind === "literal") {
    const base = memberPath(node.object);

    return base && `${base}.${String(node.index.value).toLowerCase()}`;
  }

  return undefined;
};

describe("#2221 criterion 3: runs only for settled same-repo pull_request runs", () => {
  it("the job if: is exactly the spec §1 contract", () => {
    const job = H.commentJob();
    expect(job.if).toBeTypeOf("string");

    if (!isString(job.if)) {
      throw new TypeError("Expected a job condition");
    }

    expect(W.stripExpressionWrapper(job.if)).toBe(PINNED_IF);
  });

  it("evaluated over EVENT_SCENARIOS x every ci-gate result x cancelled", () => {
    const job = H.commentJob();
    const wrong: string[] = [];

    for (const scenario of W.EVENT_SCENARIOS) {
      for (const result of H.NEED_RESULTS) {
        for (const runCancelled of [false, true]) {
          const expected =
            eventOf(scenario) === "pull_request" &&
            !scenario.fork &&
            !runCancelled &&
            (result === "success" || result === "failure");

          const actual = H.jobRuns(job, scenario.github, result, runCancelled);

          if (actual !== expected) {
            wrong.push(
              `${scenario.label} ci-gate=${result} cancelled=${runCancelled}: runs=${actual}`,
            );
          }
        }
      }
    }

    expect(wrong).toEqual([]);
  });

  it.each([
    ["fork PR, ci-gate failure", true, "failure", false],
    ["merge_group, ci-gate success", false, "success", false],
    [
      "same-repo PR, run cancelled, ci-gate failure (the always() trap)",
      false,
      "failure",
      true,
    ],
    ["same-repo PR, ci-gate skipped", false, "skipped", false],
    ["same-repo PR, ci-gate cancelled", false, "cancelled", false],
  ] as const)("negative: %s is skipped", (_label, fork, result, cancelled) => {
    const job = H.commentJob();

    const scenario = W.EVENT_SCENARIOS.find(
      (s) =>
        s.fork === fork &&
        eventOf(s) ===
          (_label.startsWith("merge_group") ? "merge_group" : "pull_request"),
    );

    if (!scenario) {
      throw new Error(`Missing scenario ${_label}`);
    }

    expect(H.jobRuns(job, scenario.github, result, cancelled)).toBe(false);
  });
});

describe("#2221 criterion 4: ci-gate is unchanged and does not depend on the new job", () => {
  it("ci-gate needs a200250f's jobs and the tests that name a change (AL-3450)", () => {
    const gate = ciGate();
    expect(W.needsList(gate)).toEqual(BASE_CI_GATE_NEEDS);
  });

  it("no job needs ci-gate-comment; the new job needs exactly [ci-gate]", () => {
    H.commentJob();

    const dependants = allJobs()
      .filter(([, job]) => W.needsList(job).includes(H.JOB_ID))
      .map(([id]) => id);

    expect(dependants).toEqual([]);
    expect(W.needsList(H.commentJob())).toEqual(["ci-gate"]);
  });

  it("the new job does not fail the workflow on its own: its step is continue-on-error", () => {
    const steps = H.runSteps(H.commentJob());
    expect(steps.length).toBeGreaterThan(0);

    for (const step of steps) {
      expect(step["continue-on-error"]).toBe(true);
    }
  });

  it("ci-gate still passes and fails exactly as before for a same-repo PR", () => {
    H.commentJob();
    const gate = ciGate();

    const pr = W.EVENT_SCENARIOS.find(
      (s) => eventOf(s) === "pull_request" && !s.fork,
    );

    if (!pr) {
      throw new Error("Missing same-repo PR scenario");
    }

    const outputs = {
      "compilation-plan": { requested: "true", database: "true", cms: "true" },
    };

    expect(
      W.gateEnforcementProblems(gate, W.needsList(gate), [pr], outputs),
    ).toEqual([]);
  });
});

describe("#2221 criterion 6: permissions", () => {
  it("workflow-level permissions are unchanged", () => {
    H.commentJob();
    expect(H.ciDoc().permissions).toStrictEqual({
      contents: "read",
      "pull-requests": "read",
    });
  });

  it("the new job's permissions are exactly { pull-requests: write }", () => {
    expect(H.commentJob().permissions).toStrictEqual({
      "pull-requests": "write",
    });
  });

  it.each(["affected-database", "affected-cms"])(
    "%s may read the organization's database image and write nothing",
    (id) => {
      expect(Object.fromEntries(allJobs())[id]?.permissions).toStrictEqual({
        contents: "read",
        packages: "read",
      });
    },
  );

  it("only shadscan-report, ci-gate-comment, affected-database and affected-cms have job-level permissions", () => {
    const withPermissions = allJobs()
      .filter(([, job]) => job.permissions !== undefined)
      .map(([id]) => id)
      .sort();

    expect(withPermissions).toEqual([
      "affected-cms",
      "affected-database",
      H.JOB_ID,
      "shadscan-report",
    ]);
  });

  it("negative: ci-gate holds no permissions block (no write token in the required check)", () => {
    expect(ciGate().permissions).toBeUndefined();
    expect(JSON.stringify(H.commentJob())).not.toMatch(
      /issues["']?\s*:\s*["']?write/,
    );
  });
});

describe("#2221 criterion 7: no secrets; github.token through GH_TOKEN only", () => {
  it("the job contains no `secrets` substring", () => {
    expect(JSON.stringify(H.commentJob())).not.toContain("secrets");
  });

  it(`the run step sets GH_TOKEN: \${{ github.token }}`, () => {
    const [step] = H.runSteps(H.commentJob());
    const value = step?.env?.GH_TOKEN;

    if (!isString(value)) {
      throw new TypeError("Expected GH_TOKEN expression");
    }

    expect(W.stripExpressionWrapper(value)).toBe("github.token");
    expect(value.trim().startsWith("${{")).toBe(true);
  });

  it("github.token is referenced only by that GH_TOKEN entry", () => {
    const job = H.commentJob();

    const tokenUses = expressionsIn(job).filter((expr) =>
      /\bgithub\s*(\.\s*token|\[\s*'token'\s*\])/i.test(expr),
    );

    expect(tokenUses).toEqual(["github.token"]);
    expect(W.jobLevelReferencesSecrets(job)).toBe(false);
  });

  it("negative: no PAT, App token or private key anywhere in the job", () => {
    const json = JSON.stringify(H.commentJob());
    expect(json).not.toMatch(
      /ghp_|github_pat_|create-github-app-token|app[-_]token|private[-_]key|GITHUB_APP/i,
    );
  });
});

describe("#2221 criterion 8: no untrusted interpolation", () => {
  it("there is exactly one step, an inline run: with no ${{ in its body", () => {
    const steps = W.allSteps(H.commentJob());
    expect(steps).toHaveLength(1);
    const [step] = steps;

    if (!step) {
      throw new Error("Missing run step");
    }

    expect(step.run).toBeTypeOf("string");
    expect(step.run).not.toContain("${{");
  });

  it("every expression outside the job if: reads only the allowlisted contexts", () => {
    const { if: _if, ...rest } = H.commentJob();
    const exprs = expressionsIn(rest);
    expect(exprs.length).toBeGreaterThan(0);

    const bad = exprs.filter((expr) => {
      const p = memberPath(E.parseExpression(expr));

      return p === undefined || !ENV_ALLOWLIST.has(p);
    });

    expect(bad).toEqual([]);
  });

  it("the step env carries the PR number, head SHA, ci-gate result, run id/attempt, repository, server URL and token", () => {
    const [step] = H.runSteps(H.commentJob());

    const read = expressionsIn(step?.env).map((e) =>
      memberPath(E.parseExpression(e)),
    );

    for (const group of [
      ["github.event.pull_request.number", "github.event.number"],
      ["github.event.pull_request.head.sha"],
      ["needs.ci-gate.result"],
      ["github.run_id"],
      ["github.run_attempt"],
      ["github.token"],
    ]) {
      expect(
        read.some((p) => p !== undefined && group.includes(p)),
        group.join(" | "),
      ).toBe(true);
    }
  });

  it("negative: github.sha (the merge commit) and other event fields are not read", () => {
    const { if: _if, ...rest } = H.commentJob();

    for (const expr of expressionsIn(rest)) {
      expect(expr).not.toMatch(
        /github\.sha\b|head_ref|\.title|\.body|head\.ref\b|comment/i,
      );
    }
  });
});

describe("#2221 criterion 9: no repository or third-party code", () => {
  it("hosted ubuntu-latest, timeout-minutes set, no name:", () => {
    const job = H.commentJob();
    expect(job["runs-on"]).toBe("ubuntu-latest");
    const timeout = job["timeout-minutes"];
    expect(Number.isInteger(timeout)).toBe(true);
    expect(timeout).toBeGreaterThan(0);
    expect(timeout).toBeLessThanOrEqual(10);
    expect(Object.hasOwn(job, "name")).toBe(false);
  });

  it("no uses: steps, no checkout, no container/services/environment/reusable workflow", () => {
    const job = H.commentJob();
    expect(W.allSteps(job).filter((s) => s.uses !== undefined)).toEqual([]);
    expect(W.checkoutSteps(job)).toEqual([]);

    for (const key of [
      "uses",
      "container",
      "services",
      "environment",
      "strategy",
      "with",
      "secrets",
    ]) {
      expect(Object.hasOwn(job, key), `job key ${key}`).toBe(false);
    }

    expect(W.isSelfHostedJob(job)).toBe(false);
  });

  it("negative: the run body executes no repository code", () => {
    const run = H.runSteps(H.commentJob())[0]?.run ?? "";
    expect(run).not.toMatch(
      /\b(node|bun|bunx|npx|npm|python3?)\b|scripts\/|(^|\s)\.\//m,
    );
    expect(run).toMatch(/\bgh\b/);
  });
});

describe("#2221 criterion 11: threat model intact", () => {
  it("on: is still exactly the four triggers, with the same filters except that a develop push no longer repeats the queue (AL-3537)", () => {
    H.commentJob();
    const triggers = triggerMap(H.ciDoc().on);
    expect(Object.keys(triggers).sort()).toEqual(TRIGGERS);
    const { push, ...on } = triggers;
    expect(on).toStrictEqual({
      workflow_dispatch: null,
      pull_request: null,
      merge_group: { types: ["checks_requested"] },
    });
    expectPushBranches(push, ["production"]);
    expect([...W.MODELED_TRIGGER_EVENTS]).toEqual(TRIGGERS);
  });

  it("negative: ci.yml gains no pull_request_target, workflow_run or issue_comment", () => {
    H.commentJob();
    expect(H.text(H.CI)).not.toMatch(
      /pull_request_target|workflow_run|issue_comment/,
    );
  });

  it("release-source.yml stays the only pull_request_target user", () => {
    H.commentJob();
    const dir = ".github/workflows";

    const users = readdirSync(dir).filter((f) =>
      H.text(`${dir}/${f}`).includes("pull_request_target"),
    );

    expect(users).toEqual(["release-source.yml"]);
  });

  it("the new job is hosted, so the self-hosted reachable set is unchanged", () => {
    const job = H.commentJob();
    expect(W.normalizeRunsOn(job["runs-on"])).toEqual(["ubuntu-latest"]);

    const selfHosted = allJobs()
      .filter(([, j]) => W.isSelfHostedJob(j))
      .map(([id]) => id)
      .sort();

    expect(selfHosted).not.toContain(H.JOB_ID);
  });
});

describe("#2221 criterion 13: shared workflow-yaml pins are not loosened", () => {
  it("the new job is not added to PINNED_JOB_IFS, MODELLED_KEYS_BY_JOB or MODELLED_ENV_KEYS_BY_JOB", () => {
    expect(Object.hasOwn(W.PINNED_JOB_IFS, H.JOB_ID)).toBe(false);
    expect(Object.hasOwn(W.MODELLED_KEYS_BY_JOB, H.JOB_ID)).toBe(false);
    expect(Object.hasOwn(W.MODELLED_ENV_KEYS_BY_JOB, H.JOB_ID)).toBe(false);
  });

  it("ci-gate's helper pins are a200250f's, plus the planned-tests flag (AL-3450)", () => {
    expect(W.PINNED_JOB_IFS["ci-gate"]).toStrictEqual({
      role: "gate",
      jobIf: "always()",
    });
    expect(W.MODELLED_KEYS_BY_JOB["ci-gate"]).toStrictEqual({
      job: ["if", "needs", "runs-on", "steps", "timeout-minutes"],
      steps: {
        "uses:actions/checkout": ["uses", "with"],
        "uses:actions/setup-node": ["uses", "with"],
        "name:Validate correctness checks and requested compilation": [
          "name",
          "env",
          "run",
        ],
      },
    });
    expect(W.MODELLED_ENV_KEYS_BY_JOB["ci-gate"]).toStrictEqual({
      job: [],
      steps: {
        "name:Validate correctness checks and requested compilation": [
          "CI_BUILD_REQUESTED",
          "CI_CMS_REQUESTED",
          "CI_DATABASE_REQUESTED",
          "CI_RESULTS",
          "CI_TESTS_DEFERRED",
        ],
      },
    });
  });
});
