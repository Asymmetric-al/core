/**
 * The semantic real-stack step check (#2706) must be at least as hard to get
 * past as the exact `run:` strings it replaced: a required real-database step
 * cannot be skipped, made non-blocking, or made to pass while its tests fail.
 */
import { isRecord } from "./workflow-triggers";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import ts from "typescript";
import { discoverSuites } from "../../../../scripts/github/run-local-stack-suites.mjs";
import {
  discoverProgramSuites,
  selectShardFiles,
} from "../../../../scripts/github/run-realstack-shard.mjs";
import { REAL_DATABASE_TEST } from "../../../../scripts/verify/test-runners.mts";
import { describe, expect, it, test } from "vitest";

import {
  expectRealstackStep,
  ONE_FILE_AT_A_TIME,
  migrationJobs,
  realstackStepProblems,
  stepTestPaths,
} from "./realstack-step";
import { SETUP_READY } from "../../helpers/local-supabase-steps";
import {
  PROGRAM_SHARD_COUNT,
  PROGRAM_SHARDS,
  REHEARSAL_ENDED,
  SEED_READY,
} from "../../helpers/migrate-jobs";
import { loadWorkflowJobs } from "../../helpers/workflow-yaml";
import type { WorkflowStep } from "../../helpers/workflow-yaml";

const A = "tests/unit/acceptance";
const F2250 = `${A}/issue-2250/tenant-guard.realstack.acceptance.test.ts`;
const F2260 = `${A}/issue-2260/donor-feed-preferences.realstack.acceptance.test.ts`;
const F2312 = `${A}/issue-2312/public-reads.realstack.acceptance.test.ts`;
const STEP = "Verify tenant isolation (real stack)";
const ENV = { TENANT_GUARD_IT_ADMIN_DATABASE_URL: `\${{ env.DATABASE_URL }}` };
const RUN = `bun x vitest run ${F2250} ${F2312}`;

/** A `migrate` job's steps with the real-stack step written as `run`. */
const stepsWith = (
  run: string,
  extra: Partial<WorkflowStep> = {},
): [WorkflowStep, WorkflowStep, WorkflowStep] => [
  { name: "Reject fork pull requests", run: "exit 1" },
  {
    name: "Apply migrations",
    run: "node scripts/verify/supabase-migrations.mjs",
  },
  { name: STEP, env: { ...ENV }, run, ...extra },
];

const problems = (run: string, extra?: Partial<WorkflowStep>) =>
  realstackStepProblems(stepsWith(run, extra), STEP, [F2312], ENV);

