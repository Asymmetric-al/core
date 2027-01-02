/** Semantic checks for real-database proofs. Each proof belongs to one blocking
 * database job and runs the named Vitest files on its migrated database. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { expect } from "vitest";

import {
  discoverProgramSuites,
  parseShardSpec,
  selectShardFiles,
} from "../../../../scripts/github/run-realstack-shard.mjs";
import {
  MIGRATION_JOBS,
  REHEARSAL_ENDED,
  SEED_READY,
} from "../../helpers/migrate-jobs";
import {
  loadWorkflowDocument,
  workflowJobs,
} from "../../helpers/workflow-yaml";
import type { WorkflowJob, WorkflowStep } from "../../helpers/workflow-yaml";

export const CII = ".github/workflows/ci-integration.yml";

/** The command every real-stack step runs, word by word. */
export const VITEST_RUN = ["bun", "x", "vitest", "run"] as const;

export const SHARD_RUNNER = [
  "node",
  "scripts/github/run-realstack-shard.mjs",
] as const;

export const ONE_FILE_AT_A_TIME = "--no-file-parallelism";

const isShardRunnerWords = (words: readonly string[]): boolean =>
  words.slice(0, SHARD_RUNNER.length).join(" ") === SHARD_RUNNER.join(" ");

const parseShardRunner = (
  words: readonly string[],
): { shard: number; total: number } | undefined => {
  if (!isShardRunnerWords(words) || words.length !== SHARD_RUNNER.length + 1) {
    return undefined;
  }

  try {
    return parseShardSpec(words[SHARD_RUNNER.length]);
  } catch {
    return undefined;
  }
};

const runArguments = (words: readonly string[]): string[] => {
  const args = words.slice(VITEST_RUN.length);

  return args[0] === ONE_FILE_AT_A_TIME ? args.slice(1) : args;
};

/** A repository-relative test file path and nothing else. */
const TEST_PATH = /^[\w./-]+\.test\.tsx?$/;

/**
 * A path with Bash glob characters and nothing else: no quote, `$`, brace,
 * operator or space, so Bash does nothing to it but pathname expansion.
 */
