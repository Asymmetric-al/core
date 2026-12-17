#!/usr/bin/env node
// Decides, for the instant-nav job, whether the donor build and instant()
// guards (run=) and the staff idle limit spec (idle=) can each be skipped on a
// same-repository pull request into develop, and fails safe: anything it
// cannot be sure about runs them. Production pull requests, pushes and manual
// runs always run both. See openspec/changes/rebalance-ci-test-scope/design.md.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SHA = /^[0-9a-f]{40}$/;

// Everything that can change a donor production build, the instant()
// guards or how the instant-nav job runs them. Generous on purpose: a miss
// would surface only at the next production release.
export const INSTANT_NAVIGATION_INPUTS = Object.freeze([
  "apps/donor/**",
  "packages/**",
  "tooling/**",
  "vendor/**",
  "scripts/**",
  "tests/e2e/**",
  "playwright*.config.ts",
  "package.json",
  "bun.lock",
  "bun.lockb",
  "bunfig.toml",
  "turbo.json",
  "tsconfig*.json",
  ".bun-version",
  ".node-version",
  ".nvmrc",
  ".npmrc",
  ".github/workflows/ci-integration.yml",
]);

export const STAFF_IDLE_LIMIT_INPUTS = Object.freeze([
  "apps/admin/**",
  "apps/*/proxy.ts",
  "apps/*/lib/proxy-pipeline.ts",
  ...INSTANT_NAVIGATION_INPUTS.filter(
    (pattern) => !pattern.startsWith("apps/"),
  ),
]);

function globToRegExp(pattern) {
  let source = "";

  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];

    if (character === "*" && pattern[index + 1] === "*") {
      // [\s\S], not ".": a name may hold a newline, which "." never matches.
      source += "[\\s\\S]*";
      index += 1;
    } else if (character === "*") {
      source += "[^/]*";
    } else {
      source += character.replaceAll(/[.+?^${}()|[\]\\]/g, "\\$&");
    }
  }

  return new RegExp(`^${source}$`);
}

/** Repository-relative glob match: `**` spans directories, `*` does not. */
export function matchesGlob(file, pattern) {
  return globToRegExp(pattern).test(String(file).replaceAll("\\", "/"));
}

const matchesAny = (file, patterns) =>
  patterns.some((pattern) => matchesGlob(file, pattern));

function selectFrom(inputs, words, { event, baseRef, changedFiles }) {
  if (event !== "pull_request" || baseRef !== "develop") {
    return {
      run: true,
      reason: `${event || "unknown event"}${baseRef ? ` into ${baseRef}` : ""}: ${words.always}`,
    };
  }

  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return {
      run: true,
      reason: `the pull request's changed files could not be computed: ${words.runs}`,
    };
  }

  const hit = changedFiles.find((file) => matchesAny(file, inputs));

  return hit
    ? { run: true, reason: `${hit} changed: ${words.runs}` }
    : { run: false, reason: words.skipped };
}

/** Pure selection for the instant-nav job: should it build and run? */
export function selectInstantNavigation(context) {
  return selectFrom(
    INSTANT_NAVIGATION_INPUTS,
    {
      always: "the guards always run",
      runs: "the guards run",
      skipped:
        "no changed file can affect the donor build or the instant() guards: skipped",
    },
    context,
  );
}

export function selectStaffIdleLimit(context) {
  return selectFrom(
    STAFF_IDLE_LIMIT_INPUTS,
    {
      always: "the staff idle limit spec always runs",
      runs: "the staff idle limit spec runs",
      skipped:
        "no changed file can affect Mission Control, an app's proxy or the session code the staff idle limit spec guards: skipped",
    },
    context,
  );
}

function runGit(args) {
  return execFileSync("git", args, {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * The pull request's changed files (both sides of a rename), or null when
 * they cannot be known: a missing or malformed SHA, a shallow checkout, or a
 * failed diff.
 */
export function readChangedFiles({ base, head, git = runGit } = {}) {
  if (!SHA.test(base ?? "") || !SHA.test(head ?? "")) {
    return null;
  }

  try {
    if (git(["rev-parse", "--is-shallow-repository"]).trim() !== "false") {
      return null;
    }

    // -z: NUL-separated names exactly as stored. Without it git quotes and
    // escapes unusual names ("caf\303\251"), which then match no pattern.
    return [
      ...new Set(
        git([
          "diff",
          "--no-renames",
          "--name-only",
          "-z",
          `${base}...${head}`,
          "--",
        ])
          .split("\0")
          .filter(Boolean),
      ),
    ];
  } catch {
    return null;
  }
}

function changeContext(env, readChanges) {
  const event = env.GITHUB_EVENT_NAME;
  const baseRef = env.GITHUB_BASE_REF;

  const changedFiles =
    event === "pull_request" && baseRef === "develop"
      ? readChanges({ base: env.CI_BASE_SHA, head: env.CI_HEAD_SHA })
      : null;

  return { event, baseRef, changedFiles };
}

function decide(select, runs) {
  try {
    return select(changeContext(process.env, readChangedFiles));
  } catch (error) {
    return {
      run: true,
      reason: `selection failed (${error instanceof Error ? error.message : error}): ${runs}`,
    };
  }
}

function main() {
  const guards = decide(selectInstantNavigation, "the guards run");
  const idle = decide(selectStaffIdleLimit, "the staff idle limit spec runs");
  console.log(`instant-nav scope: ${guards.reason}`);
  console.log(`staff idle limit scope: ${idle.reason}`);

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `run=${guards.run}\nidle=${idle.run}\n`,
    );
  }

  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main();
}
