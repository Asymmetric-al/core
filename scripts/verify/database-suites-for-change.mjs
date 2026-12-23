#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

export const SCHEMA_WIDE_SUITES = Object.freeze([
  "tests/unit/acceptance/issue-2250/tenant-guard.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2251/rls-posture.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2256/person-anchor.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2671/deny-policies-restrictive.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2671/n6-database-gate.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2671/public-function-execute.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2674/command-lane.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2675/capability-parity.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2675/cross-tenant-key-links.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2675/eve-actor-membership.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2675/membership-role-commands.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2675/two-tenant-table-read-sweep.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2677/eve-tenant-user-rows.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2677/private-reads.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2678/donor-party-required.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2678/worker-name-masking-sweep.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2681/eve-human-commands-a.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2681/wp8a-rest2a-tenant-gate.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2681/wp8c2-foreign-key-orphans.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2681/wp8d-1-allocation-writers.realstack.acceptance.test.ts",
  "tests/unit/cms/cms-database-roles.realstack.test.ts",
]);

export const MOST_CHANGED_SUITES = 40;

const DATABASE_SUITE =
  /^tests\/unit\/.+\.realstack(?:\.acceptance)?\.test\.ts$/;

export function needsDatabaseCheck(changedFiles) {
  return (
    !Array.isArray(changedFiles) ||
    changedFiles.some(
      (file) =>
        file.startsWith("supabase/migrations/") ||
        file === "supabase/seed.sql" ||
        DATABASE_SUITE.test(file),
    )
  );
}

export function suitesForChange(changedFiles, exists = existsSync) {
  const edited = [...new Set(changedFiles)]
    .filter(
      (file) =>
        DATABASE_SUITE.test(file) &&
        !SCHEMA_WIDE_SUITES.includes(file) &&
        exists(file),
    )
    .sort();

  const tooMany = edited.length > MOST_CHANGED_SUITES;

  return {
    changed: tooMany ? [] : edited,
    schemaWide: SCHEMA_WIDE_SUITES,
    leftToQueue: tooMany ? edited.length : 0,
  };
}

function runNode(args, root) {
  return spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" })
    .status;
}

export function runSuites({ changed, schemaWide }, root, run = runNode) {
  let status = 0;

  for (const suites of [changed, schemaWide]) {
    if (suites.length === 0) {
      continue;
    }

    const ended = run(
      [
        path.join(root, "node_modules", "vitest", "vitest.mjs"),
        "run",
        "--no-file-parallelism",
        ...suites,
      ],
      root,
    );

    if (ended !== 0) {
      status = 1;
    }
  }

  return status;
}

function main(argv) {
  if (argv.length !== 2 || argv[0] !== "--base" || !argv[1]) {
    throw new Error(
      "Usage: node scripts/verify/database-suites-for-change.mjs --base <ref>",
    );
  }

  if (!process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL) {
    throw new Error(
      "set TENANT_GUARD_IT_ADMIN_DATABASE_URL to a migrated and seeded database; without it every suite skips itself",
    );
  }

  const diff = spawnSync(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", `${argv[1]}...HEAD`, "--"],
    { encoding: "utf-8" },
  );

  if (diff.status !== 0) {
    throw new Error(
      `cannot compare HEAD with ${argv[1]}: ${diff.stderr.trim()}`,
    );
  }

  const plan = suitesForChange(diff.stdout.split("\0").filter(Boolean));

  console.log(
    `Database suites: ${plan.changed.length} that this change edits, then ${plan.schemaWide.length} that read the whole schema`,
  );

  if (plan.leftToQueue > 0) {
    console.log(
      `This change edits ${plan.leftToQueue} database suites, more than the ${MOST_CHANGED_SUITES} a short check takes. The merge queue runs them.`,
    );
  }

  return runSuites(plan, process.cwd());
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(
      `database-suites-for-change: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 2;
  }
}
