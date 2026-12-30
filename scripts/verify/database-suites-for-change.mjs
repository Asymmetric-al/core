#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { requireDisposableDatabase } from "../lib/environment-marker.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

export const SCHEMA_WIDE_SUITES = Object.freeze([
  "tests/unit/acceptance/database-guards/tenant-table-sweep.realstack.acceptance.test.ts",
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
  "tests/unit/acceptance/issue-2678/wp5-expand-drop-readiness.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2681/eve-human-commands-a.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2681/wp8a-part1.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2681/wp8a-rest2a-tenant-gate.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2681/wp8c2-foreign-key-orphans.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2681/wp8d-1-allocation-writers.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-2685/al695-signup-terms.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-3702/missionary-gifts-digests.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-669/agent-entries.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-669/agent-queue-order.realstack.acceptance.test.ts",
  "tests/unit/acceptance/issue-694/do-not-publish-targets.realstack.acceptance.test.ts",
  "tests/unit/cms/cms-database-roles.realstack.test.ts",
]);

export const SLOW_SUITES = Object.freeze([
  "tests/unit/scripts/release/schema-fingerprint.realstack.test.ts",
]);

export const MOST_CHANGED_SUITES = 40;

const DATABASE_SUITE =
  /^tests\/unit\/.+\.realstack(?:\.acceptance)?\.test\.ts$/;

const DATABASE_ADDRESSES = [
  "DATABASE_URL",
  "RELEASE_IT_ADMIN_DATABASE_URL",
  "TENANT_GUARD_IT_ADMIN_DATABASE_URL",
];

const DATABASE_SOURCES = [
  "supabase/migrations/",
  "supabase/seed.sql",
  "apps/admin/src/migrations/",
];

export function needsDatabaseCheck(changedFiles) {
  return (
    !Array.isArray(changedFiles) ||
    changedFiles.some(
      (file) =>
        DATABASE_SOURCES.some((source) => file.startsWith(source)) ||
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

  const short = edited.filter((file) => !SLOW_SUITES.includes(file));
  const changed = short.length > MOST_CHANGED_SUITES ? [] : short;

  return {
    changed,
    schemaWide: SCHEMA_WIDE_SUITES,
    leftToQueue: edited.length - changed.length,
  };
}

export function readChange(base, head, cwd) {
  const diff = spawnSync(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", `${base}...${head}`, "--"],
    { cwd, encoding: "utf-8" },
  );

  return diff.status === 0 ? diff.stdout.split("\0").filter(Boolean) : null;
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

function main(args) {
  const { base, head } = parseArgs({
    args,
    options: {
      base: { type: "string" },
      head: { type: "string", default: "HEAD" },
    },
  }).values;

  if (!base) {
    throw new Error(
      "Usage: node scripts/verify/database-suites-for-change.mjs --base <ref> [--head <ref>]",
    );
  }

  const missing = DATABASE_ADDRESSES.filter((name) => !process.env[name]);

  if (missing.length > 0) {
    throw new Error(
      `set ${missing.join(", ")} to a migrated and seeded database; a suite without its address skips itself and passes`,
    );
  }

  const targets = new Set(DATABASE_ADDRESSES.map((name) => process.env[name]));

  for (const databaseUrl of targets) {
    requireDisposableDatabase({
      databaseUrl,
      action: "run database suites on",
    });
  }

  const change = readChange(base, head, process.cwd());

  if (change === null) {
    console.log(
      `Cannot compare ${head} with ${base}. The merge queue runs any suite this change edits.`,
    );
  }

  const plan = suitesForChange(change);

  console.log(
    `Database suites: ${plan.changed.length} that this change edits, then ${plan.schemaWide.length} that read the whole schema`,
  );

  if (plan.leftToQueue > 0) {
    console.log(
      `Left to the merge queue: ${plan.leftToQueue} edited database suites. A short check takes at most ${MOST_CHANGED_SUITES}, and none of these: ${SLOW_SUITES.join(", ")}`,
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
