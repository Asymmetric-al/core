import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, globSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { isLoopbackDatabaseUrl } from "../../packages/env/src/database-url.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

function select(pattern) {
  const files = globSync(
    `tests/unit/acceptance/issue-${pattern}.realstack.acceptance.test.ts`,
  );

  assert.ok(files.length > 0, `No program files matched ${pattern}`);

  return files.sort();
}

export function programGroups() {
  const early = select("267[0-4]/*");
  const middle = select("267[5-9]/*");
  const inventory = select("26[78][0-9]/*");

  const groups = {
    "current-a": early,
    "current-b": middle,
    "current-c": select("268[0-9]/*"),
    "candidate-a": [...early, ...select("2681/[!w]*")],
    "candidate-b": [...middle, ...select("268[2-9]/*")],
    "candidate-c": [...select("2680/*"), ...select("2681/w*")],
  };

  for (const plan of ["current", "candidate"]) {
    const files = Object.entries(groups).flatMap(([name, group]) =>
      name.startsWith(plan) ? group : [],
    );

    assert.deepEqual(files.sort(), inventory, `Invalid ${plan} inventory`);
  }

  return groups;
}

export function groupsForTrial(trial) {
  if (trial === "logging") {
    const late = select("268[0-9]/*");

    return { "current-log": late, "candidate-notice": late };
  }

  assert.equal(trial, "balance", "Unknown program trial");

  return programGroups();
}

const benchmark =
  "tests/unit/acceptance/issue-2681/bulk-receipt-resend-timing.realstack.acceptance.test.ts";

