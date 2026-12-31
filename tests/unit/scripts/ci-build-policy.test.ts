import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import { SMOKE_GATE_NEEDS } from "../helpers/migrate-jobs";
import { createStackedRepository } from "../helpers/stacked-repository";
import {
  BUILD_APPS,
  parseBuildSelection,
  readCompilationChanges,
  resolveAffectedBase,
  resolveCompilation,
  validateCiGate,
} from "../../../scripts/verify/ci-build-policy.mjs";
import { NEXT_APPS } from "../../../scripts/verify/ci-build.mjs";
import { needsCmsBrowserCheck } from "../../../scripts/verify/cms-browser-scope.mjs";
import { needsDatabaseCheck } from "../../../scripts/verify/database-suites-for-change.mjs";
import {
  EVENT_SCENARIOS,
  TEST_SCENARIOS,
  buildNeedResultsForGateJob,
  evaluateIfCondition,
  executeGateJob,
  findPrimaryShellGateStep,
  ifExpression,
  isQueueGateExpression,
  loadWorkflowJobs,
  needsList,
  renderStepText,
  scenarioContext,
} from "../helpers/workflow-yaml";
import type { EventScenario, WorkflowJob } from "../helpers/workflow-yaml";

describe("development compilation policy", () => {
  const development = {
    branch: undefined,
    event: "pull_request",
    baseBranch: "develop",
  };

  it("keeps routine code and documentation PRs off full compilation", () => {
    expect(
      resolveCompilation({
        ...development,
        changedFiles: [
          "apps/donor/app/page.tsx",
          "packages/ui/components/shadcn/button-component.tsx",
          "docs/ci.md",
          "tooling/typescript-config/README.md",
        ],
      }),
    ).toEqual([]);
  });

  it("compiles the affected app for app build configuration changes", () => {
    expect(
      resolveCompilation({
        ...development,
        changedFiles: ["apps/donor/next.config.ts"],
      }),
    ).toEqual(["donor"]);
  });

  it("compiles all apps for workspace dependency changes", () => {
    expect(
      resolveCompilation({ ...development, changedFiles: ["bun.lock"] }),
    ).toEqual(["admin", "donor", "missionary"]);
  });

  it.each(["ci.yml", "ci-integration.yml", "qa-smoke-preview-deploy.yml"])(
    "requests all apps when the compiling workflow %s changes",
    (workflow) => {
      expect(
        resolveCompilation({
          ...development,
          changedFiles: [`.github/workflows/${workflow}`],
        }),
      ).toEqual(["admin", "donor", "missionary"]);
    },
  );

  it.each([
    ".bun-version",
    ".vercelignore",
    "turbo.json",
    "packages/ui/package.json",
    "scripts/load-workspace-env.mjs",
    "scripts/repair-workspace-links.mjs",
    "scripts/resolve-monorepo-root.mjs",
    "scripts/vercel/should-ignore-build.mjs",
    "scripts/verify/ci-build.mjs",
    "scripts/verify/ci-build-policy.mjs",
  ])("compiles all apps when the shared build input %s changes", (file) => {
    expect(
      resolveCompilation({ ...development, changedFiles: [file] }),
    ).toEqual(["admin", "donor", "missionary"]);
  });

  it.each([
    "vendor/react-pdf-packages/asym-pdf-editor-0.1.0.tgz",
    "vendor/react-pdf-packages/asym-pdf-editor/dist/index.mjs",
  ])("compiles all apps when a consumed PDF artifact changes: %s", (file) => {
    expect(
      resolveCompilation({ ...development, changedFiles: [file] }),
    ).toEqual(["admin", "donor", "missionary"]);
  });

  it.each(["base.json", "nextjs.json", "react.json"])(
    "compiles all apps for shared TypeScript configuration: %s",
    (file) => {
      expect(
        resolveCompilation({
          ...development,
          changedFiles: [`tooling/typescript-config/${file}`],
        }),
      ).toEqual(["admin", "donor", "missionary"]);
    },
  );

  it("does not repeat compilation after development merges", () => {
    expect(
      resolveCompilation({
        event: "push",
        baseBranch: undefined,
        branch: "develop",
        changedFiles: ["bun.lock", "apps/donor/next.config.ts"],
      }),
    ).toEqual([]);
  });

  it.each([
    { event: "pull_request", baseBranch: "production" },
    { event: "push", branch: "production" },
    { event: "workflow_dispatch" },
    { event: "merge_group" },
    { ...development, full: true },
  ])(
    "requires full product compilation for release, merge queue or explicit QA: %j",
    (context) => {
      expect(
        resolveCompilation({
          baseBranch: undefined,
          branch: undefined,
          changedFiles: ["docs/ci.md"],
          ...context,
        }),
      ).toEqual(["admin", "donor", "missionary"]);
    },
  );

  it("compiles every app when a development diff is missing", () => {
    expect(resolveCompilation({ ...development, changedFiles: null })).toEqual([
      "admin",
      "donor",
      "missionary",
    ]);
  });
});