const GLOB_PATH = /^(?=[^*?[]*[*?[])[\w./*?[\]!-]+$/;

/** One path segment of a glob as a RegExp, or undefined when malformed. */
function globSegment(segment: string): RegExp | undefined {
  let source = "";

  for (let i = 0; i < segment.length; i += 1) {
    const c = segment.charAt(i);

    if (c === "*") {
      source += "[^/]*";
    } else if (c === "?") {
      source += "[^/]";
    } else if (c === "[") {
      const close = segment.indexOf("]", i + 2);

      if (close === -1) {
        return undefined;
      }

      const body = segment.slice(i + 1, close);

      if (!/^!?[\w.-]+$/.test(body)) {
        return undefined;
      }

      source += `[${body.replace(/^!/, "^")}]`;
      i = close;
    } else if (c === "]" || c === "!") {
      return undefined;
    } else {
      source += c.replaceAll(/[.\\^$+(){}|]/g, "\\$&");
    }
  }

  // Bash's `*`, `?` and `[...]` do not match a leading dot.
  return new RegExp(`^${segment.startsWith(".") ? "" : "(?!\\.)"}${source}$`);
}

/**
 * The files a glob matches, relative to the repository root, as Bash expands
 * it there (no `globstar`, `dotglob` or `nullglob`); undefined when `word` is
 * not a glob this check models.
 */
export function expandGlob(word: string): string[] | undefined {
  if (!GLOB_PATH.test(word) || word.startsWith("/")) {
    return undefined;
  }

  let found = [""];

  for (const segment of word.split("/")) {
    if (!/[*?[]/.test(segment)) {
      found = found.map((dir) => (dir ? `${dir}/${segment}` : segment));
      continue;
    }

    const pattern = globSegment(segment);

    if (!pattern) {
      return undefined;
    }

    found = found.flatMap((dir) => {
      const at = dir || ".";

      if (!existsSync(at) || !statSync(at).isDirectory()) {
        return [];
      }

      return readdirSync(at)
        .filter((name) => pattern.test(name))
        .map((name) => (dir ? `${dir}/${name}` : name));
    });
  }

  return found.filter((f) => existsSync(f)).sort();
}

/**
 * The only keys a real-stack step may carry. Any other key (`shell`,
 * `working-directory`, `timeout-minutes`, ...) changes how the run line
 * executes without changing the line. `if` and `continue-on-error` are
 * reported on their own below.
 */
const STEP_KEYS = new Set(["name", "env", "run", "if", "continue-on-error"]);

export function migrationJobs(): WorkflowJob[] {
  const jobs = workflowJobs(loadWorkflowDocument(CII), CII);

  return MIGRATION_JOBS.map((id) => {
    const job = jobs[id];

    if (!job) {
      throw new Error(`Missing database job ${id}`);
    }

    return job;
  });
}

export function migrateSteps(): WorkflowStep[] {
  const first = migrationJobs()[0];

  if (first === undefined) {
    throw new TypeError("Missing first");
  }

  return first.steps ?? [];
}

/** Remove Bash backslash-newline continuations without inserting separators. */
function normalizeRunLine(
  run: WorkflowStep["run"] | boolean | number | null,
): string {
  return String(run ?? "")
    .replaceAll(/\\\r?\n/g, "")
    .trim();
}

/** The whitespace-separated words of a step's `run:` text. */
export function runWords(step: WorkflowStep): string[] {
  return normalizeRunLine(step.run).split(/\s+/);
}

/**
 * The test files a `bun x vitest run` step runs, with each glob replaced by
 * the files it matches; none for a step that runs anything else.
 */
export function stepTestPaths(step: WorkflowStep): string[] {
  const words = runWords(step);
  const shardRunner = parseShardRunner(words);

  if (shardRunner) {
    return selectShardFiles(
      discoverProgramSuites(),
      shardRunner.shard,
      shardRunner.total,
    );
  }

  if (words.slice(0, VITEST_RUN.length).join(" ") !== VITEST_RUN.join(" ")) {
    return [];
  }

  return runArguments(words).flatMap((word) =>
    TEST_PATH.test(word)
      ? [word]
      : (expandGlob(word) ?? []).filter((f) => TEST_PATH.test(f)),
  );
}

/**
 * Problems with the real-stack step `name` among `steps` (a `migrate` job's
 * steps). `env` entries must be present with these values. The job's
 * `DATABASE_URL` is the migrated database, so the step may set it only when
 * `env` expects it.
 */
function hasValidSeedIf(
  steps: readonly WorkflowStep[],
  seed: WorkflowStep,
  migrated: number,
): boolean {
  if (seed.if === undefined) {
    return true;
  }

  if (seed.if !== REHEARSAL_ENDED) {
    return false;
  }

  const bootstraps = steps.filter((s) => s.id === "bootstrap");
  const bootstrap = bootstraps[0];
  const seedIndex = steps.indexOf(seed);

  return (
    migrated >= 0 &&
    bootstraps.length === 1 &&
    bootstrap !== undefined &&
    steps.indexOf(bootstrap) === seedIndex - 1 &&
    steps.indexOf(bootstrap) > migrated &&
    bootstrap.name ===
      "Rehearse a seed-free production bootstrap and roll it back" &&
    bootstrap.if === undefined &&
    bootstrap["continue-on-error"] === undefined &&
    normalizeRunLine(bootstrap.run) ===
      "node scripts/verify/production-bootstrap.mjs"
  );
}

export function realstackStepProblems(
  steps: readonly WorkflowStep[],
  name: string,
  files: readonly string[],
  env?: Record<string, string>,
  { oneFileAtATime = false }: { oneFileAtATime?: boolean } = {},
): string[] {
  const namedSteps = steps.filter((s) => s.name === name);

  if (namedSteps.length !== 1) {
    return [
      `expected exactly one '${name}' step in migrate, found ${namedSteps.length}`,
    ];
  }

  const step = namedSteps[0];

  if (step === undefined) {
    throw new TypeError("Missing step");
  }

  const problems: string[] = [];

  for (const key of Object.keys(step)) {
    if (!STEP_KEYS.has(key)) {
      problems.push(
        `${name}: sets '${key}', which can change how run executes`,
      );
    }
  }

  if (step["continue-on-error"] !== undefined) {
    problems.push(`${name}: sets continue-on-error, so it is not blocking`);
  }

  if (step.if === SEED_READY) {
    const seeds = steps.filter((s) => s.id === "seed");
    const seed = seeds[0];
    const migratedIndex = steps.findIndex((s) => s.name === "Apply migrations");

    if (
      seeds.length !== 1 ||
      seed === undefined ||
      seed.name !== "Apply demo seed" ||
      !hasValidSeedIf(steps, seed, migratedIndex) ||
      seed["continue-on-error"] !== undefined ||
      normalizeRunLine(seed.run) !==
        'psql "$DATABASE_URL" -f supabase/seed.sql -v ON_ERROR_STOP=1' ||
      steps.indexOf(seed) <= migratedIndex ||
      steps.indexOf(seed) >= steps.indexOf(step)
    ) {
      problems.push(
        `${name}: needs the blocking demo seed after migrations and before verification`,
      );
    }
  } else if (step.if !== undefined) {
    problems.push(`${name}: has an if, so it can be skipped`);
  }

  const migrated = steps.findIndex((s) => s.name === "Apply migrations");

  if (migrated === -1) {
    problems.push("migrate has no 'Apply migrations' step");
  } else {
    const migrateStep = steps[migrated];

    if (migrateStep === undefined) {
      throw new TypeError("Missing migrateStep");
    }

    if (migrateStep["continue-on-error"] !== undefined) {
      problems.push(
        "Apply migrations: sets continue-on-error, so it is not blocking",
      );
    }

    if (migrateStep.if !== undefined) {
      problems.push("Apply migrations: has an if, so it can be skipped");
    }

    if (
      normalizeRunLine(migrateStep.run) !==
      "node scripts/verify/supabase-migrations.mjs"
    ) {
      problems.push(
        "Apply migrations: does not run 'node scripts/verify/supabase-migrations.mjs'",
      );
    }

    if (steps.indexOf(step) < migrated) {
      problems.push(`${name}: runs before Apply migrations`);
    }
  }

  // Bash runs each unescaped newline as its own command, so a path on a later
  // line without a backslash continuation is not a vitest argument.
  if (normalizeRunLine(step.run).includes("\n")) {
    problems.push(
      `${name}: run spans several lines, so Bash runs more than one command`,
    );
  }

  const words = runWords(step);
  const paths: string[] = [];

  if (isShardRunnerWords(words)) {
    const shardRunner = parseShardRunner(words);

    if (shardRunner) {
      if (oneFileAtATime) {
        if (
          !readFileSync(path.resolve(SHARD_RUNNER[1]), "utf-8").includes(
            ONE_FILE_AT_A_TIME,
          )
        ) {
          problems.push(
            `${name}: ${SHARD_RUNNER[1]} does not pass ${ONE_FILE_AT_A_TIME}`,
          );
        }

        if (step.env && "VITEST_MAX_WORKERS" in step.env) {
          problems.push(
            `${name}: sets VITEST_MAX_WORKERS, which overrides ${ONE_FILE_AT_A_TIME}`,
          );
        }
      }

      const selected = selectShardFiles(
        discoverProgramSuites(),
        shardRunner.shard,
        shardRunner.total,
      );

      if (selected.length === 0) {
        problems.push(
          `${name}: shard ${words[SHARD_RUNNER.length]} matches no file`,
        );
      }

      paths.push(...selected);
    } else {
      problems.push(
        `${name}: run must be '${SHARD_RUNNER.join(" ")} <shard>/<total>' with no extra arguments`,
      );
    }
  } else {
    if (words.slice(0, VITEST_RUN.length).join(" ") !== VITEST_RUN.join(" ")) {
      problems.push(
        `${name}: run does not start with '${VITEST_RUN.join(" ")}'`,
      );
    }

    // Everything after the command must be a plain test path or a glob of them.
    // That rejects any shell operator, comment, quote, variable, redirect or
    // other flag, so the step's exit status is vitest's own: nothing can
    // swallow a failure.
    if (oneFileAtATime) {
      if (words[VITEST_RUN.length] !== ONE_FILE_AT_A_TIME) {
        problems.push(
          `${name}: run does not start with '${[...VITEST_RUN, ONE_FILE_AT_A_TIME].join(" ")}', so its files run in parallel`,
        );
      }

      if (step.env && "VITEST_MAX_WORKERS" in step.env) {
        problems.push(
          `${name}: sets VITEST_MAX_WORKERS, which overrides ${ONE_FILE_AT_A_TIME}`,
        );
      }
    }

    const args = runArguments(words);

    if (args.length === 0) {
      problems.push(`${name}: names no test file`);
    }

    for (const word of args) {
      if (TEST_PATH.test(word)) {
        // vitest treats each path as a filter, so a missing one is skipped silently.
        if (!existsSync(path.resolve(word))) {
          problems.push(`${name}: runs ${word}, which does not exist`);
        }

        paths.push(word);
        continue;
      }

      const matches = expandGlob(word);

      if (matches === undefined) {
        problems.push(`${name}: run carries '${word}', not a plain test path`);
      } else if (matches.length === 0) {
        // Bash then passes the pattern to vitest as text, a filter.
        problems.push(`${name}: run carries '${word}', which matches no file`);
      }

      for (const match of matches ?? []) {
        if (TEST_PATH.test(match)) {
          paths.push(match);
        } else {
          problems.push(`${name}: '${word}' matches ${match}, not a test path`);
        }
      }
    }
  }

  for (const file of files) {
    if (!paths.includes(file)) {
      problems.push(`${name}: does not run ${file}`);
    }
  }

  for (const [key, value] of Object.entries(env ?? {})) {
    if (step.env?.[key] !== value) {
      problems.push(
        `${name}: env ${key} is ${JSON.stringify(step.env?.[key])}, expected ${JSON.stringify(value)}`,
      );
    }
  }

  if (
    step.env &&
    "DATABASE_URL" in step.env &&
    !(env && "DATABASE_URL" in env)
  ) {
    problems.push(
      `${name}: sets DATABASE_URL, which redirects tests that read the job's migrated database`,
    );
  }

  return problems;
}

export function expectProgramSuites(files: readonly string[]): void {
  expect(discoverProgramSuites()).toEqual(expect.arrayContaining([...files]));
}

/** Asserts the step in its owning database job and returns it. */
export function expectRealstackStep(
  name: string,
  files: readonly string[],
  env?: Record<string, string>,
  options?: { oneFileAtATime?: boolean },
): WorkflowStep {
  const owners = migrationJobs().filter((job) =>
    job.steps?.some((s) => s.name === name),
  );

  expect(owners, `jobs containing '${name}'`).toHaveLength(1);
  const steps = owners[0]?.steps;

  if (steps === undefined) {
    throw new TypeError("Missing steps");
  }

  expect(realstackStepProblems(steps, name, files, env, options)).toEqual([]);

  const step = steps.find((s) => s.name === name);

  if (step === undefined) {
    throw new TypeError("Missing step");
  }

  return step;
}