function expectedSkip(file, test) {
  if (file === benchmark) {
    return test.fullName.endsWith(
      "measures the database time of three committed calls and reports their median",
    );
  }

  if (
    file.endsWith("/issue-2677/crm-directory.realstack.acceptance.test.ts") &&
    /^accepts one application chunk and rejects an extra ID through (tenant_member_directory|crm_missionary_labels)$/u.test(
      test.fullName,
    )
  ) {
    return true;
  }

  if (
    file.endsWith(
      "/issue-2681/giving-month-backfill.realstack.acceptance.test.ts",
    ) &&
    test.fullName.includes(
      "timing, only with MEASURE_GIVING_MONTH_BACKFILL_TIME=1",
    )
  ) {
    return true;
  }

  const line = test.location?.line;

  return (
    line &&
    /^(?:test|vitestTest)\.runIf\(IN_MIGRATE_JOB && !ADMIN_URL\)\(/u.test(
      readFileSync(file, "utf-8").split("\n")[line - 1],
    )
  );
}

export function fileInventory({ name, assertionResults }) {
  const file = path.relative(process.cwd(), name);

  assert.ok(assertionResults.length, `Empty file: ${file}`);

  let passed = 0;

  const cases = assertionResults.map((test) => {
    assert.ok(test.fullName, `Missing test identity: ${file}`);

    if (test.status === "passed") {
      passed += 1;
    } else {
      assert.equal(test.status, "skipped", `Failed or pending test: ${file}`);

      if (!expectedSkip(file, test)) {
        throw new Error(
          `Unexpected skipped test: ${file}:${test.location?.line}`,
        );
      }
    }

    return JSON.stringify([test.id, test.fullName, test.status]);
  });

  assert.ok(passed || file === benchmark, `All tests skipped: ${file}`);

  if (
    file.endsWith(
      "/issue-2681/giving-report-aggregate.realstack.acceptance.test.ts",
    )
  ) {
    assert.ok(
      assertionResults.some(
        (test) =>
          test.status === "passed" &&
          test.fullName.startsWith("AL-2681 staff giving report aggregate "),
      ),
      `Missing database report cases: ${file}`,
    );
  }

  return {
    file,
    passed,
    skipped: cases.length - passed,
    digest: createHash("sha256")
      .update(JSON.stringify(cases.sort()))
      .digest("hex"),
  };
}

export function comparePrograms(reports, round, trial = "balance") {
  const groups = groupsForTrial(trial);

  assert.deepEqual(
    reports.map(({ group }) => group).sort(),
    Object.keys(groups).sort(),
    "Missing or duplicate group",
  );

  const seen = new Map();

  const lines = [
    `## Program balance trial · ${round}`,
    "",
    "Review matched skips before promotion. Only missing-database guards, separate CRM API checks and opt-in timings may skip. Verify tests conditional on registration against the required jobs.",
    "",
    "| Group | Files | Passed | Skipped | Test time |",
    "| --- | ---: | ---: | ---: | ---: |",
  ];

  for (const report of reports) {
    const { group, elapsedMs, inventory } = report;

    assert.equal(report.round, round, "Mixed trial rounds");
    assert.ok(Number.isSafeInteger(elapsedMs) && elapsedMs > 0, "Invalid time");
    assert.deepEqual(
      inventory.map(({ file }) => file).sort(),
      groups[group],
      `Invalid ${group} file inventory`,
    );

    let passed = 0;
    let skipped = 0;

    for (const row of inventory) {
      if (seen.has(row.file)) {
        assert.deepEqual(
          row,
          seen.get(row.file),
          `Case or outcome mismatch: ${row.file}`,
        );
      }

      seen.set(row.file, row);
      passed += row.passed;
      skipped += row.skipped;
    }

    lines.push(
      `| ${group} | ${inventory.length} | ${passed} | ${skipped} | ${elapsedMs} ms |`,
    );
  }

  for (const plan of ["current", "candidate"]) {
    const times = reports
      .filter(({ group }) => group.startsWith(plan))
      .map(({ elapsedMs }) => elapsedMs);

    lines.push("", `Slowest ${plan} test step took ${Math.max(...times)} ms.`);
  }

  return lines.join("\n");
}

const reportPath = (env) => path.join(env.RUNNER_TEMP, "program-tests.json");

export default class ProgramReporter {
  files = [];
  results = [];

  onTestModuleCollected(module) {
    this.files.push({
      name: module.moduleId,
      cases: [...module.children.allTests()].map(
        ({ id, fullName, location }) => ({ id, fullName, location }),
      ),
    });
  }

  onTestCaseResult(test) {
    const { state } = test.result();
    const skipped = state === "pending" && test.parent.state() === "skipped";
    this.results.push([test.id, skipped ? "skipped" : state]);
  }

  onTestRunEnd(_modules, errors, reason) {
    if (reason === "passed" && !errors.length) {
      writeFileSync(
        reportPath(process.env),
        JSON.stringify({ files: this.files, results: this.results }),
      );
    }
  }
}

export function programInventory({ files, results }) {
  const outcomes = new Map(results);

  assert.equal(outcomes.size, results.length, "Duplicate case result");

  const inventory = files.map(({ name, cases }) => {
    const assertionResults = cases.map((test) => {
      const status = outcomes.get(test.id);

      assert.ok(
        outcomes.delete(test.id),
        `Missing result or duplicate case: ${name}:${test.location?.line}`,
      );

      return { ...test, status };
    });

    return fileInventory({ name, assertionResults });
  });

  assert.equal(outcomes.size, 0, "Unexpected case results");

  return inventory;
}

export function programArguments(group, env) {
  const files = Object.entries(groupsForTrial(env.PROGRAM_TRIAL)).find(
    ([key]) => key === group,
  )?.[1];

  assert.ok(files, "Unknown program group");
  assert.equal(
    env.CORE_GIVING_LOG_CONTROL,
    group === "current-log" ? "1" : "0",
    "Unexpected giving report logging level",
  );
  assert.ok(
    env.GITHUB_ACTIONS === "true" && env.GITHUB_JOB === "migrate",
    "Expected a recognized migration job",
  );
  assert.ok(
    isLoopbackDatabaseUrl(env.DATABASE_URL) &&
      env.PAYLOAD_DATABASE_URI === env.DATABASE_URL &&
      env.TENANT_GUARD_IT_ADMIN_DATABASE_URL === env.DATABASE_URL,
    "Expected the isolated job database",
  );

  return [
    "x",
    "vitest",
    "run",
    "--no-file-parallelism",
    "--includeTaskLocation",
    "--reporter=default",
    "--reporter=./scripts/ci/program-balance.mjs",
    ...(env.PROGRAM_SHUFFLE === "true"
      ? ["--sequence.shuffle.files", "--sequence.seed=2671"]
      : []),
    ...files,
  ];
}

function main(group, env) {
  assert.ok(
    env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.GITHUB_REF === "refs/heads/develop" &&
      env.GITHUB_REPOSITORY === "Asymmetric-al/core",
    "Only manual trials on develop are supported",
  );

  const trial = env.PROGRAM_TRIAL;
  const round = `${trial} · ${env.GITHUB_SHA} · ${env.GITHUB_RUN_ID}/${env.GITHUB_RUN_ATTEMPT} · shuffle ${env.PROGRAM_SHUFFLE}`;

  if (group === "compare") {
    const reports = Object.keys(groupsForTrial(trial)).map((name) => {
      const receipt = path.join(
        env.RUNNER_TEMP,
        "program-balance",
        `${name}.json`,
      );

      return JSON.parse(readFileSync(receipt, "utf-8"));
    });

    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `${comparePrograms(reports, round, trial)}\n`,
    );

    return;
  }

  const args = programArguments(group, env);
  const start = performance.now();

  execFileSync("bun", args, { shell: false, stdio: "inherit" });

  const elapsedMs = Math.round(performance.now() - start);

  const inventory = programInventory(
    JSON.parse(readFileSync(reportPath(env), "utf-8")),
  );

  writeFileSync(
    path.join(env.RUNNER_TEMP, `${group}.json`),
    JSON.stringify({ group, round, elapsedMs, inventory }),
  );
}

if (invokedDirectly(import.meta.url)) {
  main(process.argv[2], process.env);
}