function policyFolders(job: "compilation-plan" | "ci-gate") {
  const jobs = loadWorkflowJobs(".github/workflows/ci.yml");

  const checkout = jobs[job]?.steps?.find((step) =>
    step.uses?.startsWith("actions/checkout@"),
  );

  const inputs = z
    .object({
      "sparse-checkout": z.string(),
      "fetch-depth": z.number().optional(),
    })
    .parse(checkout?.with);

  expect(inputs["fetch-depth"] ?? 1).toBe(job === "compilation-plan" ? 0 : 1);

  const folders = inputs["sparse-checkout"].trim().split("\n");
  expect(folders).toEqual([
    "packages/env/src",
    "scripts/lib",
    "scripts/verify",
  ]);

  return folders;
}

describe("the base that Turborepo compares with", () => {
  it("is one commit after a pull request below this branch has merged", () => {
    const { root, mergeBases, remove } = createStackedRepository();

    try {
      const several = mergeBases("origin/develop");
      const base = resolveAffectedBase({ cwd: root });
      expect(several).toHaveLength(2);
      expect(several).toContain(base);
      expect(mergeBases(base)).toEqual([base]);
    } finally {
      remove();
    }
  });

  it("stays the branch name when Git can't compare the two", () => {
    const root = mkdtempSync(path.join(tmpdir(), "affected-base-"));

    try {
      expect(resolveAffectedBase({ cwd: root })).toBe("origin/develop");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("is one commit of the pull request's own base branch in the typecheck on GitHub", () => {
    const { root, start, mergeBases, remove } = createStackedRepository();
    const stubs = mkdtempSync(path.join(tmpdir(), "affected-stubs-"));

    try {
      writeFileSync(
        path.join(stubs, "bunx"),
        '#!/usr/bin/env bash\nprintf "%s" "$TURBO_SCM_BASE"\n',
        { mode: 0o755 },
      );

      const step = loadWorkflowJobs(
        ".github/workflows/ci.yml",
      ).typecheck?.steps?.find(
        ({ name }) => name === "Run affected typecheck on pull requests",
      );

      assert(step?.run);

      const { run } = step;

      const baseFor = (branch: string) =>
        execFileSync("bash", ["-e", "-c", run], {
          cwd: root,
          encoding: "utf-8",
          env: {
            PATH: `${stubs}${path.delimiter}${process.env.PATH ?? ""}`,
            BASE_BRANCH: branch,
          },
        });

      expect(step.env).toEqual({ BASE_BRANCH: `\${{ github.base_ref }}` });
      expect(mergeBases("origin/develop")).toContain(baseFor("develop"));
      expect(baseFor("production")).toBe(start);
    } finally {
      remove();
      rmSync(stubs, { recursive: true, force: true });
    }
  });
});

describe("changed-file reading", () => {
  // Git quotes paths with non-ASCII bytes (and quotes, backslashes or tabs)
  // in plain --name-only output; the lists must keep the real names.
  it("keeps quoted names and additions that exist only in the index", () => {
    const root = mkdtempSync(path.join(tmpdir(), "changed-files-"));

    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, stdio: "ignore" });

    const write = (file: string, text: string) => {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    };

    try {
      git("init", "-q", "-b", "develop");
      git("config", "user.email", "test@example.invalid");
      git("config", "user.name", "Test");
      git("config", "commit.gpgsign", "false");
      git("config", "core.quotePath", "true");
      write("docs/base.md", "base\n");
      git("add", "-A");
      git("commit", "-q", "-m", "base");
      git("checkout", "-q", "-b", "feature");
      write("docs/café.md", "committed\n");
      write("apps/donor/app/(public)/naïve page.tsx", "committed\n");
      git("add", "-A");
      git("commit", "-q", "-m", "change");
      write("docs/base.md", "edited\n");
      write("docs/über.md", "untracked\n");
      write("docs/tsconfig.staged.json", "{}\n");
      git("add", "docs/tsconfig.staged.json");
      rmSync(path.join(root, "docs/tsconfig.staged.json"));

      const options = {
        base: "develop",
        head: "HEAD",
        includeWorkingTree: true,
        cwd: root,
      };

      expect(readCompilationChanges(options)?.sort()).toEqual(
        [
          "apps/donor/app/(public)/naïve page.tsx",
          "docs/base.md",
          "docs/café.md",
          "docs/tsconfig.staged.json",
          "docs/über.md",
        ].sort(),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("names both ends of a move, so a file that leaves Web Studio or the migrations still asks for their check", () => {
    const root = mkdtempSync(path.join(tmpdir(), "changed-files-"));

    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, stdio: "ignore" });

    const moves = [
      ["apps/admin/src/cms/a.ts", "apps/admin/lib/a.ts"],
      ["supabase/migrations/20270101000000_a.sql", "docs/a.sql"],
    ] as const;

    try {
      git("init", "-q", "-b", "develop");
      git("config", "user.email", "test@example.invalid");
      git("config", "user.name", "Test");
      git("config", "commit.gpgsign", "false");
      git("config", "diff.renames", "true");

      for (const file of moves.flat()) {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      }

      for (const [from] of moves) {
        writeFileSync(path.join(root, from), `${from}\n`);
      }

      git("add", "-A");
      git("commit", "-q", "-m", "base");
      git("checkout", "-q", "-b", "feature");

      for (const [from, to] of moves) {
        git("mv", from, to);
      }

      git("commit", "-q", "-m", "move");
      const folders = policyFolders("compilation-plan");
      git("sparse-checkout", "set", ...folders);

      for (const folder of folders) {
        cpSync(folder, path.join(root, folder), { recursive: true });
      }

      const revision = (ref: string) =>
        execFileSync("git", ["rev-parse", ref], {
          cwd: root,
          encoding: "utf-8",
        }).trim();

      const plan = execFileSync(
        process.execPath,
        ["scripts/verify/ci-build-policy.mjs"],
        {
          cwd: root,
          encoding: "utf-8",
          env: {
            PATH: process.env.PATH,
            GITHUB_EVENT_NAME: "pull_request",
            GITHUB_BASE_REF: "develop",
            GITHUB_REPOSITORY: "test/core",
            CI_HEAD_REPOSITORY: "test/core",
            CI_BASE_SHA: revision("develop"),
            CI_HEAD_SHA: revision("HEAD"),
          },
        },
      );

      expect(plan).toContain("Compilation plan: none");
      expect(plan).toContain(
        "early database check: true; early Web Studio check: true",
      );

      const options = { base: "develop", cwd: root };
      const changes = readCompilationChanges(options);

      expect(changes?.sort()).toEqual(moves.flat().sort());
      expect(needsCmsBrowserCheck(changes)).toBe(true);
      expect(needsDatabaseCheck(changes)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports an unknown change set when the base is missing", () => {
    const root = mkdtempSync(path.join(tmpdir(), "changed-files-"));

    try {
      execFileSync("git", ["init", "-q"], { cwd: root, stdio: "ignore" });
      const options = { base: "develop", cwd: root };
      expect(readCompilationChanges(options)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("compilation targets", () => {
  it("accepts only known compilation targets for the CI build step", () => {
    expect(parseBuildSelection('["donor"]')).toEqual(["donor"]);
    expect(parseBuildSelection('["admin","missionary"]')).toEqual([
      "admin",
      "missionary",
    ]);

    for (const invalid of ["[]", '["unknown"]', '"admin"', "{}", "not json"]) {
      expect(() => {
        parseBuildSelection(invalid);
      }).toThrow("Invalid compilation app selection");
    }
  });

  it("gives every compilation target a root build script and a ci-build entry", () => {
    const packageJsonSchema = z.object({
      scripts: z.record(z.string(), z.string()),
    });

    const { scripts } = packageJsonSchema.parse(
      JSON.parse(readFileSync("package.json", "utf-8")),
    );

    expect(NEXT_APPS.map((app: { id: string }) => app.id)).toEqual(BUILD_APPS);

    for (const app of BUILD_APPS) {
      expect(scripts[`build:${app}`]).toBe(
        `node scripts/verify/ci-build.mjs --app ${app}`,
      );
    }
  });
});

describe("CI compilation identity", () => {
  it.each([
    ["", "", "release=ci-compile sha="],
    ["manual", "", "release=manual sha=commit"],
    ["", "fixture", "release= sha=commit"],
  ])(
    "separates compile-only builds from release builds (%s, %s)",
    (release, upload, expected) => {
      const directory = mkdtempSync(path.join(tmpdir(), "ci-compile-"));

      try {
        writeFileSync(
          path.join(directory, "package.json"),
          JSON.stringify({
            scripts: {
              "build:donor": "echo release=$SENTRY_RELEASE sha=$GITHUB_SHA",
            },
          }),
        );

        const output = execFileSync(
          process.execPath,
          [path.resolve("scripts/verify/ci-build-policy.mjs"), "--build"],
          {
            cwd: directory,
            encoding: "utf-8",
            env: {
              PATH: process.env.PATH,
              CI_BUILD_APPS: '["donor"]',
              GITHUB_SHA: "commit",
              SENTRY_AUTH_TOKEN: upload,
              SENTRY_RELEASE: release,
            },
            stdio: "pipe",
          },
        );

        expect(output.trim()).toBe(expected);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
});

describe("required CI gate", () => {
  const results = {
    plan: "success",
    format: "success",
    integrity: "success",
    lint: "success",
    typecheck: "success",
    affected: "skipped",
    database: "success",
    cms: "success",
    unit: "success",
    acceptance: "success",
  };

  it("evaluates success and failure with only the gate checkout", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ci-gate-"));

    try {
      for (const folder of policyFolders("ci-gate")) {
        cpSync(folder, path.join(root, folder), { recursive: true });
      }

      const gate = (build: string) =>
        spawnSync(
          process.execPath,
          ["scripts/verify/ci-build-policy.mjs", "--gate"],
          {
            cwd: root,
            env: {
              CI_BUILD_REQUESTED: "true",
              CI_RESULTS: JSON.stringify({ ...results, build }),
            },
          },
        ).status;

      expect(gate("success")).toBe(0);
      expect(gate("failure")).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("accepts affected-tests beside the whole suites only when it was skipped or passed", () => {
    const gate = (affected: string | undefined) =>
      validateCiGate({
        results: { ...results, build: "success", affected },
        buildRequested: true,
      });

    expect(["skipped", "success"].map(gate)).toEqual([true, true]);
    expect(["failure", "cancelled", "", undefined].map(gate)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it("accepts a skipped affected-database only when the plan did not ask for it, and never a failed one", () => {
    const gate = (databaseRequested: boolean | undefined) =>
      Object.fromEntries(
        ["success", "skipped", "failure", "cancelled", ""].map((database) => [
          database,
          validateCiGate({
            results: { ...results, build: "success", database },
            buildRequested: true,
            databaseRequested,
          }),
        ]),
      );

    const refused = { failure: false, cancelled: false, "": false };

    expect(gate(false)).toEqual({ success: true, skipped: true, ...refused });
    expect(gate(true)).toEqual({ success: true, skipped: false, ...refused });
    expect(gate(undefined)).toEqual(gate(true));
  });

  it("accepts a skipped affected-cms only when the plan did not ask for it, and never a failed one", () => {
    const gate = (cmsRequested: boolean | undefined) =>
      Object.fromEntries(
        ["success", "skipped", "failure", "cancelled", ""].map((cms) => [
          cms,
          validateCiGate({
            results: { ...results, build: "success", cms },
            buildRequested: true,
            cmsRequested,
          }),
        ]),
      );

    const refused = { failure: false, cancelled: false, "": false };

    expect(gate(false)).toEqual({ success: true, skipped: true, ...refused });
    expect(gate(true)).toEqual({ success: true, skipped: false, ...refused });
    expect(gate(undefined)).toEqual(gate(true));
  });

  it("accepts an intentional no-build result while keeping the gate present", () => {
    expect(
      validateCiGate({
        results: { ...results, build: "skipped" },
        buildRequested: false,
      }),
    ).toBe(true);
  });

  it.each([undefined, null, "", "true", "false", "invalid"])(
    "rejects missing or invalid compilation planning data %j even after a successful build",
    (buildRequested) => {
      expect(
        validateCiGate({
          results: { ...results, build: "success" },
          buildRequested,
        }),
      ).toBe(false);
    },
  );

  it.each(["", "invalid", "TRUE", "FALSE"])(
    "the executed gate rejects invalid requested output %j with otherwise successful needs",
    (requested) => {
      const job = loadWorkflowJobs(".github/workflows/ci.yml")["ci-gate"];
      assert.isDefined(job, "missing job ci-gate");

      const nonForkScenario = EVENT_SCENARIOS.find(
        (scenario) => !scenario.fork,
      );

      assert.isDefined(nonForkScenario, "missing non-fork event scenario");

      const execution = executeGateJob(
        job,
        {
          results: buildNeedResultsForGateJob(job, {}),
          outputs: { "compilation-plan": { requested } },
        },
        nonForkScenario,
      );

      expect(execution.jobRan).toBe(true);
      expect(execution.status).not.toBe(0);
    },
  );

  it("the policy CLI rejects an absent requested output after otherwise successful needs", () => {
    const execution = spawnSync(
      process.execPath,
      ["scripts/verify/ci-build-policy.mjs", "--gate"],
      {
        env: {
          PATH: process.env.PATH,
          CI_RESULTS: JSON.stringify({ ...results, build: "success" }),
        },
      },
    );

    expect(execution.status).toBe(1);
  });

  it.each(["failure", "cancelled", "skipped"])(
    "rejects a %s requested build",
    (build) => {
      expect(
        validateCiGate({
          results: { ...results, build },
          buildRequested: true,
        }),
      ).toBe(false);
    },
  );

  it("rejects a failed plan or correctness check even when compilation is optional", () => {
    for (const key of Object.keys(results)) {
      expect(
        validateCiGate({
          results: { ...results, [key]: "failure", build: "skipped" },
          buildRequested: false,
        }),
      ).toBe(false);
    }
  });

  it.each(["skipped", "failure", "cancelled", "neutral", ""])(
    "rejects acceptance %j with or without a build (#2153)",
    (acceptance) => {
      for (const [build, buildRequested] of [
        ["success", true],
        ["skipped", false],
      ] as const) {
        expect(
          validateCiGate({
            results: { ...results, acceptance, build },
            buildRequested,
          }),
        ).toBe(false);
      }
    },
  );

  it("rejects results without an acceptance key (#2153)", () => {
    const { acceptance: _acceptance, ...withoutAcceptance } = results;
    expect(
      validateCiGate({
        results: { ...withoutAcceptance, build: "success" },
        buildRequested: true,
      }),
    ).toBe(false);
  });
});

const NON_SUCCESS_RESULTS = ["skipped", "cancelled", "failure"] as const;

describe("required CI gate rejects a non-success unit result (#2158 criterion 12)", () => {
  const results = {
    plan: "success",
    format: "success",
    integrity: "success",
    lint: "success",
    typecheck: "success",
    affected: "skipped",
    database: "success",
    cms: "success",
    unit: "success",
    build: "success",
    acceptance: "success",
  };

  it("accepts all-success results as the control case", () => {
    expect(validateCiGate({ results, buildRequested: true })).toBe(true);
  });

  it.each(NON_SUCCESS_RESULTS)(
    "rejects unit %s when compilation was requested",
    (unit) => {
      expect(
        validateCiGate({ results: { ...results, unit }, buildRequested: true }),
      ).toBe(false);
    },
  );

  it.each(NON_SUCCESS_RESULTS)(
    "rejects unit %s even when compilation was not requested",
    (unit) => {
      expect(
        validateCiGate({
          results: { ...results, unit, build: "skipped" },
          buildRequested: false,
        }),
      ).toBe(false);
    },
  );

  it("rejects the fork-PR shape where guard G skipped both unit and build", () => {
    for (const buildRequested of [true, false]) {
      expect(
        validateCiGate({
          results: { ...results, unit: "skipped", build: "skipped" },
          buildRequested,
        }),
      ).toBe(false);
    }
  });
});

/**
 * Model the whole gate job (job if, step if, continue-on-error, real shell)
 * for each event and return the job's workflow-level status per event.
 */
function runGate(
  job: WorkflowJob,
  script: string,
  overrides: Record<string, string>,
  scenarios: readonly EventScenario[],
): number[] {
  const results = buildNeedResultsForGateJob(job, overrides);
  // Every expression must be rendered, so a bash "bad substitution"
  // can never masquerade as the gate rejecting a result.
  expect(renderStepText(script, { results })).not.toContain("${{");

  return scenarios.map((scenario) => {
    const execution = executeGateJob(job, { results }, scenario);
    expect(execution.jobRan, `${scenario.label}: gate job ran`).toBe(true);

    return execution.status;
  });
}

describe("ci-integration hosted gates require success from each heavy need (#2158 criterion 12)", () => {
  const jobs = loadWorkflowJobs(".github/workflows/ci-integration.yml");

  const GATES = {
    "e2e-smoke-gate": SMOKE_GATE_NEEDS,
    "integration-gate": ["migrate", "smoke", "e2e-smoke-gate"],
  } as const;

  describe.each(Object.entries(GATES))("%s", (gateId, heavyNeeds) => {
    const job = jobs[gateId];

    const script = (): string => {
      assert.isDefined(job, `missing job ${gateId}`);
      const step = findPrimaryShellGateStep(job);
      expect(step?.run, `${gateId} gate step`).toBeTruthy();
      assert.isDefined(step?.run, `${gateId} gate step`);

      return step.run;
    };

    const run = (overrides: Record<string, string>) => {
      assert.isDefined(job, `missing job ${gateId}`);

      return runGate(job, script(), overrides, TEST_SCENARIOS);
    };

    it("runs whenever its heavy jobs do and needs exactly them", () => {
      assert.isDefined(job, `missing job ${gateId}`);
      expect(isQueueGateExpression(ifExpression(job))).toBe(true);
      expect([...needsList(job)].sort()).toEqual([...heavyNeeds].sort());
    });

    it("passes when every need succeeded, for every modeled event", () => {
      expect(run({})).toEqual(TEST_SCENARIOS.map(() => 0));
    });

    describe.each(heavyNeeds)("%s", (need) => {
      it.each(NON_SUCCESS_RESULTS)(
        `rejects ${need} %s for every modeled event`,
        (result) => {
          expect(run({ [need]: result })).not.toContain(0);
        },
      );
    });

    it("rejects when every heavy need was skipped (fork-PR shape)", () => {
      expect(
        run(Object.fromEntries(heavyNeeds.map((need) => [need, "skipped"]))),
      ).not.toContain(0);
    });
  });
});

describe("ci-integration e2e-gate requires the three extended browser jobs and instant-nav on production", () => {
  const jobs = loadWorkflowJobs(".github/workflows/ci-integration.yml");
  const e2eGate = jobs["e2e-gate"];

  if (!e2eGate) {
    throw new Error(
      "Missing e2e-gate job in .github/workflows/ci-integration.yml",
    );
  }

  const job = e2eGate;

  const heavyNeeds = [
    "test-e2e",
    "test-e2e-cms",
    "test-e2e-data-tools",
    "instant-nav",
  ] as const;

  const productionEvents = EVENT_SCENARIOS.filter((scenario) =>
    evaluateIfCondition(
      ifExpression(job),
      scenarioContext(scenario, {
        "test-e2e": { result: "failure", outputs: {} },
        "test-e2e-cms": { result: "failure", outputs: {} },
        "test-e2e-data-tools": { result: "failure", outputs: {} },
        "instant-nav": { result: "failure", outputs: {} },
      }),
    ),
  );

  const run = (overrides: Record<string, string>) => {
    const step = findPrimaryShellGateStep(job);
    expect(step?.run, "e2e-gate gate step").toBeTruthy();
    assert.isDefined(step?.run, "e2e-gate gate step");

    return runGate(job, step.run, overrides, productionEvents);
  };

  it("runs under always() for exactly the production pull_request and push events", () => {
    expect(productionEvents.map((scenario) => scenario.label)).toEqual([
      "pull_request fork -> production",
      "pull_request same-repo -> production",
      "push production",
      "pull_request fork -> production [values B]",
      "pull_request same-repo -> production [values B]",
    ]);
    expect([...needsList(job)].sort()).toEqual([...heavyNeeds].sort());
  });

  it("passes when every need succeeded", () => {
    expect(run({})).toEqual(productionEvents.map(() => 0));
  });

  describe.each(heavyNeeds)("%s", (need) => {
    it.each(NON_SUCCESS_RESULTS)(`rejects ${need} %s`, (result) => {
      expect(run({ [need]: result })).not.toContain(0);
    });
  });
});
