#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { needsCmsBrowserCheck } from "./cms-browser-scope.mjs";
import { needsDatabaseCheck } from "./database-suites-for-change.mjs";

export const BUILD_APPS = Object.freeze(["admin", "donor", "missionary"]);

const BUILD_CONFIG =
  /(?:^|\/)(?:package\.json|vercel\.json|tsconfig(?:\.[^/]+)?\.json|(?:next|postcss|tailwind|vite)\.config\.[cm]?[jt]s)$/;

const SHARED_INPUTS = new Set([
  "bun.lock",
  "bun.lockb",
  "package.json",
  "turbo.json",
  "bunfig.toml",
  ".bun-version",
  ".node-version",
  ".nvmrc",
  ".npmrc",
  ".vercelignore",
  "scripts/load-workspace-env.mjs",
]);

export function resolveCompilation({
  event,
  branch,
  baseBranch,
  changedFiles,
  full = false,
}) {
  if (
    full ||
    branch === "production" ||
    baseBranch === "production" ||
    event === "workflow_dispatch"
  ) {
    return [...BUILD_APPS];
  }

  if (event === "push" && branch === "develop") {
    return [];
  }

  if (
    event !== "pull_request" ||
    baseBranch !== "develop" ||
    !Array.isArray(changedFiles)
  ) {
    return [...BUILD_APPS];
  }

  const apps = new Set();

  for (const file of changedFiles) {
    const app = /^apps\/(admin|donor|missionary)\//.exec(file)?.[1];

    const shared =
      SHARED_INPUTS.has(file) ||
      file.startsWith("vendor/react-pdf-packages/") ||
      /^tooling\/typescript-config\/.*\.jsonc?$/.test(file) ||
      (!app && BUILD_CONFIG.test(file)) ||
      /^scripts\/(?:vercel\/|verify\/ci-build|repair-workspace-links\.mjs|resolve-monorepo-root\.mjs)/.test(
        file,
      ) ||
      /^\.github\/workflows\/(?:ci|ci-integration|qa-smoke-preview-deploy)\.yml$/.test(
        file,
      );

    if (shared) {
      return [...BUILD_APPS];
    }

    if (app && BUILD_CONFIG.test(file)) {
      apps.add(app);
    }
  }

  return BUILD_APPS.filter((app) => apps.has(app));
}

export function readCompilationChanges({
  base = "origin/develop",
  head = "HEAD",
  includeWorkingTree = false,
  cwd,
} = {}) {
  try {
    // -z keeps each path as named; plain output quotes paths with
    // non-ASCII bytes, quotes, backslashes or tabs.
    const git = (args) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe"],
      }).split("\0");

    const diff = (...revisions) => [
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
      ...revisions,
      "--",
    ];

    const changes = [git(diff(`${base}...${head}`))];

    if (includeWorkingTree) {
      changes.push(
        git(diff("--cached", "HEAD")),
        git(diff("HEAD")),
        git(["ls-files", "-z", "--others", "--exclude-standard"]),
      );
    }

    return [...new Set(changes.flat().filter(Boolean))];
  } catch {
    return null;
  }
}

