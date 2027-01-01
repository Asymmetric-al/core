import { readdirSync } from "node:fs";

import { assert, describe, expect, it } from "vitest";

import { isObject, isString } from "../helpers/workflow-values";
import {
  allSteps,
  loadWorkflowDocument,
  parseWorkflowSource,
  workflowJobs,
} from "../helpers/workflow-yaml";
import type { WorkflowJob, WorkflowStep } from "../helpers/workflow-yaml";

const WORKFLOW_DIR = ".github/workflows";
const RUNTIME_GUARD = "node scripts/verify/bun-version.mjs --runtime";

const RUNTIME_COMMAND =
  /(?:^|[\s;&|(`"'$])(?:bun|bunx|node|npm|npx|pnpm|yarn)(?=[\s;&|)`"']|$)/m;

const REPOSITORY_SCRIPT =
  /(?:^|[\s;&|(`"'$])(?:(?:bash|sh|source|\.)\s+(?:\.\/)?[\w.-]+\/[\w./-]+|\.\/[\w.-]+)/m;

const DATABASE_COMMAND =
  /supabase-migrations\.mjs|cms:migrate|schema-fingerprint\.mjs|release-database\.mjs/;

const isSupabaseCli = (step: WorkflowStep) =>
  isString(step.uses) && step.uses.startsWith("supabase/setup-cli@");

const isRepositoryBun = (step: WorkflowStep) =>
  isString(step.uses) &&
  step.uses.startsWith("oven-sh/setup-bun@") &&
  step.with?.["bun-version"] === `\${{ env.BUN_VERSION }}`;

const isRuntimeGuard = (step: WorkflowStep) =>
  isString(step.run) && step.run.trim() === RUNTIME_GUARD;

function runsRepositoryCode(step: WorkflowStep): boolean {
  if (isString(step.uses)) {
    return step.uses.startsWith("./");
  }

  const run = isString(step.run) ? step.run : "";

  return RUNTIME_COMMAND.test(run) || REPOSITORY_SCRIPT.test(run);
}

function stepLabel(steps: WorkflowStep[], index: number): string {
  const step = steps[index];
  assert.isDefined(step);
  const name = step.name ?? step.uses ?? step.run?.split("\n")[0] ?? "";

  return `step ${index + 1} (${name})`;
}

function runtimeOrderProblems(job: WorkflowJob): string[] {
  const steps = allSteps(job);
  const cli = steps.findLastIndex(isSupabaseCli);

  if (cli === -1) {
    return [];
  }

  const problems: string[] = [];
  const bun = steps.findLastIndex(isRepositoryBun);

  if (bun < cli) {
    problems.push(
      "the repository's oven-sh/setup-bun step does not come after the last supabase/setup-cli step",
    );
  }

  const guards = steps.flatMap((step, index) =>
    isRuntimeGuard(step) ? [index] : [],
  );

  if (guards.length !== 1) {
    problems.push(
      `${guards.length} steps run "${RUNTIME_GUARD}", expected exactly one`,
    );

    return problems;
  }

  const guard = guards[0];
  assert.isDefined(guard);
  const guardStep = steps[guard];
  assert.isDefined(guardStep);

  if (guard < cli || guard < bun) {
    problems.push(
      "the runtime guard runs before the Supabase CLI and the repository's Bun are set up",
    );
  }

  if (
    guardStep.if !== undefined ||
    guardStep["continue-on-error"] !== undefined
  ) {
    problems.push(
      "the runtime guard has a condition or continue-on-error, so it may not stop the job",
    );
  }

  const early = steps.findIndex(
    (step, index) => index < guard && runsRepositoryCode(step),
  );

  if (early !== -1) {
    problems.push(
      `${stepLabel(steps, early)} runs repository code before the runtime guard`,
    );
  }

  return problems;
}

const workflows = readdirSync(WORKFLOW_DIR)
  .filter((file) => /\.ya?ml$/.test(file))
  .sort()
  .flatMap((file) =>
    Object.entries(
      workflowJobs(loadWorkflowDocument(`${WORKFLOW_DIR}/${file}`), file),
    ).map(([id, job]) => ({ where: `${file} ${id}`, job })),
  );

const jobsWithSupabaseCli = workflows.filter(({ job }) =>
  allSteps(job).some(isSupabaseCli),
);

const installsDependencies = (step: WorkflowStep) =>
  /^\s*bun (?:ci|install)\b/m.test(step.run ?? "");

const installingJobs = workflows.filter(({ job }) =>
  allSteps(job).some(installsDependencies),
);

describe("CI runtime ownership", () => {
  it("only gives the jobs that run cacheable tasks the Turbo cache and credentials", () => {
    const ci = workflows.filter(({ where }) => where.startsWith("ci.yml "));
    const owners = new Set(["ci.yml build", "ci.yml typecheck"]);

    for (const { where, job } of ci) {
      const cached = owners.has(where);

      const stores = allSteps(job).filter(
        (step) => step.with?.path === ".turbo",
      );

      expect(stores, where).toHaveLength(cached ? 1 : 0);

      for (const key of ["TURBO_TOKEN", "TURBO_TEAM"]) {
        expect(isObject(job.env) && Object.hasOwn(job.env, key), where).toBe(
          cached,
        );
      }
    }
  });

  it.each(installingJobs)(
    "$where checks its Bun and Node before installation and cache restoration",
    ({ job }) => {
      const steps = allSteps(job);
      const setup = steps.findLastIndex(isRepositoryBun);
      const install = steps.findIndex(installsDependencies);

      const guard = steps.findIndex(
        (step) => step.run?.trim().split("\n")[0] === RUNTIME_GUARD,
      );

      expect(setup).toBeGreaterThanOrEqual(0);
      expect(guard).toBeGreaterThan(setup);
      expect(guard).toBeLessThanOrEqual(install);
      expect(steps[setup]?.if).toEqual(steps[install]?.if);
      expect(steps[guard]?.if).toEqual(steps[install]?.if);
      expect(steps[guard]?.["continue-on-error"]).toBeUndefined();

      for (const [index, step] of steps.entries()) {
        if (
          !step.uses?.startsWith("actions/cache@") ||
          step.with?.path !== ".turbo"
        ) {
          continue;
        }

        expect(guard).toBeLessThan(index);
        expect(step.with.key).toBe(
          `turbo-\${{ github.job }}-\${{ runner.os }}-bun-\${{ env.BUN_VERSION }}-\${{ github.sha }}`,
        );
        expect(step.with["restore-keys"]).toBe(
          `turbo-\${{ github.job }}-\${{ runner.os }}-bun-\${{ env.BUN_VERSION }}-`,
        );
      }
    },
  );
});

describe("the repository's Bun after supabase/setup-cli (AL-2671, release 7)", () => {
  it("finds every job that sets up the Supabase CLI", () => {
    expect(jobsWithSupabaseCli.map(({ where }) => where)).toEqual(
      expect.arrayContaining([
        "local-supabase.yml local-supabase",
        "local-supabase.yml local-supabase-auth-mail-a",
        "local-supabase.yml local-supabase-auth-mail-b-1",
        "local-supabase.yml local-supabase-auth-mail-b-2",
        "local-supabase.yml local-supabase-auth-mail-b-3",
        "local-supabase.yml local-supabase-auth-mail-b-4",
        "local-supabase.yml local-supabase-auth-mail-b-5",
        "local-supabase.yml local-supabase-journey",
        "qa-smoke-preview-deploy.yml preview-database",
        "release.yml database",
      ]),
    );
  });

  it.each(jobsWithSupabaseCli.map(({ where, job }) => [where, job] as const))(
    "%s installs the repository's Bun after the Supabase CLI and checks the runtime before any repository code",
    (_where, job) => {
      expect(runtimeOrderProblems(job)).toEqual([]);
    },
  );

  it("checks the release job's runtime before its first database step", () => {
    const jobs = workflowJobs(
      loadWorkflowDocument(`${WORKFLOW_DIR}/release.yml`),
      "release.yml",
    );

    assert.isDefined(jobs.database);
    const steps = allSteps(jobs.database);
    const guard = steps.findIndex(isRuntimeGuard);

    const firstDatabase = steps.findIndex((step) =>
      DATABASE_COMMAND.test(isString(step.run) ? step.run : ""),
    );

    const migrate = steps.findIndex(
      (step) =>
        isString(step.run) &&
        step.run.includes("scripts/release/release-database.mjs migrate"),
    );

    expect(steps[firstDatabase]?.name).toBe(
      "Replay every migration on a fresh database",
    );
    expect(guard).toBeGreaterThanOrEqual(0);
    expect(guard).toBeLessThan(firstDatabase);
    expect(guard).toBeLessThan(migrate);
  });
});

describe("the runtime order check", () => {
  const job = (steps: string) => {
    const { release } = workflowJobs(
      parseWorkflowSource(
        `on: push\njobs:\n  release:\n    runs-on: ubuntu-latest\n    steps:\n${steps}`,
      ),
    );

    assert.isDefined(release);

    return release;
  };

  const checkout =
    "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1\n";

  const pin =
    '      - name: Read the pinned Supabase CLI version\n        run: |\n          version="$(sed -n \'s/^x$/y/p\' scripts/supabase-cli.mjs)"\n          test -n "$version"\n';

  const cli =
    "      - uses: supabase/setup-cli@45a513f8c64c0bc8e0e3dfe572b5c95be85f6359\n        with:\n          version: 2.121.0\n";

  const bun = `      - uses: oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6\n        with:\n          bun-version: \${{ env.BUN_VERSION }}\n`;

  const guard = `      - name: Require the repository's Bun and Node.js\n        run: ${RUNTIME_GUARD}\n`;

  const postgres =
    "      - name: Install PostgreSQL client\n        run: bash scripts/github/install-postgresql-client.sh\n";

  const install =
    "      - name: Install dependencies\n        run: bun ci --no-cache --backend=copyfile\n";

  it("passes the order that installs the repository's Bun last and checks it first", () => {
    expect(
      runtimeOrderProblems(
        job(checkout + pin + cli + bun + guard + postgres + install),
      ),
    ).toEqual([]);
  });

  it("refuses release 7's order, where the Supabase CLI's Bun replaced the repository's", () => {
    expect(
      runtimeOrderProblems(job(checkout + bun + install + pin + cli + guard)),
    ).toEqual([
      "the repository's oven-sh/setup-bun step does not come after the last supabase/setup-cli step",
      "step 3 (Install dependencies) runs repository code before the runtime guard",
    ]);
  });

  it("refuses a guard that runs before the Supabase CLI replaces Bun", () => {
    expect(
      runtimeOrderProblems(job(checkout + guard + cli + bun + install)),
    ).toEqual([
      "the runtime guard runs before the Supabase CLI and the repository's Bun are set up",
    ]);
  });

  it("refuses a repository script that runs before the guard", () => {
    expect(
      runtimeOrderProblems(
        job(checkout + postgres + cli + bun + guard + install),
      ),
    ).toEqual([
      "step 2 (Install PostgreSQL client) runs repository code before the runtime guard",
    ]);
  });

  it("refuses a job with no guard, and a guard that cannot stop the job", () => {
    expect(runtimeOrderProblems(job(checkout + cli + bun + install))).toEqual([
      `0 steps run "${RUNTIME_GUARD}", expected exactly one`,
    ]);
    expect(
      runtimeOrderProblems(
        job(
          `${
            checkout + cli + bun
          }      - continue-on-error: true\n        run: ${RUNTIME_GUARD}\n${
            install
          }`,
        ),
      ),
    ).toEqual([
      "the runtime guard has a condition or continue-on-error, so it may not stop the job",
    ]);
  });

  it("leaves a job without the Supabase CLI to the Bun pin check", () => {
    expect(runtimeOrderProblems(job(checkout + bun + install))).toEqual([]);
  });
});
