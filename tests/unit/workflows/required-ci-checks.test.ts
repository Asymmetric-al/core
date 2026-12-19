/**
 * A required status check must not be able to pass while the work it stands
 * for failed. This replaces the retired workflow fingerprints (#2706): it
 * reads the workflow structure, so comments, reordering and new steps pass,
 * while making a required job non-blocking fails.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";

import {
  API_CONTRACT,
  CI,
  CII,
  LOCAL_SUPABASE,
  REQUIRED_CHECKS,
  requiredCheckProblems,
} from "../helpers/required-ci-checks";
import type { Workflows } from "../helpers/required-ci-checks";
import {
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
      - name: Affected lint on pull requests
        if: github.event_name == 'pull_request'
        run: bun run lint:affected
      - name: Full lint on pushes
        if: github.event_name != 'pull_request'
        run: bun run lint:full
  test-unit:
    steps:
      - run: bun run test:unit
  shadscan-report:
    needs: [lint]
    uses: ./.github/workflows/shadscan.yml
  ci-gate:
    if: always()
    needs: [compilation-plan, lint, test-unit]
    steps:
      - name: Validate
        env:
          CI_RESULTS: '{"plan":"\${{ needs.compilation-plan.result }}","lint":"\${{ needs.lint.result }}","unit":"\${{ needs.test-unit.result }}"}'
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
      - name: Verify tenant isolation (real stack)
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
  migrate-program-2670-2674:
    steps:
      - run: bun run test
  migrate-program-2675-2679:
    steps:
      - run: bun run test
  migrate-program-2680-2689:
    steps:
      - run: bun run test
  e2e-smoke-gate:
    if: always()
    needs: [migrate, migrate-release, migrate-program-2670-2674, migrate-program-2675-2679, migrate-program-2680-2689, smoke, test-e2e-smoke]
    steps:
      - run: |
          [ "\${{ needs.migrate.result }}" = success ] || exit 1
          [ "\${{ needs['migrate-release'].result }}" = success ] || exit 1
          [ "\${{ needs['migrate-program-2670-2674'].result }}" = success ] || exit 1
          [ "\${{ needs['migrate-program-2675-2679'].result }}" = success ] || exit 1
          [ "\${{ needs['migrate-program-2680-2689'].result }}" = success ] || exit 1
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
  local-supabase-auth-mail-b:
    steps:
      - name: Start the local Supabase stack
        id: stack
        run: bun run supabase -- start
      - name: Run the auth email round trips
        run: bun run test:e2e:auth-mail b.spec.ts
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

/** Problems after applying `mutate` to a fresh copy of the sound fixture. */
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
        const entry1 = jobOf(w, CII, "migrate").steps?.[2];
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
        const entry3 = jobOf(w, CII, "migrate").steps?.[2];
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
  });

  describe("a step or a required job can be skipped", () => {
    it.each<[string, WorkflowStep["if"]]>([
      ["if: false", false],
      [`if: \${{ false }}`, `\${{ false }}`],
      ["a condition no modelled event meets", "github.event_name == 'release'"],
      ["!always()", `\${{ !always() }}`],
    ])("a real-stack step with %s never runs", (_label, condition) => {
      const problems = problemsAfter((w) => {
        const entry6 = jobOf(w, CII, "migrate").steps?.[2];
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
      // The fixture's lint pair runs on pull requests or on pushes, and the
      // migrate reject step runs only on fork pull requests.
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
        ciDoc.jobs.typecheck = { steps: [{ run: "bun run typecheck" }] };
      });

      expect(problems).toEqual([
        expect.stringMatching(/ci-gate does not need typecheck/),
      ]);
    });

    it("ci-gate needs a job but never reads its result", () => {
      const problems = problemsAfter((w) => {
        const step = jobOf(w, CI, "ci-gate").steps?.[0];
        assert.isDefined(step);
        step.env = {
          CI_RESULTS: `{"plan":"\${{ needs.compilation-plan.result }}","unit":"\${{ needs.test-unit.result }}"}`,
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

    it("a gate that can be skipped (no always())", () => {
      const problems = problemsAfter((w) => {
        jobOf(w, CII, "e2e-smoke-gate").if = "success()";
      });

      expect(problems).toEqual([
        expect.stringMatching(/e2e-smoke-gate.*always\(\)/),
      ]);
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
    // test-e2e (continue-on-error on develop) and ci-gate-comment are not
    // required checks and no required check needs them.
    const problems = problemsAfter((w) => {
      jobOf(w, CII, "test-e2e")["continue-on-error"] = true;
      jobOf(w, CI, "ci-gate-comment")["continue-on-error"] = true;
    });

    expect(problems).toEqual([]);
  });
});

describe("the real workflows", () => {
  it("every required check on develop stays blocking", () => {
    const workflows: Workflows = {
      [CI]: loadWorkflowDocument(CI),
      [CII]: { ...loadWorkflowDocument(CII), jobs: loadWorkflowJobs(CII) },
      [API_CONTRACT]: loadWorkflowDocument(API_CONTRACT),
      [LOCAL_SUPABASE]: loadWorkflowDocument(LOCAL_SUPABASE),
    };

    expect(requiredCheckProblems(workflows)).toEqual([]);
  });
});

const CI_DOC = "docs/ci.md";

const LIVE_REQUIRED_HEADING = /^### Live required checks\s*$/m;

const READBACK_LINE =
  /^Verified through the GitHub branch-protection API on (\d{4}-\d{2}-\d{2}):$/m;

const DEVELOP_SENTENCE =
  /^- `develop` uses strict status checks and requires (.*?)\.(?:\s|$)/m;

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
