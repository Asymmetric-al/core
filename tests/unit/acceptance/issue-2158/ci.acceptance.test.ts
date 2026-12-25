/**
 * Acceptance tests for GitHub issue #2158 — PR A (`.github/workflows/ci.yml`).
 * Spec (rev 3, Blake-approved): {@link https://github.com/Asymmetric-al/core/issues/2158#issuecomment-6269823612}
 *
 * Routing amended by the hosted-CI policy: direct ubuntu-latest placement;
 * the original verification, fork and gate contracts remain in force.
 */

import { assert, describe, expect, it } from "vitest";

import {
  QUEUE_SAME_REPO_GUARD,
  SAME_REPO_GUARD,
  SELF_HOSTED_LABELS,
  analyzeSelfHostedForkSafety,
  assertMovedJobTimeoutMinutes,
  checkoutSteps,
  ciGateFailsClosedWhenHeavyNeedsSkippedOnFork,
  ciGatePolicyPassesWhenSameRepoChecksSucceeded,
  ciGateStepReferencesNeedResults,
  containsSameRepoGuard,
  executeCiGateResultsStep,
  findCiGatePolicyStep,
  findCiGateResultsStep,
  ifExpression,
  isAlwaysExpression,
  isForkAwareRunsOnExpression,
  isHostedUbuntuLatest,
  isSelfHostedJob,
  jobRunsOn,
  loadWorkflowJobs,
  needsList,
  labelsEqual,
  normalizeRunsOn,
  normalizeWorkflowExpression,
  stripExpressionWrapper,
} from "./workflow-yaml";

const WORKFLOW_PATH = ".github/workflows/ci.yml";

/** Complete job inventory, with the hosted-CI routing amendment. */
const EXPECTED_RUNS_ON = {
  "compilation-plan": "ubuntu-latest",
  format: "ubuntu-latest",
  integrity: "ubuntu-latest",
  "shadscan-report": "workflow-call",
  lint: "ubuntu-latest",
  typecheck: "ubuntu-latest",
  build: "ubuntu-latest",
  "affected-tests": "ubuntu-latest",
  "affected-database": "ubuntu-latest",
  "affected-cms": "ubuntu-latest",
  "test-unit": "ubuntu-latest",
  "acceptance-tests": "ubuntu-latest",
  "ci-gate": "ubuntu-latest",
  "ci-gate-comment": "ubuntu-latest",
} satisfies Record<string, "ubuntu-latest" | "workflow-call">;

/** Spec rev 3 line 358 — exact timeout-minutes for moved jobs in ci.yml. */
const MOVED_JOBS = ["build", "test-unit"] as const;

const MOVED_JOB_EXACT_TIMEOUT_MINUTES: Record<
  (typeof MOVED_JOBS)[number],
  number
> = {
  build: 15,
  "test-unit": 25,
};

const REQUIRED_CHECK_JOB_IDS = ["ci-gate"] as const;