describe("realstackStepProblems (fixtures)", () => {
  it("a sound step has no problems, including a block scalar's newline or Bash line continuation", () => {
    expect(problems(RUN)).toEqual([]);
    expect(problems(`${RUN}\n`)).toEqual([]);
    expect(problems(`bun x vitest run \\\n  ${F2250} \\\n  ${F2312}`)).toEqual(
      [],
    );
    // Bash removes backslash-newline without adding a separator, so adjacent
    // paths become one argument and must be rejected.
    expect(problems(`bun x vitest run ${F2250}\\\n${F2312}`)).toContainEqual(
      expect.stringMatching(/not a plain test path|does not exist/),
    );
  });

  describe("kept from #2706", () => {
    it.each<[string, () => string[]]>([
      [
        "the file is not on the run line",
        () => problems(`bun x vitest run ${F2250}`),
      ],
      ["continue-on-error", () => problems(RUN, { "continue-on-error": true })],
      [
        "continue-on-error: false still counts",
        () => problems(RUN, { "continue-on-error": false }),
      ],
      ["an if", () => problems(RUN, { if: "github.event_name == 'push'" })],
      ["a different command", () => problems(`bunx vitest run ${F2312}`)],
      [
        "a wrong env value",
        () =>
          problems(RUN, {
            env: { TENANT_GUARD_IT_ADMIN_DATABASE_URL: "postgres://elsewhere" },
          }),
      ],
      ["a missing env", () => problems(RUN, { env: {} })],
    ])("rejects %s", (_label, run) => {
      expect(run()).not.toEqual([]);
    });

    it("rejects a step before Apply migrations or a weakened Apply migrations step", () => {
      const [fork, apply, step] = stepsWith(RUN);
      expect(
        realstackStepProblems([fork, step, apply], STEP, [F2312], ENV),
      ).toEqual([expect.stringMatching(/before Apply migrations/)]);
      expect(
        realstackStepProblems(
          [fork, { ...apply, run: "echo skipped" }, step],
          STEP,
          [F2312],
          ENV,
        ),
      ).toEqual([expect.stringMatching(/Apply migrations: does not run/)]);
      expect(
        realstackStepProblems(
          [fork, { ...apply, "continue-on-error": true }, step],
          STEP,
          [F2312],
          ENV,
        ),
      ).toEqual([
        expect.stringMatching(/Apply migrations: sets continue-on-error/),
      ]);
    });

    it("rejects a duplicated or missing step", () => {
      const steps = stepsWith(RUN);
      expect(
        realstackStepProblems([...steps, steps[2]], STEP, [F2312]),
      ).toEqual([expect.stringMatching(/exactly one/)]);
      expect(realstackStepProblems(steps, "Verify nothing", [F2312])).toEqual([
        expect.stringMatching(/exactly one/),
      ]);
    });
  });

  describe("seed step after bootstrap rehearsal", () => {
    const [fork, apply, step] = stepsWith(RUN, { if: SEED_READY });

    const bootstrap: WorkflowStep = {
      name: "Rehearse a seed-free production bootstrap and roll it back",
      id: "bootstrap",
      run: "node scripts/verify/production-bootstrap.mjs",
    };

    const seed: WorkflowStep = {
      name: "Apply demo seed",
      id: "seed",
      run: 'psql "$DATABASE_URL" -f supabase/seed.sql -v ON_ERROR_STOP=1',
    };

    it("accepts REHEARSAL_ENDED on the seed step only right after the blocking bootstrap rehearsal", () => {
      expect(
        realstackStepProblems([fork, apply, seed, step], STEP, [F2312], ENV),
      ).toEqual([]);
      expect(
        realstackStepProblems(
          [fork, apply, bootstrap, { ...seed, if: REHEARSAL_ENDED }, step],
          STEP,
          [F2312],
          ENV,
        ),
      ).toEqual([]);
    });

    it.each<[string, WorkflowStep[]]>([
      [
        "REHEARSAL_ENDED without a bootstrap rehearsal step",
        [fork, apply, { ...seed, if: REHEARSAL_ENDED }, step],
      ],
      [
        "an arbitrary if on the seed step",
        [fork, apply, bootstrap, { ...seed, if: "always()" }, step],
      ],
      [
        "a non-blocking bootstrap rehearsal",
        [
          fork,
          apply,
          { ...bootstrap, "continue-on-error": true },
          { ...seed, if: REHEARSAL_ENDED },
          step,
        ],
      ],
      [
        "a conditional bootstrap rehearsal",
        [
          fork,
          apply,
          { ...bootstrap, if: "github.event_name == 'push'" },
          { ...seed, if: REHEARSAL_ENDED },
          step,
        ],
      ],
      [
        "a bootstrap rehearsal running a different command",
        [
          fork,
          apply,
          { ...bootstrap, run: "echo ok" },
          { ...seed, if: REHEARSAL_ENDED },
          step,
        ],
      ],
      [
        "a bootstrap rehearsal placed before Apply migrations",
        [fork, bootstrap, apply, { ...seed, if: REHEARSAL_ENDED }, step],
      ],
      [
        "another step between bootstrap rehearsal and Apply demo seed",
        [
          fork,
          apply,
          bootstrap,
          { name: "Extra step", run: "echo ok" },
          { ...seed, if: REHEARSAL_ENDED },
          step,
        ],
      ],
    ])("rejects %s", (_label, steps) => {
      expect(realstackStepProblems(steps, STEP, [F2312], ENV)).toEqual([
        expect.stringMatching(/blocking demo seed/),
      ]);
    });
  });

  describe("the run line holds only the command and plain test paths", () => {
    it.each([
      `${RUN} || true`,
      `${RUN} || true # flaky`,
      `(${RUN} || true)`,
      `${RUN} || echo failed`,
      `${RUN} || /bin/true`,
      `${RUN}; true`,
      `${RUN} || true; echo ok`,
      `set +e\n${RUN}`,
      `${RUN}\nexit 0`,
      `${RUN} && echo ok`,
      `${RUN} 2>&1 | tee realstack.log`,
      `${RUN} --passWithNoTests`,
      `${RUN} $EXTRA_FILES`,
      `${RUN} "${A}/issue-2402/crm-table-preferences.realstack.acceptance.test.ts"`,
    ])("rejects %j", (run) => {
      expect(problems(run)).toContainEqual(
        expect.stringMatching(/not a plain test path/),
      );
    });

    it("rejects a test path that does not exist (vitest would skip it)", () => {
      const missing = `${A}/issue-9999/missing.realstack.acceptance.test.ts`;
      expect(problems(`${RUN} ${missing}`)).toEqual([
        expect.stringMatching(/issue-9999.*does not exist/),
      ]);
    });

    it("rejects a step that names no test file", () => {
      expect(
        realstackStepProblems(stepsWith("bun x vitest run"), STEP, []),
      ).toEqual([expect.stringMatching(/names no test file/)]);
    });

    // #2716 review: Bash runs each line as its own command, so a path on a
    // later line is not a vitest argument.
    it.each([`bun x vitest run\n${F2312}`, `${RUN}\n${F2250}`])(
      "rejects a run spread over lines: %j",
      (run) => {
        expect(problems(run)).toContainEqual(
          expect.stringMatching(/run spans several lines/),
        );
      },
    );
  });

  // #2716 review: keys other than name, env and run change how the run line
  // executes (its shell, its directory) without changing the line itself.
  describe("the step carries nothing but name, env and run", () => {
    it.each<[string, Partial<WorkflowStep>, RegExp]>([
      ["a shell template", { shell: "bash {0} || true" }, /sets 'shell'/],
      [
        "a working directory",
        { "working-directory": "apps/admin" },
        /sets 'working-directory'/,
      ],
      ["a timeout", { "timeout-minutes": 1 }, /sets 'timeout-minutes'/],
    ])("rejects %s", (_label, extra, message) => {
      expect(problems(RUN, extra)).toEqual([expect.stringMatching(message)]);
    });

    it("rejects a step-level DATABASE_URL, which redirects the job's migrated database", () => {
      expect(
        problems(RUN, {
          env: { ...ENV, DATABASE_URL: "postgres://elsewhere" },
        }),
      ).toEqual([expect.stringMatching(/sets DATABASE_URL/)]);
    });

    it("allows DATABASE_URL when the caller expects that exact value", () => {
      const env = { DATABASE_URL: `\${{ env.DATABASE_URL }}` };
      expect(
        realstackStepProblems(stepsWith(RUN, { env }), STEP, [F2312], env),
      ).toEqual([]);
    });
  });

  // #2714 runs its program's suites with one Bash glob. Bash expands it to
  // the matching files before vitest starts, so each match is a test path.
  describe("a Bash glob on the run line", () => {
    const GLOB = `${A}/issue-22[56]0/*.realstack.acceptance.test.ts`;

    const globProblems = (run: string, files: readonly string[]) =>
      realstackStepProblems(stepsWith(run), STEP, files, ENV);

    it("counts each file the glob matches as run", () => {
      expect(globProblems(`bun x vitest run ${GLOB}`, [F2250, F2260])).toEqual(
        [],
      );
      expect(
        stepTestPaths({ run: `bun x vitest run ${GLOB} ${F2312}` }),
      ).toEqual([F2250, F2260, F2312]);
    });

    it("rejects a glob that does not match an expected file", () => {
      expect(globProblems(`bun x vitest run ${GLOB}`, [F2312])).toEqual([
        expect.stringMatching(/does not run .*issue-2312/),
      ]);
    });

    it("rejects a glob that matches no file (Bash would pass it on as text)", () => {
      expect(
        globProblems(
          `bun x vitest run ${A}/issue-99[0-9]9/*.realstack.acceptance.test.ts`,
          [],
        ),
      ).toEqual([expect.stringMatching(/matches no file/)]);
    });

    it("rejects a glob that matches a file that is not a test", () => {
      expect(
        globProblems(`bun x vitest run ${A}/shared/realstack-step.*`, []),
      ).toEqual([expect.stringMatching(/realstack-step\.ts, not a test path/)]);
    });

    it.each([
      `bun x vitest run ${A}/issue-{2250,2260}/*.realstack.acceptance.test.ts`,
      `bun x vitest run ${A}/issue-22[56]0/*.realstack.acceptance.test.ts || true`,
      `bun x vitest run ${A}/issue-22[5/*.realstack.acceptance.test.ts`,
      `bun x vitest run "${GLOB}"`,
    ])("rejects %j", (run) => {
      expect(globProblems(run, [])).toContainEqual(
        expect.stringMatching(/not a plain test path/),
      );
    });

    it("finds no test paths in a step that does not run vitest", () => {
      expect(stepTestPaths({ run: `node scripts/x.mjs ${F2250}` })).toEqual([]);
    });
  });

  describe("a step that runs its files one at a time", () => {
    const SERIAL = `bun x vitest run ${ONE_FILE_AT_A_TIME} ${F2250} ${F2312}`;

    const serialProblems = (run: string, extra?: Partial<WorkflowStep>) =>
      realstackStepProblems(stepsWith(run, extra), STEP, [F2312], ENV, {
        oneFileAtATime: true,
      });

    it("accepts the flag right after the command and counts the paths after it", () => {
      expect(serialProblems(SERIAL)).toEqual([]);
      expect(problems(SERIAL)).toEqual([]);
      expect(stepTestPaths({ run: SERIAL })).toEqual([F2250, F2312]);
    });

    it("rejects a step that went back to running its files in parallel", () => {
      expect(serialProblems(RUN)).toEqual([
        expect.stringMatching(
          /does not start with 'bun x vitest run --no-file-parallelism', so its files run in parallel/,
        ),
      ]);
    });

    it.each([
      `${RUN} ${ONE_FILE_AT_A_TIME}`,
      `bun x vitest run ${ONE_FILE_AT_A_TIME} ${ONE_FILE_AT_A_TIME} ${F2312}`,
      `bun x vitest run ${ONE_FILE_AT_A_TIME} --file-parallelism ${F2312}`,
      `bun x vitest run ${ONE_FILE_AT_A_TIME} --maxWorkers=4 ${F2312}`,
      `bun x vitest run --maxWorkers=1 ${F2250} ${F2312}`,
    ])("rejects %j", (run) => {
      expect(serialProblems(run)).toContainEqual(
        expect.stringMatching(/not a plain test path/),
      );
    });

    it("rejects VITEST_MAX_WORKERS on the step, which overrides the flag", () => {
      expect(
        serialProblems(SERIAL, { env: { ...ENV, VITEST_MAX_WORKERS: "4" } }),
      ).toEqual([expect.stringMatching(/sets VITEST_MAX_WORKERS/)]);
    });
  });

  describe("a shard-runner step", () => {
    const SHARD_RUN = "node scripts/github/run-realstack-shard.mjs 1/6";
    const shardOneFiles = selectShardFiles(discoverProgramSuites(), 1, 6);

    const shardProblems = (run: string, extra?: Partial<WorkflowStep>) =>
      realstackStepProblems(
        stepsWith(run, extra),
        STEP,
        shardOneFiles.slice(0, 1),
        ENV,
        { oneFileAtATime: true },
      );

    it("accepts a valid shard runner command and resolves its files", () => {
      expect(shardProblems(SHARD_RUN)).toEqual([]);
      expect(stepTestPaths({ run: SHARD_RUN })).toEqual(shardOneFiles);
    });

    it.each([
      `${SHARD_RUN} || true`,
      "node scripts/github/run-realstack-shard.mjs 0/6",
      "node scripts/github/run-realstack-shard.mjs 7/6",
      "node scripts/github/run-realstack-shard.mjs 1/6 extra",
      "node scripts/github/run-realstack-shard.mjs",
    ])("rejects %j", (run) => {
      expect(shardProblems(run)).toContainEqual(
        expect.stringMatching(/<shard>\/<total>/),
      );
    });

    it("rejects VITEST_MAX_WORKERS on a shard step", () => {
      expect(
        shardProblems(SHARD_RUN, {
          env: { ...ENV, VITEST_MAX_WORKERS: "4" },
        }),
      ).toEqual([expect.stringMatching(/sets VITEST_MAX_WORKERS/)]);
    });
  });
});

