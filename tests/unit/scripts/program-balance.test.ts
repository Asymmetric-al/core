import { globSync, readFileSync } from "node:fs";
import path from "node:path";

import { assert, expect, test } from "vitest";
import { z } from "zod";

import ProgramReporter, {
  comparePrograms,
  fileInventory,
  groupsForTrial,
  programArguments,
  programGroups,
  programInventory,
} from "../../../scripts/ci/program-balance.mjs";
import {
  evaluateExpression,
  parseExpression,
} from "../helpers/github-expression";
import {
  MIGRATION_JOBS,
  PROGRAM_SHARDS,
  SEED_READY,
} from "../helpers/migrate-jobs";
import {
  allSteps,
  loadWorkflowJobs,
  parseWorkflowSource,
  workflowJobs,
  workflowTriggerEvents,
} from "../helpers/workflow-yaml";

const prefix = "tests/unit/acceptance/issue-";
const suffix = ".realstack.acceptance.test.ts";

test("both plans cover the actual migration program once, including both sides of 2681", () => {
  const groups = programGroups();

  const current = PROGRAM_SHARDS.map(({ pattern }) =>
    globSync(`${prefix}${pattern}/*${suffix}`).sort(),
  );

  expect([
    groups["current-a"],
    groups["current-b"],
    groups["current-c"],
  ]).toEqual(current);

  const candidate = [
    groups["candidate-a"],
    groups["candidate-b"],
    groups["candidate-c"],
  ];

  expect(candidate.flat().sort()).toEqual(current.flat().sort());
  expect(groups["candidate-a"]).toContain(
    `${prefix}2681/giving-report-aggregate${suffix}`,
  );
  expect(groups["candidate-c"]).toContain(
    `${prefix}2681/wp8c2-staff-actions${suffix}`,
  );
});

const file = `${prefix}2670/permissions${suffix}`;
const benchmark = `${prefix}2681/bulk-receipt-resend-timing${suffix}`;
const givingReport = `${prefix}2681/giving-report-aggregate${suffix}`;

function result(name: string, status = "passed", fullName = "checks grants") {
  return {
    name: path.resolve(name),
    status: "passed",
    assertionResults: [
      { id: "one", fullName, status, failureMessages: ["never publish"] },
    ],
  };
}

test("a receipt binds test identity and outcome without keeping console output or failure details", () => {
  const files = [
    result(file),
    result(
      benchmark,
      "skipped",
      "measures the database time of three committed calls and reports their median",
    ),
  ].map(fileInventory);

  expect(files).toMatchObject([
    { file, passed: 1, skipped: 0 },
    { file: benchmark, passed: 0, skipped: 1 },
  ]);
  expect(JSON.stringify(files)).not.toContain("never publish");
  expect(() => fileInventory(result(file, "skipped"))).toThrow(/skipped/i);
  expect(() => fileInventory(result(file, "failed"))).toThrow(/failed/i);
  expect(() =>
    fileInventory({ ...result(file), assertionResults: [] }),
  ).toThrow(/empty/i);
});

test("passing helper cases cannot hide a skipped database suite in both layouts", () => {
  const helpers = Array.from({ length: 6 }, (_, id) => ({
    id: String(id),
    fullName: "parser example",
    status: "passed",
  }));

  const guardLine =
    readFileSync(givingReport, "utf-8")
      .split("\n")
      .findIndex((line) =>
        line.startsWith("test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)"),
      ) + 1;

  const guard = {
    id: "guard",
    fullName: "requires the migrated database",
    status: "skipped",
    location: { line: guardLine },
  };

  const real = {
    id: "report",
    fullName:
      "AL-2681 staff giving report aggregate over one filtered population > compares gifts",
    location: { line: guardLine + 10 },
  };

  const inventory = (status: string) =>
    fileInventory({
      ...result(givingReport),
      assertionResults: [...helpers, guard, { ...real, status }],
    });

  expect(inventory("passed")).toMatchObject({ passed: 7, skipped: 1 });
  expect(() => inventory("skipped")).toThrow(/unexpected skip.+giving-report/i);
  expect(() =>
    fileInventory({
      ...result(givingReport),
      assertionResults: [...helpers, guard],
    }),
  ).toThrow(/missing.+giving-report/i);
});

