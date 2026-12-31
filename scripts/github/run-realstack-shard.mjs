import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import SUITE_SECONDS from "./realstack-suite-seconds.json" with { type: "json" };

export const REAL_DATABASE_TEST =
  /^tests\/unit\/.*\.(?:realstack(?:\.acceptance)?|integration\.acceptance)\.test\.tsx?$/;

export const WORKFLOW_PATH = ".github/workflows/ci-integration.yml";

export const EXPLICIT_DATABASE_JOBS = Object.freeze([
  "migrate",
  "migrate-release",
]);

export const OTHER_SUITE_SECONDS = 6;

const MEASURED_SECONDS = new Map(Object.entries(SUITE_SECONDS));

const START_OF_A_JOB = /^(?= {2}[\w-]+:)/m;
const RUN_STEP = /^( *)(?:- )?run: *(?:[|>][-+]?\n((?:\1 .*\n| *\n)+)|(.+))/gm;
const COMMENT_LINE = /^\s*#.*$/gm;

const REAL_DATABASE_PATH =
  /tests\/unit\/[\w./-]+\.(?:realstack(?:\.acceptance)?|integration\.acceptance)\.test\.tsx?\b/g;

const SHARD_SPEC = /^([1-9]\d*)\/([1-9]\d*)$/;

/**
 * @param {string | undefined} spec - Shard specification formatted as `<shard>/<total>`.
 * @returns {{ shard: number, total: number }} Parsed shard and total counts.
 */
export function parseShardSpec(spec) {
  const match = SHARD_SPEC.exec(String(spec ?? "").trim());

  if (!match) {
    throw new Error(
      `Invalid shard specification ${JSON.stringify(spec)}; expected <shard>/<total> such as 1/6`,
    );
  }

  const shard = Number.parseInt(match[1], 10);
  const total = Number.parseInt(match[2], 10);

  if (shard > total) {
    throw new Error(`Shard ${shard} exceeds total shards ${total}`);
  }

  return { shard, total };
}

/**
 * @param {string} workflowText - Contents of ci-integration.yml.
 * @returns {Set<string>} Explicit real-database suite paths in migrate and migrate-release.
 */
export function discoverExplicitDatabaseSuites(workflowText) {
  const blocks = workflowText.split(START_OF_A_JOB);
  /** @type {Set<string>} */
  const explicit = new Set();

  for (const jobName of EXPLICIT_DATABASE_JOBS) {
    const header = new RegExp(`^ {2}${jobName}:\\s*$`, "m");
    const block = blocks.find((candidate) => header.test(candidate));

    if (!block) {
      throw new Error(`Missing database job '${jobName}' in ${WORKFLOW_PATH}`);
    }

    let foundInJob = 0;

    for (const match of block.matchAll(RUN_STEP)) {
      const command = (match[2] ?? match[3] ?? "")
        .replaceAll(/\\\r?\n/g, "")
        .replaceAll(COMMENT_LINE, "");

      for (const pathMatch of command.matchAll(REAL_DATABASE_PATH)) {
        explicit.add(pathMatch[0]);
        foundInJob += 1;
      }
    }

    if (foundInJob === 0) {
      throw new Error(
        `No explicit real-database suites found in job '${jobName}' of ${WORKFLOW_PATH}`,
      );
    }
  }

  return explicit;
}

/**
 * @param {Iterable<string>} files - Repository-relative file paths.
 * @param {(file: string) => string} readFile - Reader for repository-relative paths.
 * @param {string} [workflowPath] - Workflow file path.
 * @returns {string[]} Sorted program real-database suites.
 */
export function discoverProgramSuitesFromTree(
  files,
  readFile,
  workflowPath = WORKFLOW_PATH,
) {
  const explicit = discoverExplicitDatabaseSuites(readFile(workflowPath));

  return [...files]
    .filter((file) => REAL_DATABASE_TEST.test(file) && !explicit.has(file))
    .sort();
}

/**
 * @param {string} [root] - Repository root directory.
 * @param {string} [workflowPath] - Workflow file path.
 * @returns {string[]} Sorted program real-database suites on disk.
 */
export function discoverProgramSuites(
  root = process.cwd(),
  workflowPath = WORKFLOW_PATH,
) {
  const unitRoot = path.join(root, "tests/unit");

  const files = readdirSync(unitRoot, { recursive: true, encoding: "utf-8" })
    .map((entry) => `tests/unit/${entry.split(path.sep).join("/")}`)
    .filter((file) => REAL_DATABASE_TEST.test(file));

  return discoverProgramSuitesFromTree(
    files,
    (relativePath) => readFileSync(path.join(root, relativePath), "utf-8"),
    workflowPath,
  );
}

/**
 * @param {readonly string[]} files - Candidate test paths.
 * @param {number} shard - 1-based shard index.
 * @param {number} total - Total shard count.
 * @param {ReadonlyMap<string, number>} [seconds] - Measured seconds of the slow suites.
 * @returns {string[]} Deterministic slice for the requested shard.
 */
export function selectShardFiles(
  files,
  shard,
  total,
  seconds = MEASURED_SECONDS,
) {
  if (
    !Number.isInteger(shard) ||
    !Number.isInteger(total) ||
    shard < 1 ||
    total < 1 ||
    shard > total
  ) {
    throw new Error(`Invalid shard ${shard}/${total}`);
  }

  const slowestFirst = [...files]
    .sort()
    .map((file) => ({ file, work: seconds.get(file) ?? OTHER_SUITE_SECONDS }))
    .sort((left, right) => right.work - left.work);

  const shards = Array.from({ length: total }, () => ({
    work: 0,
    /** @type {string[]} */
    files: [],
  }));

  for (const { file, work } of slowestFirst) {
    let [least] = shards;

    for (const each of shards) {
      if (each.work < least.work) {
        least = each;
      }
    }

    least.work += work;
    least.files.push(file);
  }

  return shards[shard - 1].files.sort();
}

/**
 * @param {{ spec: string | undefined, root?: string, workflowPath?: string, run?: (command: string, args: string[], options: { cwd: string, env: NodeJS.ProcessEnv, stdio: "inherit", shell: false }) => { status: number | null, error?: Error }, env?: NodeJS.ProcessEnv }} options - Shard execution options.
 * @returns {number} Exit status of the Vitest run.
 */
export function runShard({
  spec,
  root = process.cwd(),
  workflowPath = WORKFLOW_PATH,
  run = spawnSync,
  env = process.env,
}) {
  const { shard, total } = parseShardSpec(spec);
  const allSuites = discoverProgramSuites(root, workflowPath);
  const selected = selectShardFiles(allSuites, shard, total);

  if (selected.length === 0) {
    throw new Error(`Shard ${shard}/${total} matched no test files`);
  }

  const cleanEnv = { ...env };
  delete cleanEnv.VITEST_MAX_WORKERS;

  const result = run(
    process.execPath,
    [
      path.join(root, "node_modules", "vitest", "vitest.mjs"),
      "run",
      "--no-file-parallelism",
      ...selected,
    ],
    {
      cwd: root,
      env: cleanEnv,
      stdio: "inherit",
      shell: false,
    },
  );

  if (result.error) {
    throw result.error;
  }

  return result.status ?? 1;
}

if (invokedDirectly(import.meta.url)) {
  try {
    const args = process.argv.slice(2);

    if (args.length === 1) {
      process.exitCode = runShard({ spec: args[0] });
    } else {
      console.error(
        "Usage: node scripts/github/run-realstack-shard.mjs <shard>/<total>",
      );
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(
      `run-realstack-shard: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