const MINIMUM_REAL_DATABASE_FILES = 168;

/** Real-database test files on disk, so a new one cannot go unwired. */
const discovered = (directory = "tests/unit"): string[] =>
  readdirSync(directory, { recursive: true, encoding: "utf-8" })
    .map((f) => `tests/unit/${f.split(path.sep).join("/")}`)
    .filter((f) => REAL_DATABASE_TEST.test(f))
    .sort();

function requiredDatabaseFiles(files = discovered()): string[] {
  if (files.length < MINIMUM_REAL_DATABASE_FILES) {
    throw new Error(
      `found ${files.length} real-database files; expected at least ${MINIMUM_REAL_DATABASE_FILES}`,
    );
  }

  return files;
}

test("rejects an incomplete discovery instead of silently dropping its per-file checks", () => {
  expect(() => requiredDatabaseFiles([])).toThrow(
    /found 0 real-database files/,
  );
  expect(() =>
    requiredDatabaseFiles(
      discovered().slice(0, MINIMUM_REAL_DATABASE_FILES - 1),
    ),
  ).toThrow(/real-database files/);
});

test("includes a new real-database file on disk even when no step claims it", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "realstack-discovery-"));

  try {
    writeFileSync(path.join(directory, "new-unwired.realstack.test.ts"), "");
    const [orphan] = discovered(directory);
    expect(orphan).toBe("tests/unit/new-unwired.realstack.test.ts");

    if (orphan === undefined) {
      throw new TypeError("Missing orphan");
    }

    expect(requiredDatabaseFiles([...discovered(), orphan])).toContain(orphan);
    expect(
      migrationJobs()
        .flatMap((job) => job.steps ?? [])
        .filter((step) => stepTestPaths(step).includes(orphan)),
    ).toHaveLength(0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** Read relative test modules, including harness re-exports, once per suite. */
const withLocalImports = (
  file: string,
  seen = new Set<string>(),
): { file: string; text: string }[] => {
  const normalized = path.normalize(file);

  if (seen.has(normalized)) {
    return [];
  }

  seen.add(normalized);
  const text = readFileSync(file, "utf-8");

  const local = [...text.matchAll(/\bfrom\s+["'](\.\.?\/[^"']+)["']/g)].flatMap(
    (match) => {
      const target = path.join(path.dirname(file), `${match[1]}.ts`);

      return target.startsWith(`tests${path.sep}unit${path.sep}`) &&
        existsSync(target)
        ? [target]
        : [];
    },
  );

  return [
    { file, text },
    ...local.flatMap((target) => withLocalImports(target, seen)),
  ];
};

/** The database URL inputs read by one suite or helper module. */
const readDatabaseUrlVariables = (
  text: string,
  file = "fixture.ts",
): string[] => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const variables: string[] = [];

  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);

    if (
      !ts.isPropertyAccessExpression(node) &&
      !ts.isElementAccessExpression(node)
    ) {
      return;
    }

    const env = node.expression;

    if (
      !ts.isPropertyAccessExpression(env) ||
      env.name.text !== "env" ||
      !ts.isIdentifier(env.expression) ||
      env.expression.text !== "process"
    ) {
      return;
    }

    let name: string | undefined;

    if (ts.isPropertyAccessExpression(node)) {
      name = node.name.text;
    } else if (ts.isStringLiteralLike(node.argumentExpression)) {
      name = node.argumentExpression.text;
    }

    if (name && /^[A-Z_]*DATABASE_URL$/.test(name)) {
      variables.push(name);
    }
  };

  visit(source);

  return variables;
};