test("collected case IDs must finish exactly once even for identical titles", () => {
  const reporter = new ProgramReporter();
  const tests = ["one", "two"].map((id) => ({ id, fullName: "same title" }));
  const passed = (id: string) => ({ id, result: () => ({ state: "passed" }) });

  reporter.onTestModuleCollected({
    moduleId: file,
    children: { allTests: () => tests },
  });
  reporter.onTestCaseResult(passed("one"));

  const verify = () => {
    programInventory(reporter);
  };

  expect(verify).toThrow(/missing/i);
  reporter.onTestCaseResult(passed("two"));
  expect(verify).not.toThrow();
  reporter.onTestCaseResult(passed("one"));
  expect(verify).toThrow(/duplicate/i);
});

function trialReports(mode = "balance") {
  return Object.entries(groupsForTrial(mode)).map(([group, files], index) => ({
    group,
    round: "same revision, attempt and shuffle",
    elapsedMs: (index + 1) * 1000,
    inventory: files.map((name) =>
      fileInventory(
        result(
          name,
          "passed",
          "AL-2681 staff giving report aggregate > example",
        ),
      ),
    ),
  }));
}

test("the logging pair repeats the entire current C group on the same revision", () => {
  const files = programGroups()["current-c"];
  expect(groupsForTrial("logging")).toEqual({
    "current-log": files,
    "candidate-notice": files,
  });
  expect(files).toContain(givingReport);
  expect(() => groupsForTrial("unknown")).toThrow(/trial/i);

  const round = "same revision, attempt and shuffle";
  const rows = trialReports("logging");
  expect(comparePrograms(rows, round, "logging")).toContain("candidate-notice");
  expect(() => comparePrograms(rows, round)).toThrow(/group/i);
  const candidate = rows.at(-1);
  assert.isDefined(candidate);
  candidate.inventory.pop();
  expect(() => comparePrograms(rows, round, "logging")).toThrow(/inventory/i);
});

test("a complete pair compares identical cases across different jobs, including their slowest times", () => {
  const rows = trialReports();
  const round = "same revision, attempt and shuffle";

  expect(comparePrograms(rows, round)).toContain("3000 ms");
  expect(comparePrograms(rows, round)).toContain("6000 ms");
  expect(() => comparePrograms(rows.slice(1), round)).toThrow(/group/i);
  expect(() => comparePrograms(rows, "other attempt")).toThrow(/round/i);

  const candidate = rows.find((row) => row.group === "candidate-a");
  const first = candidate?.inventory[0];

  if (!(candidate && first)) {
    throw new Error("Missing candidate group");
  }

  candidate.inventory.push(first);
  expect(() => comparePrograms(rows, round)).toThrow(/inventory/i);
  candidate.inventory.pop();
  candidate.inventory.splice(
    0,
    1,
    fileInventory(result(first.file, "passed", "different check")),
  );
  expect(() => comparePrograms(rows, round)).toThrow(/case/i);
});