export function resolveAffectedBase({
  base = "origin/develop",
  head = "HEAD",
  cwd = process.cwd(),
} = {}) {
  try {
    return (
      execFileSync("git", ["merge-base", base, head], {
        cwd,
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() || base
    );
  } catch {
    return base;
  }
}

export function deferTestsToQueue({
  event,
  baseBranch,
  headRepository,
  repository,
}) {
  return (
    event === "pull_request" &&
    Boolean(baseBranch) &&
    baseBranch !== "production" &&
    Boolean(repository) &&
    headRepository === repository
  );
}

export function validateCiGate({
  results,
  buildRequested,
  testsDeferred = false,
  databaseRequested = true,
  cmsRequested = true,
}) {
  if (typeof buildRequested !== "boolean") {
    return false;
  }

  if (
    !["plan", "format", "integrity", "lint", "typecheck"].every(
      (key) => results[key] === "success",
    )
  ) {
    return false;
  }

  const affectedPassed = testsDeferred
    ? results.affected === "success"
    : results.affected === "skipped" || results.affected === "success";

  const databasePassed =
    results.database === "success" ||
    (databaseRequested === false && results.database === "skipped");

  const cmsPassed =
    results.cms === "success" ||
    (cmsRequested === false && results.cms === "skipped");

  if (!affectedPassed || !databasePassed || !cmsPassed) {
    return false;
  }

  const tests = [results.unit, results.acceptance];

  if (
    !tests.every((result) => result === "success") &&
    !(testsDeferred === true && tests.every((result) => result === "skipped"))
  ) {
    return false;
  }

  return (
    results.build === "success" ||
    (buildRequested === false && results.build === "skipped")
  );
}

export function parseBuildSelection(text = "[]") {
  let apps;

  try {
    apps = JSON.parse(text);
  } catch {
    apps = null;
  }

  if (
    !Array.isArray(apps) ||
    apps.length === 0 ||
    apps.some((app) => !BUILD_APPS.includes(app))
  ) {
    throw new Error("Invalid compilation app selection");
  }

  return apps;
}

function requestedFlag(requested) {
  if (requested === "true") {
    return true;
  }

  return requested === "false" ? false : undefined;
}

function main() {
  if (process.argv.includes("--build")) {
    const apps = parseBuildSelection(process.env.CI_BUILD_APPS ?? "[]");

    const env =
      process.env.SENTRY_AUTH_TOKEN || process.env.SENTRY_RELEASE
        ? process.env
        : {
            ...process.env,
            GITHUB_SHA: undefined,
            SENTRY_RELEASE: "ci-compile",
          };

    for (const app of apps) {
      const result = spawnSync("bun", ["run", `build:${app}`], {
        env,
        stdio: "inherit",
        shell: false,
      });

      if (result.error || result.status !== 0) {
        return result.status ?? 1;
      }
    }

    return 0;
  }

  if (process.argv.includes("--gate")) {
    const results = JSON.parse(process.env.CI_RESULTS ?? "{}");
    const requested = process.env.CI_BUILD_REQUESTED;

    const buildRequested = requestedFlag(requested);
    const testsDeferred = process.env.CI_TESTS_DEFERRED === "true";
    const databaseRequested = requestedFlag(process.env.CI_DATABASE_REQUESTED);
    const cmsRequested = requestedFlag(process.env.CI_CMS_REQUESTED);

    console.log(
      `CI results: ${JSON.stringify(results)}; compilation requested: ${buildRequested}; tests left to the merge queue: ${testsDeferred}; early database check requested: ${databaseRequested}; early Web Studio check requested: ${cmsRequested}`,
    );

    return validateCiGate({
      results,
      buildRequested,
      testsDeferred,
      databaseRequested,
      cmsRequested,
    })
      ? 0
      : 1;
  }

  const event = process.env.GITHUB_EVENT_NAME;
  const base = process.env.CI_BASE_SHA;
  const head = process.env.CI_HEAD_SHA;

  const validDiff =
    /^[0-9a-f]{40}$/.test(base ?? "") && /^[0-9a-f]{40}$/.test(head ?? "");

  const changedFiles = validDiff
    ? readCompilationChanges({ base, head })
    : null;

  const apps = resolveCompilation({
    event,
    branch: process.env.GITHUB_REF_NAME,
    baseBranch: process.env.GITHUB_BASE_REF,
    changedFiles,
  });

  const testsDeferred = deferTestsToQueue({
    event,
    baseBranch: process.env.GITHUB_BASE_REF,
    headRepository: process.env.CI_HEAD_REPOSITORY,
    repository: process.env.GITHUB_REPOSITORY,
  });

  const database = testsDeferred && needsDatabaseCheck(changedFiles);
  const cms = testsDeferred && needsCmsBrowserCheck(changedFiles);

  const output = `requested=${apps.length > 0}\napps=${JSON.stringify(apps)}\ntests-deferred=${testsDeferred}\ndatabase=${database}\ncms=${cms}\n`;

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, output);
  }

  console.log(
    `Compilation plan: ${apps.join(", ") || "none (development feedback checks only)"}; early database check: ${database}; early Web Studio check: ${cms}`,
  );

  return 0;
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = main();
}