const databaseUrlVariables = (file: string): string[] => [
  ...new Set(
    withLocalImports(file).flatMap(({ file: sourceFile, text }) =>
      readDatabaseUrlVariables(text, sourceFile),
    ),
  ),
];

describe("database URL inputs", () => {
  it.each([
    "process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL",
    'process.env["TENANT_GUARD_IT_ADMIN_DATABASE_URL"]',
    "process.env['TENANT_GUARD_IT_ADMIN_DATABASE_URL']",
  ])("recognizes %s", (source) => {
    expect(readDatabaseUrlVariables(source)).toEqual([
      "TENANT_GUARD_IT_ADMIN_DATABASE_URL",
    ]);
  });

  it.each([
    "// Do not use process.env.LEGACY_DATABASE_URL here.",
    '/* Avoid process.env["LEGACY_DATABASE_URL"]. */',
    'const example = "process.env.LEGACY_DATABASE_URL";',
    `const example = 'process.env["LEGACY_DATABASE_URL"]';`,
    "const example = `process.env.LEGACY_DATABASE_URL`;",
    "process.env[DYNAMIC_DATABASE_URL];",
    "other.process.env.LEGACY_DATABASE_URL;",
  ])("ignores %s", (source) => {
    expect(readDatabaseUrlVariables(source)).toEqual([]);
  });

  it("recognizes a read inside a template substitution", () => {
    expect(
      readDatabaseUrlVariables(`\`\${process.env.DATABASE_URL}\``),
    ).toEqual(["DATABASE_URL"]);
  });

  it("ignores unrelated variables and longer names", () => {
    expect(
      readDatabaseUrlVariables(`
        process.env.API_URL;
        process.env.DATABASE_URL_BACKUP;
        process.env["DATABASE_URL_BACKUP"];
      `),
    ).toEqual([]);
  });
});

