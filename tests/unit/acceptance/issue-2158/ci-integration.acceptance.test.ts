/**
 * Acceptance tests for GitHub issue #2158 — PR B (`.github/workflows/ci-integration.yml`).
 * Spec (rev 3, Blake-approved): {@link https://github.com/Asymmetric-al/core/issues/2158#issuecomment-6269823612}
 *
 * Routing amended by the hosted-CI policy: direct ubuntu-latest placement;
 * the original verification, fork and gate contracts remain in force.
 */

import { describe, expect, it } from "vitest";

import { MIGRATION_JOBS, SMOKE_GATE_NEEDS } from "../../helpers/migrate-jobs";
import {
  FORK_FAIL_MESSAGE,
  analyzeSelfHostedForkSafety,
  assertMovedJobTimeoutMinutes,
  checkoutSteps,
  containsSameRepoGuard,
  hostedGateFailsClosedWhenHeavyNeedsSkipped,
  forkRejectStepIndex,
  ifExpression,
  isQueueGateExpression,
  isHostedUbuntuLatest,
  isHostedUbuntuSlim,
  isSelfHostedJob,
  jobRunsOn,
  loadWorkflowJobs,
  needsList,
  requiredJobFailsClosedOnFork,
} from "./workflow-yaml";

const WORKFLOW_PATH = ".github/workflows/ci-integration.yml";

type RunsOnExpectation = "ubuntu-latest" | "ubuntu-slim";

/** Complete job inventory, with the hosted-CI routing amendment. */
const EXPECTED_RUNS_ON = {
  ...Object.fromEntries(
    MIGRATION_JOBS.map((id) => [id, "ubuntu-latest" as const]),
  ),
  smoke: "ubuntu-latest",
  "test-e2e-smoke": "ubuntu-latest",
  "test-e2e": "ubuntu-latest",
  "test-e2e-cms": "ubuntu-latest",
  "test-e2e-data-tools": "ubuntu-latest",
  "e2e-smoke-gate": "ubuntu-slim",
  "instant-nav": "ubuntu-latest",
  "tenant-address-production": "ubuntu-latest",
  "integration-gate": "ubuntu-slim",
  "e2e-gate": "ubuntu-latest",
} satisfies Record<string, RunsOnExpectation>;

/** Spec rev 3 line 358 — exact timeout-minutes where rev 3 states the value for that moved job. */
const MOVED_JOBS = [
  ...MIGRATION_JOBS,
  "smoke",
  "test-e2e-smoke",
  "test-e2e",
  "test-e2e-cms",
  "test-e2e-data-tools",
  "instant-nav",
] as const;

const MOVED_JOB_EXACT_TIMEOUT_MINUTES: Record<
  (typeof MOVED_JOBS)[number],
  number
> = {
  ...Object.fromEntries(
    MIGRATION_JOBS.map((id) => [
      id,
      id.startsWith("migrate-program-") ? 60 : 50,
    ]),
  ),
  smoke: 10,
  "test-e2e-smoke": 25,
  // D-18 / #2874 item 36: normal runs take 24-29m; the 45-minute job cap leaves headroom for slower hosted runners.
  "test-e2e": 45,
  "test-e2e-cms": 45,
  "test-e2e-data-tools": 45,
  "instant-nav": 35,
};

const FORK_REJECT_REQUIRED = [...MIGRATION_JOBS, "smoke"];

const REQUIRED_CHECK_JOB_IDS = ["migrate", "smoke", "e2e-smoke-gate"] as const;