test("only a serial run on the job's own migrated database is admissible", () => {
  const url = "postgresql://localhost:5432/asymmetrical_test";

  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_JOB: "migrate",
    DATABASE_URL: url,
    PAYLOAD_DATABASE_URI: url,
    TENANT_GUARD_IT_ADMIN_DATABASE_URL: url,
    RUNNER_TEMP: "scratch",
    PROGRAM_SHUFFLE: "false",
    PROGRAM_TRIAL: "balance",
    CORE_GIVING_LOG_CONTROL: "0",
  };

  const normal = programArguments("current-a", env);
  const logging = { ...env, PROGRAM_TRIAL: "logging" };
  const control = { ...logging, CORE_GIVING_LOG_CONTROL: "1" };
  expect(programArguments("current-log", control)).toEqual(
    programArguments("candidate-notice", logging),
  );
  expect(() => programArguments("current-log", logging)).toThrow(/level/i);
  expect(() => programArguments("candidate-notice", control)).toThrow(/level/i);
  expect(() => programArguments("current-a", control)).toThrow(/group/i);

  expect(normal).toContain("--no-file-parallelism");
  expect(normal).not.toContain("--sequence.shuffle.files");
  expect(normal).toContain("--includeTaskLocation");
  expect(normal).toContain("--reporter=./scripts/ci/program-balance.mjs");
  expect(
    programArguments("current-a", { ...env, PROGRAM_SHUFFLE: "true" }),
  ).toContain("--sequence.shuffle.files");
  expect(() =>
    programArguments("current-a", {
      ...env,
      TENANT_GUARD_IT_ADMIN_DATABASE_URL: "",
    }),
  ).toThrow(/database/i);
  expect(() => programArguments("disabled", env)).toThrow(/group/i);
  expect(() =>
    programArguments("current-a", { ...env, GITHUB_JOB: "trial" }),
  ).toThrow(/migration job/i);
});

test("only a manual develop run can start the isolated shadow jobs, with no protected check names", () => {
  const source = readFileSync(".github/workflows/program-balance.yml", "utf-8");
  const workflow = parseWorkflowSource(source);
  const { migrate, compare } = workflowJobs(workflow);

  assert.isDefined(migrate);
  assert.isDefined(compare);
  expect(workflowTriggerEvents(workflow)).toEqual(["workflow_dispatch"]);
  expect(workflow.permissions).toEqual({ contents: "read", packages: "read" });
  expect(source).not.toContain("secrets.");
  expect(migrate.if).toBe(
    "github.repository == 'Asymmetric-al/core' && github.ref == 'refs/heads/develop'",
  );
  expect(migrate.name).toMatch(/^Program balance trial /);
  expect(MIGRATION_JOBS).toContain("migrate");
  expect(migrate.strategy).toMatchObject({
    "max-parallel": 3,
    "fail-fast": false,
  });
  expect(compare.needs).toBe("migrate");
  expect(compare.if).toBeUndefined();

  const current = loadWorkflowJobs(".github/workflows/ci-integration.yml")[
    "migrate-program-2670-2674"
  ];

  assert.isDefined(current);
  expect(migrate.services).toEqual(current.services);
  expect(migrate.env).toEqual(current.env);

  const steps = allSteps(migrate);
  const seed = steps.findIndex((step) => step.id === "seed");
  const baseline = allSteps(current);
  const currentSeed = baseline.findIndex((step) => step.id === "seed");

  expect(steps.slice(0, seed - 1)).toEqual(baseline.slice(1, currentSeed));
  expect(steps[seed - 1]?.run).toBe(
    "node scripts/db/require-disposable-database.mjs --url-env DATABASE_URL",
  );
  expect(steps[seed]).toEqual(baseline[currentSeed]);
  expect(steps[seed + 1]?.if).toBe(SEED_READY);

  const { matrix } = z
    .object({ matrix: z.object({ group: z.string() }) })
    .parse(migrate.strategy);

  const control = z
    .string()
    .parse(steps[seed + 1]?.env?.CORE_GIVING_LOG_CONTROL);

  for (const trial of ["logging", "balance"]) {
    const groups = Object.keys(groupsForTrial(trial));
    expect(
      evaluateExpression(parseExpression(matrix.group), {
        contexts: { inputs: { trial } },
      }),
    ).toEqual(groups);

    for (const group of groups) {
      expect(
        evaluateExpression(parseExpression(control), {
          contexts: { matrix: { group } },
        }),
      ).toBe(group === "current-log" ? "1" : "0");
    }
  }

  expect(steps[seed + 2]?.if).toBe("inputs.trial == 'logging'");
  expect(steps[seed + 2]?.run).toContain(
    'docker logs "$POSTGRES_ID" 2>&1 | wc -c',
  );
});