describe("every real-database test file runs in a blocking migrate step (#2706)", () => {
  const scheduled = migrationJobs().flatMap((job) =>
    (job.steps ?? []).flatMap((step) => {
      const paths = stepTestPaths(step);

      return paths.map((file) => ({
        file,
        job,
        step,
        serial: paths.length > 1,
      }));
    }),
  );

  it.each(requiredDatabaseFiles())("%s", (file) => {
    const matches = scheduled.filter((proof) => proof.file === file);
    expect(
      matches.map(({ step }) => step.name),
      "database steps that run it",
    ).toHaveLength(1);
    const proof = matches[0];

    if (proof === undefined) {
      throw new TypeError("Missing proof");
    }

    const { job, step, serial } = proof;
    const variables = databaseUrlVariables(file);
    expect(variables, "the database URL variables it reads").not.toHaveLength(
      0,
    );

    // DATABASE_URL comes from the job. Each other input comes from the step
    // and must point at the same migrated database.
    const env = Object.fromEntries(
      variables
        .filter((variable) => variable !== "DATABASE_URL")
        .map((variable) => [variable, `\${{ env.DATABASE_URL }}`]),
    );

    if (!job.steps || step.name === undefined) {
      throw new TypeError("Missing scheduled step");
    }

    expect(
      realstackStepProblems(job.steps, step.name, [file], env, {
        oneFileAtATime: serial,
      }),
    ).toEqual([]);
    const jobEnv = job.env;
    expect(
      isRecord(jobEnv) ? jobEnv.DATABASE_URL : undefined,
      "migrate job sets DATABASE_URL",
    ).toEqual(expect.stringMatching(/\S/));
  });
});