describe("issue #2158 PR B — ci-integration.yml acceptance", () => {
  const jobs = loadWorkflowJobs(WORKFLOW_PATH);
  const jobIds = Object.keys(jobs).sort();

  function jobFor(id: string) {
    const job = jobs[id];

    if (!job) {
      throw new Error(`Missing workflow job ${id}`);
    }

    return job;
  }

  it("includes exactly the spec job inventory (no missing/extra jobs)", () => {
    expect(jobIds).toEqual(Object.keys(EXPECTED_RUNS_ON).sort());
  });

  describe("(a) complete hosted runner mapping", () => {
    it.each(Object.entries(EXPECTED_RUNS_ON))("%s → %s", (jobId, expected) => {
      const job = jobFor(jobId);
      expect(job).toBeDefined();

      const runsOn = jobRunsOn(job);

      const matches = {
        "ubuntu-latest": isHostedUbuntuLatest,
        "ubuntu-slim": isHostedUbuntuSlim,
      } satisfies Record<RunsOnExpectation, (runner: typeof runsOn) => boolean>;

      expect(matches[expected](runsOn)).toBe(true);
    });
  });

  describe("(b) required check names unchanged (job id = GitHub check name)", () => {
    it.each(REQUIRED_CHECK_JOB_IDS)(
      "job id %s exists and has no check-renaming name:",
      (checkId) => {
        const job = jobFor(checkId);
        expect(job).toBeDefined();
        expect(job.name).toBeUndefined();
      },
    );
  });

  describe("(c) timeout-minutes on moved jobs only (spec rev 3 §3 / line 358)", () => {
    it.each(MIGRATION_JOBS)(
      "%s rejects a different database job deadline",
      (id) => {
        expect(() =>
          assertMovedJobTimeoutMinutes(
            id,
            { ...jobFor(id), "timeout-minutes": 6 },
            MOVED_JOB_EXACT_TIMEOUT_MINUTES,
          ),
        ).toThrow(
          `must be ${MOVED_JOB_EXACT_TIMEOUT_MINUTES[id]} per spec rev 3; got 6`,
        );
      },
    );

    it.each(MOVED_JOBS)(
      "%s has timeout-minutes per moved-job rules",
      (jobId) => {
        expect(() =>
          assertMovedJobTimeoutMinutes(
            jobId,
            jobFor(jobId),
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
        const checkouts = checkoutSteps(jobFor(jobId));
        expect(checkouts.length).toBeGreaterThan(0);

        for (const step of checkouts) {
          expect(step.with?.["persist-credentials"]).toBe(false);
        }
      },
    );
  });

  describe("(e) same-repo guard G on moved non-required heavy jobs", () => {
    it.each([
      "test-e2e-smoke",
      "test-e2e",
      "test-e2e-cms",
      "test-e2e-data-tools",
    ] as const)("%s skips fork PRs via G", (jobId) => {
      const expr = ifExpression(jobFor(jobId));
      expect(expr.length).toBeGreaterThan(0);
      expect(containsSameRepoGuard(expr)).toBe(true);
    });

    it("instant-nav keeps production/dispatch if and adds G", () => {
      const expr = ifExpression(jobFor("instant-nav"));
      expect(expr).toContain("workflow_dispatch");
      expect(expr).toContain("production");
      expect(containsSameRepoGuard(expr)).toBe(true);
    });

    it("smoke keeps needs: migrate (fork path fails closed instead of G skip)", () => {
      expect(needsList(jobFor("smoke"))).toContain("migrate");
      const expr = ifExpression(jobFor("smoke"));

      expect(expr.length > 0 && containsSameRepoGuard(expr)).toBe(false);
    });

    it("migrate does not skip fork PRs via G (required checks fail closed instead)", () => {
      const expr = ifExpression(jobFor("migrate"));

      expect(expr.length > 0 && containsSameRepoGuard(expr)).toBe(false);
    });
  });

  describe("(e) required migrate/smoke fail closed on fork PRs (spec rev 3)", () => {
    it.each(FORK_REJECT_REQUIRED)(
      "%s uses hosted Ubuntu and fails with maintainer message",
      (jobId) => {
        expect(requiredJobFailsClosedOnFork(jobFor(jobId))).toBe(true);
      },
    );
  });

  describe("(e) hosted gates fail closed when heavy needs skipped on fork", () => {
    it("e2e-smoke-gate runs whenever the long tests do and needs all eight database jobs, smoke and browser smoke", () => {
      expect(
        isQueueGateExpression(ifExpression(jobFor("e2e-smoke-gate"))),
      ).toBe(true);
      expect(needsList(jobFor("e2e-smoke-gate"))).toEqual(SMOKE_GATE_NEEDS);
    });

    it("e2e-smoke-gate fails closed when test-e2e-smoke was skipped", () => {
      expect(
        hostedGateFailsClosedWhenHeavyNeedsSkipped(jobFor("e2e-smoke-gate"), [
          "test-e2e-smoke",
        ]),
      ).toBe(true);
    });

    it("integration-gate runs whenever the long tests do and needs migrate, smoke, e2e-smoke-gate", () => {
      expect(
        isQueueGateExpression(ifExpression(jobFor("integration-gate"))),
      ).toBe(true);
      expect(needsList(jobFor("integration-gate"))).toEqual([
        "migrate",
        "smoke",
        "e2e-smoke-gate",
      ]);
    });

    it("integration-gate fails closed when fork-driven dependencies were skipped", () => {
      expect(
        hostedGateFailsClosedWhenHeavyNeedsSkipped(jobFor("integration-gate"), [
          "migrate",
          "smoke",
          "e2e-smoke-gate",
        ]),
      ).toBe(true);
    });
  });

  describe("fork safety: hosted jobs retain the original trust boundary", () => {
    const selfHosted = jobIds.filter((jobId) => isSelfHostedJob(jobFor(jobId)));

    it("discovery finds no self-hosted jobs; all five former local jobs are present and literal hosted", () => {
      expect(selfHosted).toEqual([]);

      for (const jobId of MOVED_JOBS) {
        expect(jobFor(jobId)).toBeDefined();
        expect(jobRunsOn(jobFor(jobId))).toBe("ubuntu-latest");
      }
    });

    it.each(
      MOVED_JOBS.map((jobId) => {
        const forkReachable = FORK_REJECT_REQUIRED.includes(jobId);

        return [
          jobId,
          forkReachable
            ? "run on hosted ubuntu-* and fail closed at step 0"
            : "skip it",
          forkReachable,
        ] as const;
      }),
    )(
      "%s: fork events %s; same-repo events use hosted Ubuntu",
      (jobId, _description, forkReachable) => {
        const report = analyzeSelfHostedForkSafety(jobFor(jobId));
        expect(report.problems).toEqual([]);
        expect(report.runsForSomeSameRepo).toBe(true);
        expect(report.forkReachable).toBe(forkReachable);
        expect(report.runsForEveryFork).toBe(forkReachable);

        expect(!forkReachable || forkRejectStepIndex(jobFor(jobId)) === 0).toBe(
          true,
        );
      },
    );
  });

  describe("fork fail message is exact (spec rev 3 required checks)", () => {
    it("uses the prescribed maintainer message text from spec rev 3", () => {
      expect(FORK_FAIL_MESSAGE).toBe("fork PRs need a maintainer to run CI");
    });
  });
});