describe("issue #2158 PR A — ci.yml acceptance", () => {
  const jobs = loadWorkflowJobs(WORKFLOW_PATH);
  const jobIds = Object.keys(jobs).sort();

  function requiredJob(id: string) {
    const job = jobs[id];

    if (job === undefined) {
      throw new Error(`missing job ${id}`);
    }

    return job;
  }

  it("includes exactly the spec job inventory (no missing/extra jobs)", () => {
    expect(jobIds).toEqual(Object.keys(EXPECTED_RUNS_ON).sort());
  });

  describe("(a) complete hosted runner mapping", () => {
    it.each(Object.entries(EXPECTED_RUNS_ON))("%s → %s", (jobId, expected) => {
      const job = requiredJob(jobId);
      expect(job, `missing job ${jobId}`).toBeDefined();

      const runsOn = jobRunsOn(job);

      const observed =
        expected === "workflow-call"
          ? [job.uses, job["runs-on"]]
          : [isHostedUbuntuLatest(runsOn), isForkAwareRunsOnExpression(runsOn)];

      const wanted =
        expected === "workflow-call"
          ? ["./.github/workflows/shadscan.yml", undefined]
          : [true, false];

      expect(observed).toStrictEqual(wanted);
    });
  });

  describe("(b) required check names unchanged (job id = GitHub check name)", () => {
    it.each(REQUIRED_CHECK_JOB_IDS)(
      "job id %s exists and has no check-renaming name:",
      (checkId) => {
        const job = requiredJob(checkId);
        expect(job).toBeDefined();
        expect(job.name).toBeUndefined();
      },
    );

    it("required migrate/smoke/e2e-smoke-gate are out of scope for ci.yml", () => {
      expect(jobs.migrate).toBeUndefined();
      expect(jobs.smoke).toBeUndefined();
      expect(jobs["e2e-smoke-gate"]).toBeUndefined();
    });
  });

  describe("(c) timeout-minutes on moved jobs only (spec rev 3 §3 / line 358)", () => {
    it.each(MOVED_JOBS)(
      "%s has timeout-minutes per moved-job rules",
      (jobId) => {
        expect(() =>
          assertMovedJobTimeoutMinutes(
            jobId,
            requiredJob(jobId),
            MOVED_JOB_EXACT_TIMEOUT_MINUTES,
          ),
        ).not.toThrow();
      },
    );
  });

  describe("(d) checkout persist-credentials: false on moved jobs", () => {
    it.each(MOVED_JOBS)(
      "%s checkouts set persist-credentials: false",
      (jobId) => {
        const checkouts = checkoutSteps(requiredJob(jobId));
        expect(checkouts.length).toBeGreaterThan(0);

        for (const step of checkouts) {
          expect(step.with?.["persist-credentials"]).toBe(false);
        }
      },
    );
  });

  describe("(e) same-repo guard G on moved non-required jobs", () => {
    it("guard G is the exact spec rev 3 expression", () => {
      expect(SAME_REPO_GUARD).toBe(
        "github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository",
      );
    });

    it("build combines existing compilation if with the exact guard G, parenthesized", () => {
      const expr = stripExpressionWrapper(ifExpression(requiredJob("build")));
      expect(expr).toContain(
        "needs.compilation-plan.outputs.requested == 'true'",
      );
      // Exact G as one parenthesized operand of &&, so precedence cannot let a
      // fork PR through and an inverted/loosened guard cannot match.
      expect(expr).toContain(`&& (${SAME_REPO_GUARD})`);
      expect(normalizeWorkflowExpression(expr)).toContain(SAME_REPO_GUARD);
      expect(containsSameRepoGuard(expr)).toBe(true);
    });

    it("test-unit keeps guard G and leaves same-repository pull requests to the merge queue", () => {
      const expr = stripExpressionWrapper(
        ifExpression(requiredJob("test-unit")),
      );

      expect(normalizeWorkflowExpression(expr)).toBe(QUEUE_SAME_REPO_GUARD);
      expect(containsSameRepoGuard(expr)).toBe(true);
    });
  });

  describe("(e) ci-gate fail-closed when heavy needs skipped on fork PRs", () => {
    const CI_GATE_NEEDS = [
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
    ] as const;

    const allSuccess = (): Record<string, string> =>
      Object.fromEntries(CI_GATE_NEEDS.map((id) => [id, "success"]));

    const runGate = (
      overrides: Record<string, string>,
      requested: "true" | "false" = "true",
    ) =>
      executeCiGateResultsStep(requiredJob("ci-gate"), {
        results: { ...allSuccess(), ...overrides },
        outputs: { "compilation-plan": { requested } },
      });

    it("ci-gate uses if: always()", () => {
      expect(isAlwaysExpression(ifExpression(requiredJob("ci-gate")))).toBe(
        true,
      );
    });

    it("ci-gate needs include heavy jobs build and test-unit", () => {
      const needs = needsList(requiredJob("ci-gate"));
      expect(needs).toContain("build");
      expect(needs).toContain("test-unit");
    });

    it("ci-gate step invokes node scripts/verify/ci-build-policy.mjs --gate", () => {
      const step = findCiGateResultsStep(requiredJob("ci-gate"));
      expect(step, "ci-gate step with env.CI_RESULTS").toBeDefined();
      expect(normalizeWorkflowExpression(step?.run ?? "")).toBe(
        "node scripts/verify/ci-build-policy.mjs --gate",
      );
      expect(findCiGatePolicyStep(requiredJob("ci-gate"))).toBe(step);
    });

    it("ci-gate CI_RESULTS is built from needs.*.result for every gate need", () => {
      const step = findCiGateResultsStep(requiredJob("ci-gate"));
      expect(step).toBeDefined();
      assert.isDefined(step);
      expect(ciGateStepReferencesNeedResults(step, CI_GATE_NEEDS)).toBe(true);
      expect(step.env?.CI_BUILD_REQUESTED).toMatch(
        /\$\{\{\s*needs\.compilation-plan\.outputs\.requested\s*\}\}/,
      );
    });

    it("executing the ci-gate step passes when every need succeeded", () => {
      const result = runGate({});
      expect(result.status, result.stdout + result.stderr).toBe(0);
    });

    it("executing the ci-gate step fails when fork guard skipped build and test-unit", () => {
      const result = runGate({ build: "skipped", "test-unit": "skipped" });
      expect(result.status, result.stdout + result.stderr).not.toBe(0);
    });

    it("executing the ci-gate step fails when fork guard skipped them with no compilation requested", () => {
      const result = runGate(
        { build: "skipped", "test-unit": "skipped" },
        "false",
      );

      expect(result.status, result.stdout + result.stderr).not.toBe(0);
    });

    it.each(
      (["build", "test-unit"] as const).flatMap((heavy) =>
        (["skipped", "failure", "cancelled"] as const).map(
          (outcome) => [heavy, outcome] as const,
        ),
      ),
    )(
      "executing the ci-gate step fails when %s is %s (compilation requested)",
      (heavy, outcome) => {
        const result = runGate({ [heavy]: outcome });
        expect(result.status, result.stdout + result.stderr).not.toBe(0);
      },
    );

    it.each(CI_GATE_NEEDS)(
      "executing the ci-gate step fails when %s failed (result is wired from needs)",
      (need) => {
        const result = runGate({ [need]: "failure" });
        expect(result.status, result.stdout + result.stderr).not.toBe(0);
      },
    );

    it("executing the ci-gate step passes when build was legitimately skipped (no compilation requested)", () => {
      const result = runGate({ build: "skipped" }, "false");
      expect(result.status, result.stdout + result.stderr).toBe(0);
    });

    it("ci-gate fails closed when build and test-unit were skipped with compilation requested", () => {
      expect(
        ciGateFailsClosedWhenHeavyNeedsSkippedOnFork(requiredJob("ci-gate"), [
          "build",
          "test-unit",
        ]),
      ).toBe(true);
    });

    it("ci-gate policy allows same-repo success when heavy jobs succeeded", () => {
      expect(ciGatePolicyPassesWhenSameRepoChecksSucceeded()).toBe(true);
    });
  });

  describe("fork safety: hosted jobs retain the original trust boundary", () => {
    const selfHosted = jobIds.filter((jobId) =>
      isSelfHostedJob(requiredJob(jobId)),
    );

    it("discovery finds no self-hosted jobs; both former local jobs are present and literal hosted", () => {
      expect(selfHosted).toEqual([]);

      for (const jobId of MOVED_JOBS) {
        expect(requiredJob(jobId)).toBeDefined();
        expect(jobRunsOn(requiredJob(jobId))).toBe("ubuntu-latest");
      }
    });

    it.each(["build", "test-unit"])(
      "%s: fork events skip it; same-repo events use hosted Ubuntu",
      (jobId) => {
        const report = analyzeSelfHostedForkSafety(requiredJob(jobId));
        expect(report.problems).toEqual([]);
        expect(report.runsForSomeSameRepo).toBe(true);
        expect(report.forkReachable).toBe(false);
      },
    );
  });

  describe("negative: fork-aware runs-on belongs in ci-integration, not ci.yml", () => {
    it("no ci.yml job uses fork-aware runs-on (migrate/smoke are in PR B)", () => {
      for (const jobId of jobIds) {
        expect(
          isForkAwareRunsOnExpression(jobRunsOn(requiredJob(jobId))),
          `${jobId} must not use fork-aware runs-on in PR A`,
        ).toBe(false);
      }
    });
  });

  describe("helper: label equality is order-insensitive", () => {
    it("matches self-hosted label arrays in any order", () => {
      expect(
        labelsEqual(
          [...SELF_HOSTED_LABELS].reverse(),
          normalizeRunsOn([...SELF_HOSTED_LABELS]),
        ),
      ).toBe(true);
    });
  });
});