describe("required PostgREST suites run on the local Supabase stack (#2706)", () => {
  const job = loadWorkflowJobs(".github/workflows/local-supabase.yml")[
    "local-supabase"
  ];

  it.each([
    "issue-2674/app-health",
    "issue-2675/missionary-handler-authority",
    "issue-2676/membership-invitations",
    "issue-2676/sites",
    "issue-2676/tenant-records",
    "issue-2677/crm-reads",
    "issue-2677/demo-care-person",
    "issue-2677/field-policy-reader",
    "issue-2677/member-care",
    "issue-2679/media-storage",
    "issue-2680/review-routes",
    "issue-2680/public-admission",
    "issue-2678/workspace",
    "issue-2681/wp8b-readers",
  ])(
    "runs %s in a blocking step (AL-2680 fix round T7 adds the review routes)",
    (suite) => {
      const file = `${A}/${suite}.postgrest.acceptance.test.ts`;
      expect(discoverSuites().has(file)).toBe(true);

      const runs = job?.steps?.filter(
        (s) => s.run === "node scripts/github/run-local-stack-suites.mjs",
      );

      expect(runs).toHaveLength(1);

      if (!runs || runs[0] === undefined) {
        throw new TypeError("Missing run");
      }

      expect(runs[0].if).toBe(SETUP_READY);
      expect(runs[0]).not.toHaveProperty("continue-on-error");
    },
  );
});

