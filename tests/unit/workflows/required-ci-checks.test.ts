/**
 * A required status check must not be able to pass while the work it stands
 * for failed. This replaces the retired workflow fingerprints (#2706): it
 * reads the workflow structure, so comments, reordering and new steps pass,
 * while making a required job non-blocking fails.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";

import {
  API_CONTRACT,
  CI,
  CII,
  FIXED_MEMBERS,
  LOCAL_SUPABASE,
  REQUIRED_CHECKS,
  requiredCheckProblems,
} from "../helpers/required-ci-checks";
import type { Workflows } from "../helpers/required-ci-checks";
import { MAIL_GATE, MAIL_GATE_NEEDS } from "../helpers/local-supabase-steps";
import {
  FORK_FAIL_MESSAGE,
  FORK_REJECT_IF,
  QUEUE_GATE_IF,
  QUEUE_TEST_GUARD,
  loadWorkflowDocument,
  loadWorkflowJobs,
  parseWorkflowSource,
} from "../helpers/workflow-yaml";
import type { WorkflowJob, WorkflowStep } from "../helpers/workflow-yaml";

const CI_FIXTURE = `
jobs:
  compilation-plan:
    steps:
      - run: node plan.mjs
  lint:
    steps:
      - run: bun run lint
  typecheck:
    steps:
      - run: bun ci
      - name: Run affected typecheck on pull requests
        if: github.event_name == 'pull_request'
        run: bunx turbo run typecheck --affected
      - name: Run full typecheck on protected branch pushes
        if: github.event_name != 'pull_request'
        run: bun run typecheck
  test-unit:
    steps:
      - run: bun run test:unit
  shadscan-report:
    needs: [lint]
    uses: ./.github/workflows/shadscan.yml
  ci-gate:
    if: always()
    needs: [compilation-plan, lint, typecheck, test-unit]
    steps:
      - name: Validate
        env:
          CI_RESULTS: '{"plan":"\${{ needs.compilation-plan.result }}","lint":"\${{ needs.lint.result }}","typecheck":"\${{ needs.typecheck.result }}","unit":"\${{ needs.test-unit.result }}"}'
        run: node scripts/verify/ci-build-policy.mjs --gate
  ci-gate-comment:
    needs: [ci-gate]
    steps:
      - continue-on-error: true
        run: gh pr comment || true
`;

const CII_FIXTURE = `
jobs:
  migrate:
    steps:
      - name: Reject fork pull requests
        if: >-
          github.event_name == 'pull_request' &&
          github.event.pull_request.head.repo.full_name != github.repository
        run: |
          echo "fork PRs need a maintainer to run CI"
          exit 1
      - run: psql -f migrations.sql
      - name: Apply demo seed
        id: seed
        run: psql -f seed.sql
      - name: Verify tenant isolation (real stack)
        if: \${{ !cancelled() && steps.seed.outcome == 'success' }}
        run: bun x vitest run tests/unit/a.realstack.test.ts
  smoke:
    needs: migrate
    if: >-
      always() &&
      (needs.migrate.result == 'success' ||
        (github.event_name == 'pull_request' &&
          github.event.pull_request.head.repo.full_name != github.repository))
    steps:
      - run: bun run start
  test-e2e-smoke:
    needs: smoke
    steps:
      - run: bun run test:e2e:smoke
      - name: Show logs on failure
        if: failure()
        run: tail -n 50 dev.log || true
  test-e2e:
    needs: [smoke, test-e2e-smoke]
    continue-on-error: \${{ github.event_name == 'pull_request' }}
    steps:
      - run: bun run test:e2e || true
  migrate-release:
    steps:
      - run: bun run test
  migrate-program-1:
    steps:
      - run: bun run test
  migrate-program-2:
    steps:
      - run: bun run test
  migrate-program-3:
    steps:
      - run: bun run test
  migrate-program-4:
    steps:
      - run: bun run test
  migrate-program-5:
    steps:
      - run: bun run test
  migrate-program-6:
    steps:
      - run: bun run test
  e2e-smoke-gate:
    if: ${QUEUE_GATE_IF}
    needs: [migrate, migrate-release, migrate-program-1, migrate-program-2, migrate-program-3, migrate-program-4, migrate-program-5, migrate-program-6, smoke, test-e2e-smoke]
    steps:
      - run: |
          [ "\${{ needs.migrate.result }}" = success ] || exit 1
          [ "\${{ needs['migrate-release'].result }}" = success ] || exit 1
          [ "\${{ needs['migrate-program-1'].result }}" = success ] || exit 1
          [ "\${{ needs['migrate-program-2'].result }}" = success ] || exit 1
          [ "\${{ needs['migrate-program-3'].result }}" = success ] || exit 1
          [ "\${{ needs['migrate-program-4'].result }}" = success ] || exit 1
          [ "\${{ needs['migrate-program-5'].result }}" = success ] || exit 1
          [ "\${{ needs['migrate-program-6'].result }}" = success ] || exit 1
          [ "\${{ needs.smoke.result }}" = success ] || exit 1
          [ "\${{ needs['test-e2e-smoke'].result }}" = success ] || exit 1
`;

const API_CONTRACT_FIXTURE = `
jobs:
  api-contract:
    steps:
      - name: Reject fork pull requests
        if: >-
          github.event_name == 'pull_request' &&
          github.event.pull_request.head.repo.full_name != github.repository
        run: |
          echo "fork PRs need a maintainer to run CI"
          exit 1
      - run: node scripts/api-contract/stack.mjs test
      - name: Show PostgREST logs on failure
        if: failure()
        run: docker logs core-api-contract-rest || true
`;

const LOCAL_SUPABASE_FIXTURE = `
jobs:
  local-supabase:
    steps:
      - name: Reject fork pull requests
        if: >-
          github.event_name == 'pull_request' &&
          github.event.pull_request.head.repo.full_name != github.repository
        run: |
          echo "fork PRs need a maintainer to run CI"
          exit 1
      - name: Start the local Supabase stack
        id: stack
        run: bun run supabase -- start
      - name: Install PostgreSQL client
        id: psql
        run: bash scripts/github/install-postgresql-client.sh
      - name: Verify the local stack suites
        if: \${{ !cancelled() && steps.stack.outcome == 'success' && steps.psql.outcome == 'success' }}
        run: node scripts/github/run-local-stack-suites.mjs
      - name: Show Auth logs on failure
        if: failure()
        run: docker logs supabase_auth || true
  local-supabase-auth-mail-a:
    steps:
      - name: Start the local Supabase stack
        id: stack
        run: bun run supabase -- start
      - name: Install Playwright Chromium
        id: chromium
        if: \${{ !cancelled() && steps.stack.outcome == 'success' }}
        run: bash scripts/github/install-chromium.sh
      - name: Run the auth email round trips
        if: \${{ !cancelled() && steps.stack.outcome == 'success' && steps.chromium.outcome == 'success' }}
        run: bun run test:e2e:auth-mail a.spec.ts
  local-supabase-auth-mail-b-1:
    steps:
      - name: Run the auth email round trips
        run: bun run test:e2e:auth-mail b.spec.ts
  local-supabase-auth-mail-b-2:
    steps:
      - name: Run the auth email round trips
        run: bun run test:e2e:auth-mail c.spec.ts
  local-supabase-auth-mail-b-3:
    steps:
      - name: Run the auth email round trips
        run: bun run test:e2e:auth-mail d.spec.ts
  local-supabase-auth-mail-b-4:
    steps:
      - name: Run the auth email round trips
        run: bun run test:e2e:auth-mail e.spec.ts
  local-supabase-auth-mail-b-5:
    steps:
      - name: Run the auth email round trips
        run: bun run test:e2e:auth-mail f.spec.ts
  local-supabase-journey:
    steps:
      - name: Follow one gift through the four surfaces
        run: node scripts/e2e/run-one-gift.mjs
  local-supabase-auth-mail-b:
    if: ${QUEUE_GATE_IF}
    needs: [local-supabase-auth-mail-b-1, local-supabase-auth-mail-b-2, local-supabase-auth-mail-b-3, local-supabase-auth-mail-b-4, local-supabase-auth-mail-b-5, local-supabase-journey]
    steps:
      - run: |
          [ "\${{ needs['local-supabase-auth-mail-b-1'].result }}" = success ] || exit 1
          [ "\${{ needs['local-supabase-auth-mail-b-2'].result }}" = success ] || exit 1
          [ "\${{ needs['local-supabase-auth-mail-b-3'].result }}" = success ] || exit 1
          [ "\${{ needs['local-supabase-auth-mail-b-4'].result }}" = success ] || exit 1
          [ "\${{ needs['local-supabase-auth-mail-b-5'].result }}" = success ] || exit 1
          [ "\${{ needs['local-supabase-journey'].result }}" = success ] || exit 1
`;

const fixture = (): Workflows => ({
  [CI]: parseWorkflowSource(CI_FIXTURE),
  [CII]: parseWorkflowSource(CII_FIXTURE),
  [API_CONTRACT]: parseWorkflowSource(API_CONTRACT_FIXTURE),
  [LOCAL_SUPABASE]: parseWorkflowSource(LOCAL_SUPABASE_FIXTURE),
});

const jobOf = (w: Workflows, file: string, id: string): WorkflowJob => {
  const doc = w[file];

  if (!doc?.jobs) {
    throw new Error(`Missing workflow jobs for ${file}`);
  }

  const job = doc.jobs[id];

  if (!job) {
    throw new Error(`Missing job ${id} in ${file}`);
  }

  return job;
};

const problemsAfter = (mutate: (w: Workflows) => void): string[] => {
  const w = fixture();
  mutate(w);

  return requiredCheckProblems(w);
};

describe("requiredCheckProblems (fixtures)", () => {
  it("a sound pair of workflows has no problems", () => {
    expect(requiredCheckProblems(fixture())).toEqual([]);
  });

  describe("a required job or a job it needs is non-blocking", () => {
    it.each([
      [CII, "migrate"],
      [CII, "smoke"],
      [CII, "test-e2e-smoke"],
      [CII, "e2e-smoke-gate"],
      [CI, "ci-gate"],
      [CI, "lint"],
      [API_CONTRACT, "api-contract"],
      [LOCAL_SUPABASE, "local-supabase"],
      [LOCAL_SUPABASE, "local-supabase-auth-mail-a"],
      [LOCAL_SUPABASE, "local-supabase-auth-mail-b"],
      [LOCAL_SUPABASE, "local-supabase-auth-mail-b-1"],
      [LOCAL_SUPABASE, "local-supabase-auth-mail-b-2"],
      [LOCAL_SUPABASE, "local-supabase-auth-mail-b-3"],
      [LOCAL_SUPABASE, "local-supabase-auth-mail-b-4"],
      [LOCAL_SUPABASE, "local-supabase-auth-mail-b-5"],
      [LOCAL_SUPABASE, "local-supabase-journey"],
    ])("%s %s with continue-on-error: true", (file, id) => {
      const problems = problemsAfter((w) => {
        jobOf(w, file, id)["continue-on-error"] = true;
      });

      expect(problems).toEqual([
        expect.stringMatching(new RegExp(`\\b${id}\\b.*continue-on-error`)),
      ]);
    });

    it("an expression-valued continue-on-error on a needed job", () => {
      const problems = problemsAfter((w) => {
        jobOf(w, CII, "test-e2e-smoke")["continue-on-error"] =
          `\${{ github.event_name == 'push' }}`;
      });

      expect(problems).toEqual([
        expect.stringMatching(/test-e2e-smoke.*continue-on-error/),
      ]);
    });

    it("a step with continue-on-error in a job ci-gate needs", () => {
      const problems = problemsAfter((w) => {
        const entry = jobOf(w, CI, "test-unit").steps?.[0];
        assert.isDefined(entry);
        entry["continue-on-error"] = true;
      });

      expect(problems).toEqual([
        expect.stringMatching(/test-unit.*step.*continue-on-error/),
      ]);
    });

    it("continue-on-error: false is allowed", () => {
      const problems = problemsAfter((w) => {
        jobOf(w, CII, "migrate")["continue-on-error"] = false;
        const entry1 = jobOf(w, CII, "migrate").steps?.[3];
        assert.isDefined(entry1);
        entry1["continue-on-error"] = false;
      });

      expect(problems).toEqual([]);
    });
  });

  describe("a run line swallows failure", () => {
    it.each(["|| true", "|| :", "|| exit 0", "||true"])(
      "a smoke step ending in %s",
      (tail) => {
        const problems = problemsAfter((w) => {
          const entry2 = jobOf(w, CII, "smoke").steps?.[0];
          assert.isDefined(entry2);
          entry2.run = `bun run start ${tail}`;
        });

        expect(problems).toEqual([
          expect.stringMatching(/smoke.*swallows failure/),
        ]);
      },
    );

    it("a swallowed line inside a multi-line real-stack step", () => {
      const problems = problemsAfter((w) => {
        const entry3 = jobOf(w, CII, "migrate").steps?.[3];
        assert.isDefined(entry3);
        entry3.run =
          "set -e\nbun x vitest run tests/unit/a.realstack.test.ts || true\necho done";
      });

      expect(problems).toEqual([
        expect.stringMatching(/migrate.*swallows failure/),
      ]);
    });

    // #2706 review: each of these passed the end-of-line pattern.
    it.each([
      "bun run start || true # flaky",
      "(bun run start || true)",
      "bun run start || echo failed",
      "bun run start || printf 'start failed\\n'",
      "bun run start || /bin/true",
      "bun run start; true",
      "bun run start || true; echo ok",
      "set +e\nbun run start",
      "set +o errexit\nbun run start",
      "bun run start || { echo failed; }",
      "bun run start ||\n  true",
      "bun run start \\\n  || true",
      "bun run start 2>&1 || true",
      // #2716 review: a bare exit after a command that succeeded exits 0.
      "bun run start || { echo failed; exit; }",
      "bun run start || (echo failed; exit)",
      // Bash -e does not stop at a failure inside an && list, so a later
      // `; true` does swallow it.
      "bun run start && echo started; true",
      // #2716 review round 2: quote removal makes these a status of 0.
      'bun run start || { echo failed; exit "0"; }',
      'bun run start || exit "0"',
      "bun run start; exit '0'",
    ])("a smoke step running %j", (run) => {
      const problems = problemsAfter((w) => {
        const entry4 = jobOf(w, CII, "smoke").steps?.[0];
        assert.isDefined(entry4);
        entry4.run = run;
      });

      expect(problems).toEqual([
        expect.stringMatching(/smoke.*swallows failure/),
      ]);
    });

    it.each([
      "bun run start || exit 1",
      "bun run start || exit",
      // A bare exit first in the group still carries the failed status.
      "bun run start || { exit; }",
      'bun run start || { echo "start failed"; exit 1; }',
      'bun run start || { echo failed; exit "1"; }',
      "bun run start || exit '1'",
      "bun run start || {\n  echo start failed\n  exit 1\n}",
      "bun run start || (echo failed; false)",
      'echo "a || true" && bun run start',
      "bun run start # || true",
      'if [ "$a" = b ] || [ "$c" = d ]; then exit 1; fi',
      "[[ $a == b || $c == d ]] && bun run start",
      `echo "\${{ needs.migrate.result || 'none' }}"\nbun run start`,
      "bun run start\nexit 0",
    ])("a smoke step running %j is allowed", (run) => {
      const problems = problemsAfter((w) => {
        const entry5 = jobOf(w, CII, "smoke").steps?.[0];
        assert.isDefined(entry5);
        entry5.run = run;
      });

      expect(problems).toEqual([]);
    });

    it("`|| exit 1` and a failure()-only diagnostic step are allowed", () => {
      // The fixture's e2e-smoke-gate uses `|| exit 1`, and its
      // test-e2e-smoke log step (if: failure()) ends in `|| true`.
      expect(requiredCheckProblems(fixture())).toEqual([]);
    });

    it.each([
      ["failure() || cancelled()", 0],
      ["failure() || success()", 1],
      ["failure() || !cancelled()", 1],
      ["cancelled()", 2],
    ])("a log step that ends in `|| true` under %s", (condition, count) => {
      const problems = problemsAfter((w) => {
        const log = jobOf(w, CII, "test-e2e-smoke").steps?.find(
          (step) => step.if === "failure()",
        );

        assert.isDefined(log);
        log.if = `\${{ ${condition} }}`;
      });

      expect(problems).toHaveLength(count);
    });
  });

  describe("a step or a required job can be skipped", () => {
    it.each<[string, WorkflowStep["if"]]>([
      ["if: false", false],
      [`if: \${{ false }}`, `\${{ false }}`],
      ["a condition no modelled event meets", "github.event_name == 'release'"],
      ["!always()", `\${{ !always() }}`],
    ])("a real-stack step with %s never runs", (_label, condition) => {
      const problems = problemsAfter((w) => {
        const entry6 = jobOf(w, CII, "migrate").steps?.[3];
        assert.isDefined(entry6);
        entry6.if = condition;
      });

      expect(problems).toEqual([
        expect.stringMatching(/migrate.*Verify tenant isolation.*never runs/),
      ]);
    });

    it("a step that never runs in a job ci-gate needs", () => {
      const problems = problemsAfter((w) => {
        const entry7 = jobOf(w, CI, "test-unit").steps?.[0];
        assert.isDefined(entry7);
        entry7.if = false;
      });

      expect(problems).toEqual([
        expect.stringMatching(/test-unit.*never runs/),
      ]);
    });

    it("event-scoped, always() and fork-reject steps are allowed", () => {
      const problems = problemsAfter((w) => {
        const entry8 = jobOf(w, CII, "smoke").steps?.[0];
        assert.isDefined(entry8);
        entry8.if = "always()";
      });

      expect(problems).toEqual([]);
    });

    it.each<[string, WorkflowJob["if"]]>([
      ["if: false", false],
      ["pull requests only", "github.event_name == 'pull_request'"],
      ["no merge queue", "github.event_name != 'merge_group'"],
      ["an unmodelled context", "vars.RUN_MIGRATE == 'true'"],
    ])("a job-level %s on migrate", (_label, condition) => {
      const problems = problemsAfter((w) => {
        jobOf(w, CII, "migrate").if = condition;
      });

      expect(problems).toEqual([expect.stringMatching(/migrate.*job if/)]);
    });

    const DEFERRED = [
      [CII, "migrate"],
      [API_CONTRACT, "api-contract"],
      [LOCAL_SUPABASE, "local-supabase"],
      [LOCAL_SUPABASE, "local-supabase-auth-mail-a"],
    ] as const;

    it.each(DEFERRED)("%s %s may leave its work to the queue", (file, id) => {
      expect(
        problemsAfter((w) => {
          jobOf(w, file, id).if = QUEUE_TEST_GUARD;
        }),
      ).toEqual([]);
    });

    it.each(
      DEFERRED.flatMap(([file, id]) =>
        [
          "github.event_name != 'pull_request'",
          "github.event_name != 'pull_request' || github.base_ref == 'production'",
          "github.event_name != 'pull_request' || vars.BYPASS == 'true'",
        ].map((condition) => [id, condition, file] as const),
      ),
    )(
      "%s skipped by a looser rule than the queue's: %s",
      (id, condition, file) => {
        expect(
          problemsAfter((w) => {
            jobOf(w, file, id).if = condition;
          }),
        ).toEqual([expect.stringMatching(new RegExp(`${id}: job if`))]);
      },
    );

    it("the queue rule on a required job that is not one of the long tests", () => {
      expect(
        problemsAfter((w) => {
          jobOf(w, CII, "smoke").if = QUEUE_TEST_GUARD;
        }),
      ).toEqual([expect.stringMatching(/smoke: job if skips/)]);
    });

    it("a job-level condition that skips smoke on pushes", () => {
      const problems = problemsAfter((w) => {
        jobOf(w, CII, "smoke").if =
          "always() && needs.migrate.result == 'success' && github.event_name != 'push'";
      });

      expect(problems).toEqual([expect.stringMatching(/smoke.*job if/)]);
    });

    it.each([
      [CII, "migrate"],
      [CII, "test-e2e-smoke"],
      [CI, "lint"],
    ])("%s %s turned into a reusable-workflow call", (file, id) => {
      const problems = problemsAfter((w) => {
        const job = jobOf(w, file, id);
        delete job.steps;
        job.uses = `./.github/workflows/${id}.yml`;
      });

      expect(problems).toEqual([
        expect.stringMatching(new RegExp(`\\b${id}\\b.*reusable workflow`)),
      ]);
    });
  });

  describe("a step of a required job is skipped on a develop event", () => {
    it.each<[string, string, RegExp]>([
      [
        "skips pull requests",
        "github.event_name != 'pull_request'",
        /pull_request same-repo -> develop/,
      ],
      ["skips pushes", "github.event_name == 'pull_request'", /push develop/],
      [
        "skips the merge queue",
        "github.event_name != 'merge_group'",
        /merge_group develop/,
      ],
      [
        "runs on pushes and pull requests only",
        "github.event_name == 'push' || github.event_name == 'pull_request'",
        /merge_group develop/,
      ],
      [
        "runs on pushes to the develop ref only",
        "github.event_name == 'push' && github.ref == 'refs/heads/develop'",
        /pull_request same-repo -> develop/,
      ],
    ])("a lint step that %s", (_label, condition, event) => {
      const problems = problemsAfter((w) => {
        const step = jobOf(w, CI, "lint").steps?.[0];
        assert.isDefined(step);
        step.if = condition;
      });

      expect(problems).toEqual([
        expect.stringMatching(
          new RegExp(`ci\\.yml lint: step .* is skipped on ${event.source}`),
        ),
      ]);
    });

    it("a real-stack step that skips pushes once the seed succeeded", () => {
      const problems = problemsAfter((w) => {
        const step = jobOf(w, CII, "migrate").steps?.[3];
        assert.isDefined(step);
        step.if = `\${{ !cancelled() && steps.seed.outcome == 'success' && github.event_name != 'push' }}`;
      });

      expect(problems).toEqual([
        expect.stringMatching(
          /migrate: step "Verify tenant isolation.*is skipped on push develop/,
        ),
      ]);
    });

    it.each<[string, string]>([
      [
        "a step that comes after it",
        `\${{ !cancelled() && steps.later.outcome == 'success' }}`,
      ],
      [
        "a step id the job does not have",
        `\${{ !cancelled() && steps.sead.outcome == 'success' }}`,
      ],
      ["a step output", `\${{ steps.seed.outputs.ready == 'true' }}`],
      ["an unmodelled context", `\${{ vars.RUN_ISOLATION == 'true' }}`],
    ])("a real-stack step whose condition reads %s", (_label, condition) => {
      const problems = problemsAfter((w) => {
        const steps = jobOf(w, CII, "migrate").steps;
        assert.isDefined(steps?.[3]);
        steps[3].if = condition;
        steps.push({ name: "Later", id: "later", run: "true" });
      });

      expect(problems).toEqual([
        expect.stringMatching(
          /migrate: step "Verify tenant isolation.*cannot be shown to run on every develop event/,
        ),
      ]);
    });

    it("pins the members a develop condition may read, by event", () => {
      expect(FIXED_MEMBERS).toEqual({
        pull_request: [
          "github.event_name",
          "github.repository",
          "github.base_ref",
          "github.event.pull_request.head.repo.full_name",
        ],
        push: [
          "github.event_name",
          "github.repository",
          "github.base_ref",
          "github.ref",
          "github.ref_name",
        ],
        merge_group: [
          "github.event_name",
          "github.repository",
          "github.base_ref",
        ],
      });
    });

    describe("a condition that reads a value one develop event does not fix", () => {
      it.each<[string, string, string, number, string]>([
        [
          "1d",
          API_CONTRACT,
          "api-contract",
          1,
          "github.head_ref != 'renovate/x'",
        ],
        [
          "1d2",
          CI,
          "lint",
          0,
          `\${{ !startsWith(github.head_ref, 'renovate/') }}`,
        ],
        [
          "1d3",
          LOCAL_SUPABASE,
          "local-supabase-auth-mail-a",
          2,
          `\${{ !cancelled() && steps.stack.outcome == 'success' && steps.chromium.outcome == 'success' && !startsWith(github.head_ref, 'renovate/') }}`,
        ],
        [
          "1d4",
          CII,
          "migrate",
          3,
          `\${{ !cancelled() && steps.seed.outcome == 'success' && github.head_ref != 'hotfix' }}`,
        ],
        [
          "1r",
          CI,
          "lint",
          0,
          `\${{ !contains(github.ref, 'gh-readonly-queue/develop/pr-42-') }}`,
        ],
        [
          "1s2",
          CI,
          "lint",
          0,
          "github.event_name != 'pull_request' || github.event.pull_request.number != 4242",
        ],
        ["the actor", CI, "lint", 0, "github.actor != 'dependabot[bot]'"],
        ["a variable", CI, "lint", 0, "vars.SKIP_LINT != 'true'"],
      ])("%s", (_label, file, id, index, condition) => {
        const problems = problemsAfter((w) => {
          const step = jobOf(w, file, id).steps?.[index];
          assert.isDefined(step);
          step.if = condition;
        });

        expect(problems).toEqual([
          expect.stringMatching(
            new RegExp(
              `${id}: step .* cannot be shown to run on every develop event \\(reads (github\\.\\S+|vars)\\)`,
            ),
          ),
        ]);
      });

      it("a job-level condition on api-contract (1o2)", () => {
        const problems = problemsAfter((w) => {
          jobOf(w, API_CONTRACT, "api-contract").if =
            "github.head_ref != 'renovate/x'";
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /api-contract: job if cannot be shown to run on develop \(reads github\.head_ref\)/,
          ),
        ]);
      });
    });

    describe("a step that reads the outcome of an earlier step that does not run", () => {
      it("the contract tests after the fork reject (1t)", () => {
        const problems = problemsAfter((w) => {
          const steps = jobOf(w, API_CONTRACT, "api-contract").steps;
          assert.isDefined(steps?.[0]);
          assert.isDefined(steps[1]);
          steps[0].id = "reject";
          steps[1].if = "steps.reject.outcome == 'success'";
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /api-contract: step .* is skipped on pull_request same-repo -> develop/,
          ),
        ]);
      });

      it("a migrate proof after the fork reject (review probe)", () => {
        const problems = problemsAfter((w) => {
          const steps = jobOf(w, CII, "migrate").steps;
          assert.isDefined(steps?.[0]);
          assert.isDefined(steps[3]);
          steps[0].id = "reject";
          steps[3].if = `\${{ !cancelled() && steps.seed.outcome == 'success' && steps.reject.outcome == 'success' }}`;
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /migrate: step "Verify tenant isolation.*is skipped on pull_request same-repo -> develop/,
          ),
        ]);
      });

      it("the local stack suites after the fork reject (1t2)", () => {
        const problems = problemsAfter((w) => {
          const steps = jobOf(w, LOCAL_SUPABASE, "local-supabase").steps;
          assert.isDefined(steps?.[0]);
          assert.isDefined(steps[3]);
          steps[0].id = "reject";
          steps[3].if = `\${{ !cancelled() && steps.stack.outcome == 'success' && steps.psql.outcome == 'success' && steps.reject.outcome == 'success' }}`;
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /local-supabase: step "Verify the local stack suites" is skipped on pull_request same-repo -> develop/,
          ),
        ]);
      });

      it("the full typecheck after the affected one (1u)", () => {
        const problems = problemsAfter((w) => {
          const steps = jobOf(w, CI, "typecheck").steps;
          assert.isDefined(steps?.[1]);
          assert.isDefined(steps[2]);
          steps[1].id = "affected";
          steps[2].if =
            "github.event_name != 'pull_request' && steps.affected.outcome == 'success'";
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /typecheck: no step of .* runs on push develop/,
          ),
        ]);
      });

      it("a step after the full typecheck (review probe)", () => {
        const problems = problemsAfter((w) => {
          const steps = jobOf(w, CI, "typecheck").steps;
          assert.isDefined(steps?.[2]);
          steps[2].id = "full";
          steps.push({
            name: "Check the toolchain",
            if: `\${{ !cancelled() && steps.full.outcome == 'success' }}`,
            run: "node scripts/verify/typescript-toolchain.mjs",
          });
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /typecheck: step "Check the toolchain" is skipped on pull_request same-repo -> develop/,
          ),
        ]);
      });

      it("the contract tests after a failure()-only step (1v)", () => {
        const problems = problemsAfter((w) => {
          const steps = jobOf(w, API_CONTRACT, "api-contract").steps;
          assert.isDefined(steps?.[1]);
          steps[1].if = "steps.diag.outcome == 'success'";
          steps.splice(1, 0, {
            name: "Diagnose",
            id: "diag",
            if: "failure()",
            run: "docker ps",
          });
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /api-contract: step .* is skipped on pull_request same-repo -> develop/,
          ),
        ]);
      });

      it("an earlier step whose own condition cannot be judged", () => {
        const problems = problemsAfter((w) => {
          const steps = jobOf(w, CII, "migrate").steps;
          assert.isDefined(steps?.[2]);
          assert.isDefined(steps[3]);
          steps[2].if = `\${{ vars.SEED == 'true' }}`;
          steps[3].if = `\${{ !cancelled() && steps.seed.outcome == 'success' }}`;
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /migrate: step "Apply demo seed" cannot be shown to run on every develop event/,
          ),
          expect.stringMatching(
            /migrate: step "Verify tenant isolation.*cannot be shown to run on every develop event/,
          ),
        ]);
      });
    });

    it("an auth-mail step that also needs a step id the job does not have", () => {
      const problems = problemsAfter((w) => {
        const job = jobOf(w, LOCAL_SUPABASE, "local-supabase-auth-mail-a");
        const step = job.steps?.[2];

        assert.isDefined(step);
        step.if = `\${{ !cancelled() && steps.stack.outcome == 'success' && steps.psql.outcome == 'success' }}`;
      });

      expect(problems).toEqual([
        expect.stringMatching(
          /local-supabase-auth-mail-a: step "Run the auth email round trips".*cannot be shown/,
        ),
      ]);
    });

    describe("the affected and full typecheck pair", () => {
      const AFFECTED = 1;
      const FULL = 2;
      const AFFECTED_NAME = "Run affected typecheck on pull requests";
      const FULL_NAME = "Run full typecheck on protected branch pushes";

      it.each([
        ["workflow_dispatch", "pull_request same-repo -> develop"],
        ["merge_group", "pull_request same-repo -> develop"],
      ])(
        "a second step under the full step's name, scoped to %s",
        (event, skippedOn) => {
          const problems = problemsAfter((w) => {
            jobOf(w, CI, "typecheck").steps?.push({
              name: FULL_NAME,
              if: `github.event_name == '${event}'`,
              run: "bun run build",
            });
          });

          expect(problems).toEqual([
            expect.stringMatching(
              new RegExp(
                `typecheck: step "${FULL_NAME}" is skipped on pull_request`,
              ),
            ),
            expect.stringMatching(
              new RegExp(
                `typecheck: step "${FULL_NAME}" is skipped on ${skippedOn.replace(">", "\\>")}`,
              ),
            ),
            expect.stringMatching(
              new RegExp(
                `typecheck: event alternative step "${FULL_NAME}" is carried by 2 steps`,
              ),
            ),
          ]);
        },
      );

      it("a work step renamed to the affected step's name and scoped to pull requests", () => {
        const problems = problemsAfter((w) => {
          const step = jobOf(w, CI, "typecheck").steps?.[0];
          assert.isDefined(step);
          step.name = AFFECTED_NAME;
          step.if = "github.event_name == 'pull_request'";
        });

        expect(problems).toEqual([
          expect.stringMatching(
            new RegExp(
              `typecheck: step "${AFFECTED_NAME}" is skipped on push develop`,
            ),
          ),
          expect.stringMatching(
            new RegExp(
              `typecheck: step "${AFFECTED_NAME}" is skipped on push develop`,
            ),
          ),
          expect.stringMatching(
            new RegExp(
              `typecheck: event alternative step "${AFFECTED_NAME}" is carried by 2 steps`,
            ),
          ),
        ]);
      });

      it("both steps scoped to pull requests leave pushes unchecked", () => {
        const problems = problemsAfter((w) => {
          const step = jobOf(w, CI, "typecheck").steps?.[FULL];
          assert.isDefined(step);
          step.if = "github.event_name == 'pull_request'";
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /ci\.yml typecheck: no step of "Run affected typecheck on pull requests", "Run full typecheck on protected branch pushes" runs on push develop/,
          ),
        ]);
      });

      it("the full step dropped", () => {
        const problems = problemsAfter((w) => {
          jobOf(w, CI, "typecheck").steps?.splice(FULL, 1);
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /ci\.yml typecheck: event alternative step "Run full typecheck on protected branch pushes" is missing/,
          ),
        ]);
      });

      it("the affected step renamed out of the pair", () => {
        const problems = problemsAfter((w) => {
          const step = jobOf(w, CI, "typecheck").steps?.[AFFECTED];
          assert.isDefined(step);
          step.name = "Typecheck on pull requests";
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /typecheck: step "Typecheck on pull requests" is skipped on push develop/,
          ),
          expect.stringMatching(
            /typecheck: event alternative step "Run affected typecheck on pull requests" is missing/,
          ),
        ]);
      });

      it("a lint step with the pair's condition is not part of the pair", () => {
        const problems = problemsAfter((w) => {
          const step = jobOf(w, CI, "lint").steps?.[0];
          assert.isDefined(step);
          step.name = "Run full typecheck on protected branch pushes";
          step.if = "github.event_name != 'pull_request'";
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /ci\.yml lint: step "Run full typecheck on protected branch pushes" is skipped on pull_request/,
          ),
        ]);
      });
    });

    describe("fork rejection", () => {
      it("a work step behind the fork-only guard", () => {
        const problems = problemsAfter((w) => {
          const step = jobOf(w, API_CONTRACT, "api-contract").steps?.[1];
          assert.isDefined(step);
          step.if = FORK_REJECT_IF;
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /api-contract: step .* is skipped on pull_request same-repo -> develop/,
          ),
        ]);
      });

      it("a reject step whose body no longer fails", () => {
        const problems = problemsAfter((w) => {
          const step = jobOf(w, CII, "migrate").steps?.[0];
          assert.isDefined(step);
          step.run = 'echo "fork PRs need a maintainer to run CI"';
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /migrate: step "Reject fork pull requests" is skipped on pull_request same-repo -> develop/,
          ),
        ]);
      });

      it.each([
        [
          "work before exit 1",
          `echo "${FORK_FAIL_MESSAGE}"\nbun x vitest run tests/unit/a.realstack.test.ts\nexit 1`,
        ],
        [
          "work in place of the message",
          "node scripts/github/run-local-stack-suites.mjs\nexit 1",
        ],
        ["exit 0 before exit 1", `echo "${FORK_FAIL_MESSAGE}"\nexit 0\nexit 1`],
        ["another message", 'echo "forks are welcome"\nexit 1'],
      ])(
        "a reject step whose body is not the pinned two lines: %s",
        (_label, run) => {
          const problems = problemsAfter((w) => {
            const step = jobOf(w, CII, "migrate").steps?.[0];
            assert.isDefined(step);
            step.run = run;
          });

          expect(problems).toEqual([
            expect.stringMatching(
              /migrate: step "Reject fork pull requests" is skipped on pull_request same-repo -> develop/,
            ),
          ]);
        },
      );

      it("the pinned two lines, with or without a trailing newline", () => {
        const problems = problemsAfter((w) => {
          const step = jobOf(w, CII, "migrate").steps?.[0];
          assert.isDefined(step);
          step.run = `echo "${FORK_FAIL_MESSAGE}"\nexit 1`;
        });

        expect(problems).toEqual([]);
      });
    });
  });

  describe("a gate stops gating", () => {
    it("ci-gate drops a job it is meant to gate", () => {
      const problems = problemsAfter((w) => {
        jobOf(w, CI, "ci-gate").needs = ["compilation-plan", "test-unit"];
      });

      expect(problems).toContainEqual(
        expect.stringMatching(/ci-gate does not need lint/),
      );
    });

    it("a new ci.yml job that ci-gate does not need", () => {
      const problems = problemsAfter((w) => {
        const ciDoc = w[CI];
        assert.isDefined(ciDoc?.jobs);
        ciDoc.jobs.format = { steps: [{ run: "bun run format:check" }] };
      });

      expect(problems).toEqual([
        expect.stringMatching(/ci-gate does not need format/),
      ]);
    });

    it("ci-gate needs a job but never reads its result", () => {
      const problems = problemsAfter((w) => {
        const step = jobOf(w, CI, "ci-gate").steps?.[0];
        assert.isDefined(step);
        step.env = {
          CI_RESULTS: `{"plan":"\${{ needs.compilation-plan.result }}","typecheck":"\${{ needs.typecheck.result }}","unit":"\${{ needs.test-unit.result }}"}`,
        };
      });

      expect(problems).toEqual([
        expect.stringMatching(/ci-gate never reads needs\.lint\.result/),
      ]);
    });

    // #2716 review: reading a result in a log line does not make the gate
    // fail. The gate script is run for each outcome of the jobs it gates.
    it.each([
      [
        "only logs the results",
        `echo "migrate: \${{ needs.migrate.result }}"\necho "smoke: \${{ needs.smoke.result }}"\necho "test-e2e-smoke: \${{ needs['test-e2e-smoke'].result }}"`,
      ],
      [
        "tests a result but never exits non-zero",
        `[ "\${{ needs.migrate.result }}" = success ] || exit 1\n[ "\${{ needs.smoke.result }}" = success ] || exit 1\nif [ "\${{ needs['test-e2e-smoke'].result }}" != success ]; then echo "E2E smoke failed"; fi`,
      ],
    ])("e2e-smoke-gate %s", (_label, run) => {
      const problems = problemsAfter((w) => {
        const step = jobOf(w, CII, "e2e-smoke-gate").steps?.[0];
        assert.isDefined(step);

        assert.isDefined(step.run);

        const shardChecks = step.run
          .split("\n")
          .filter((line) => line.includes("needs['migrate-"));

        step.run = [...shardChecks, run].join("\n");
      });

      expect(problems).toContainEqual(
        expect.stringMatching(
          /e2e-smoke-gate: gate passes when test-e2e-smoke failure/,
        ),
      );
    });

    // #2716 review round 2: the positive control. A gate that always fails
    // reads every result but blocks a healthy merge.
    it("e2e-smoke-gate fails even when every job it gates succeeded", () => {
      const problems = problemsAfter((w) => {
        const step = jobOf(w, CII, "e2e-smoke-gate").steps?.[0];
        assert.isDefined(step);
        step.run = `${String(step.run)}\nexit 1`;
      });

      expect(problems).toEqual([
        expect.stringMatching(
          /e2e-smoke-gate: gate does not pass when every need succeeded/,
        ),
      ]);
    });

    it("e2e-smoke-gate drops test-e2e-smoke", () => {
      const problems = problemsAfter((w) => {
        jobOf(w, CII, "e2e-smoke-gate").needs = ["migrate", "smoke"];
      });

      expect(problems).toContainEqual(
        expect.stringMatching(/e2e-smoke-gate does not need test-e2e-smoke/),
      );
    });

    it.each(MAIL_GATE_NEEDS)(
      "local-supabase-auth-mail-b passes although %s did not succeed",
      (id) => {
        const problems = problemsAfter((w) => {
          const step = jobOf(w, LOCAL_SUPABASE, MAIL_GATE).steps?.[0];
          assert.isDefined(step?.run);
          step.run = step.run
            .split("\n")
            .map((line) =>
              line.includes(id) ? line.replace("|| exit 1", "|| exit 0") : line,
            )
            .join("\n");
        });

        for (const result of ["failure", "cancelled", "skipped"]) {
          expect(problems).toContainEqual(
            expect.stringContaining(
              `${MAIL_GATE}: gate passes when ${id} ${result}`,
            ),
          );
        }
      },
    );

    it.each(MAIL_GATE_NEEDS)(
      "local-supabase-auth-mail-b stops needing %s",
      (id) => {
        const problems = problemsAfter((w) => {
          jobOf(w, LOCAL_SUPABASE, MAIL_GATE).needs = MAIL_GATE_NEEDS.filter(
            (need) => need !== id,
          );
        });

        expect(problems).toEqual([
          expect.stringContaining(`${MAIL_GATE} does not need ${id}`),
        ]);
      },
    );

    it.each([["success()"], ["always()"], [QUEUE_TEST_GUARD]])(
      "local-supabase-auth-mail-b with the condition %s",
      (condition) => {
        const problems = problemsAfter((w) => {
          jobOf(w, LOCAL_SUPABASE, MAIL_GATE).if = condition;
        });

        expect(problems).toEqual([
          expect.stringMatching(
            /local-supabase-auth-mail-b.*not the merge-queue rule/,
          ),
        ]);
      },
    );

    it("a gate whose condition is not the merge-queue rule", () => {
      const problems = problemsAfter((w) => {
        jobOf(w, CII, "e2e-smoke-gate").if = "success()";
      });

      expect(problems).toEqual([
        expect.stringMatching(/e2e-smoke-gate.*not the merge-queue rule/),
      ]);
    });

    it("ci-gate skipped with the long tests, so a pull request has no blocking check", () => {
      const problems = problemsAfter((w) => {
        jobOf(w, CI, "ci-gate").if = QUEUE_GATE_IF;
      });

      expect(problems).toEqual([
        expect.stringMatching(/ci-gate.*not always\(\)/),
      ]);
    });
  });

  describe("a local action the guard does not read", () => {
    it("lint's work moved into a local composite action (3a)", () => {
      const problems = problemsAfter((w) => {
        const steps = jobOf(w, CI, "lint").steps;
        assert.isDefined(steps);
        steps[0] = { uses: "./.github/actions/boundary" };
      });

      expect(problems).toEqual([
        expect.stringMatching(
          /ci\.yml lint: step "\.\/\.github\/actions\/boundary" uses a local action the guard does not read/,
        ),
      ]);
    });

    it("a published action is not a local one", () => {
      const problems = problemsAfter((w) => {
        jobOf(w, CII, "smoke").steps?.unshift({
          uses: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
        });
      });

      expect(problems).toEqual([]);
    });
  });

  describe("a required context is reported by another job", () => {
    const shadow = { steps: [{ run: "echo ok" }] };

    it("api-contract renamed and a trivial job named api-contract (4c2)", () => {
      const problems = problemsAfter((w) => {
        const doc = w[API_CONTRACT];
        assert.isDefined(doc?.jobs);
        jobOf(w, API_CONTRACT, "api-contract").name = "api-contract-real";
        doc.jobs["api-contract-shadow"] = { ...shadow, name: "api-contract" };
      });

      expect(problems).toEqual([
        expect.stringMatching(
          /api-contract\.yml api-contract: reports the context "api-contract-real", not "api-contract"/,
        ),
        expect.stringMatching(
          /api-contract\.yml api-contract-shadow: also reports the required context "api-contract"/,
        ),
      ]);
    });

    it("ci-gate renamed and a job after it named ci-gate (4c3)", () => {
      const problems = problemsAfter((w) => {
        const doc = w[CI];
        assert.isDefined(doc?.jobs);
        jobOf(w, CI, "ci-gate").name = "ci-gate-real";
        doc.jobs["ci-gate-shadow"] = {
          ...shadow,
          name: "ci-gate",
          needs: ["ci-gate"],
          if: "always()",
        };
      });

      expect(problems).toEqual([
        expect.stringMatching(
          /ci\.yml ci-gate: reports the context "ci-gate-real", not "ci-gate"/,
        ),
        expect.stringMatching(
          /ci\.yml ci-gate-shadow: also reports the required context "ci-gate"/,
        ),
      ]);
    });

    it("smoke renamed and a job smoke in another workflow file (4c4)", () => {
      const problems = problemsAfter((w) => {
        jobOf(w, CII, "smoke").name = "smoke-real";
        w[".github/workflows/fake.yml"] = parseWorkflowSource(
          "jobs:\n  smoke:\n    steps:\n      - run: echo ok\n",
        );
      });

      expect(problems).toEqual([
        expect.stringMatching(
          /ci-integration\.yml smoke: reports the context "smoke-real", not "smoke"/,
        ),
        expect.stringMatching(
          /fake\.yml smoke: also reports the required context "smoke"/,
        ),
      ]);
    });

    it("a guarded job renamed by name:", () => {
      const problems = problemsAfter((w) => {
        jobOf(w, LOCAL_SUPABASE, "local-supabase-auth-mail-a").name =
          "Auth mail A";
      });

      expect(problems).toEqual([
        expect.stringMatching(
          /local-supabase-auth-mail-a: reports the context "Auth mail A", not "local-supabase-auth-mail-a"/,
        ),
      ]);
    });

    it("the gate over the split mail jobs renamed by name:", () => {
      const problems = problemsAfter((w) => {
        jobOf(w, LOCAL_SUPABASE, MAIL_GATE).name = "Auth mail B";
      });

      expect(problems).toContainEqual(
        expect.stringContaining(
          `${MAIL_GATE}: reports the context "Auth mail B", not "${MAIL_GATE}"`,
        ),
      );
    });

    it("a guarded job with a matrix", () => {
      const problems = problemsAfter((w) => {
        Object.assign(jobOf(w, API_CONTRACT, "api-contract"), {
          strategy: { matrix: { shard: [1] } },
        });
      });

      expect(problems).toEqual([
        expect.stringMatching(
          /api-contract: has a strategy\.matrix, so it reports one context per value/,
        ),
      ]);
    });

    it("a guarded job whose name is its id", () => {
      const problems = problemsAfter((w) => {
        jobOf(w, CII, "migrate").name = "migrate";
      });

      expect(problems).toEqual([]);
    });
  });

  describe("a required job id disappears", () => {
    it.each([
      [CII, "smoke"],
      [CII, "migrate"],
      [CI, "ci-gate"],
      [CII, "e2e-smoke-gate"],
      [API_CONTRACT, "api-contract"],
      [LOCAL_SUPABASE, "local-supabase"],
      [LOCAL_SUPABASE, "local-supabase-auth-mail-a"],
      [LOCAL_SUPABASE, "local-supabase-auth-mail-b"],
    ])("%s loses %s", (file, id) => {
      const problems = problemsAfter((w) => {
        const doc = w[file];
        assert.isDefined(doc?.jobs);
        const job = doc.jobs[id];
        assert.isDefined(job);
        doc.jobs[`${id}-renamed`] = job;
        Reflect.deleteProperty(doc.jobs, id);
      });

      expect(problems).toContainEqual(
        expect.stringMatching(new RegExp(`required job ${id} is missing`)),
      );
    });
  });

  it("advisory jobs outside every required closure may be non-blocking", () => {
    const problems = problemsAfter((w) => {
      jobOf(w, CII, "test-e2e")["continue-on-error"] = true;
      jobOf(w, CI, "ci-gate-comment")["continue-on-error"] = true;
    });

    expect(problems).toEqual([]);
  });
});

const WORKFLOW_DIR = ".github/workflows";

const realWorkflows = (): Workflows =>
  Object.fromEntries(
    readdirSync(WORKFLOW_DIR)
      .filter((file) => /\.ya?ml$/.test(file))
      .map((file) => {
        const at = `${WORKFLOW_DIR}/${file}`;
        const doc = loadWorkflowDocument(at);

        return [
          at,
          at === CI || at === CII
            ? { ...doc, jobs: loadWorkflowJobs(at) }
            : doc,
        ];
      }),
  );

describe("the real workflows", () => {
  it("reads every workflow file, the four that hold required checks among them", () => {
    expect(Object.keys(realWorkflows())).toEqual(
      expect.arrayContaining([CI, CII, API_CONTRACT, LOCAL_SUPABASE]),
    );
    expect(Object.keys(realWorkflows()).length).toBeGreaterThan(4);
  });

  it("every required check on develop stays blocking", () => {
    expect(requiredCheckProblems(realWorkflows())).toEqual([]);
  });

  it("a job of another real workflow named after a required context", () => {
    const workflows = realWorkflows();
    const release = workflows[`${WORKFLOW_DIR}/release.yml`]?.jobs?.marker;
    assert.isDefined(release);
    release.name = "migrate";

    expect(requiredCheckProblems(workflows)).toEqual([
      expect.stringMatching(
        /release\.yml marker: also reports the required context "migrate"/,
      ),
    ]);
  });

  it("the lint step of ci.yml scoped away from pull requests (#3309 item 13)", () => {
    const workflows = realWorkflows();
    const lint = workflows[CI]?.jobs?.lint;

    const step = lint?.steps?.find((s) => s.run === "bun run lint");

    assert.isDefined(step);
    step.if = "github.event_name != 'pull_request'";

    expect(requiredCheckProblems(workflows)).toEqual([
      expect.stringMatching(
        /ci\.yml lint: step .* is skipped on pull_request same-repo -> develop/,
      ),
    ]);
  });
});

const CI_DOC = "docs/ci.md";

const LIVE_REQUIRED_HEADING = /^### Live required checks\s*$/m;

const READBACK_LINE =
  /^Verified through the GitHub branch-protection API on (\d{4}-\d{2}-\d{2}):$/m;

const DEVELOP_SENTENCE = /^- `develop` requires (.*?)\.(?:\s|$)/m;

const byName = (a: string, b: string) => a.localeCompare(b);

const liveRequiredSection = () => {
  const text = readFileSync(path.resolve(CI_DOC), "utf-8");
  const start = text.search(LIVE_REQUIRED_HEADING);

  assert.isAtLeast(start, 0, `${CI_DOC} has no "### Live required checks"`);

  const rest = text.slice(text.indexOf("\n", start));
  const next = rest.search(/^#{1,3} /m);
  const body = next === -1 ? rest : rest.slice(0, next);

  return body.replaceAll(/\n[ \t]+/g, " ");
};

const recordedDevelopChecks = () => {
  const section = liveRequiredSection();
  const sentence = DEVELOP_SENTENCE.exec(section)?.[1] ?? "";

  return {
    readOn: READBACK_LINE.exec(section)?.[1],
    contexts: [...sentence.matchAll(/`([^`]+)`/g)].flatMap((m) =>
      m[1] === undefined ? [] : [m[1]],
    ),
  };
};

describe("the record of develop's required checks", () => {
  it("names a dated read of branch protection", () => {
    expect(recordedDevelopChecks().readOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("REQUIRED_CHECKS guards exactly the contexts docs/ci.md records for develop", () => {
    const recorded = recordedDevelopChecks().contexts;
    const guarded = Object.values(REQUIRED_CHECKS).flat();

    expect(
      recorded.length,
      `${CI_DOC} records no develop context`,
    ).toBeGreaterThan(0);
    expect(guarded.toSorted(byName)).toEqual(recorded.toSorted(byName));
  });
});