describe("#2714's real-stack steps (AL-2671 stage 1)", () => {
  const MIGRATED = `\${{ env.DATABASE_URL }}`;
  const programSuites = discoverProgramSuites();

  it.each(PROGRAM_SHARDS)(
    "shard $shard runs its auto-discovered slice, one at a time",
    ({ shard, run }) => {
      const files = selectShardFiles(
        programSuites,
        Number(shard),
        PROGRAM_SHARD_COUNT,
      );

      expect(files.length).toBeGreaterThan(0);

      const step = expectRealstackStep(
        `Verify AL-2671 program suites, shard ${shard} (real stack)`,
        files,
        { TENANT_GUARD_IT_ADMIN_DATABASE_URL: MIGRATED },
        { oneFileAtATime: true },
      );

      expect(step.run?.trim()).toBe(run);
      expect(stepTestPaths(step).sort()).toEqual([...files].sort());
    },
  );

  it("the six program shards partition every non-explicit real-database suite with no overlaps", () => {
    const allShardFiles = PROGRAM_SHARDS.flatMap(({ shard }) =>
      selectShardFiles(programSuites, Number(shard), PROGRAM_SHARD_COUNT),
    );

    expect(new Set(allShardFiles).size).toBe(allShardFiles.length);
    expect([...allShardFiles].sort()).toEqual(programSuites);
  });

  it("the release step runs the release database and CMS role suites", () => {
    const files = requiredDatabaseFiles().filter((f) => !f.startsWith(`${A}/`));

    const step = expectRealstackStep(
      "Verify release job database steps, schema fingerprint and CMS roles (real stack)",
      files,
      {
        RELEASE_IT_ADMIN_DATABASE_URL: MIGRATED,
        TENANT_GUARD_IT_ADMIN_DATABASE_URL: MIGRATED,
      },
    );

    expect(stepTestPaths(step).sort()).toEqual(files.sort());
  });
});
