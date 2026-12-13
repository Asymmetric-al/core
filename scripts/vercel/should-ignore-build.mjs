#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const APPS = Object.freeze({
  admin: {
    root: "apps/admin",
  },
  donor: {
    root: "apps/donor",
  },
  missionary: {
    root: "apps/missionary",
  },
});

const SHARED_RUNTIME_PREFIXES = Object.freeze([
  "packages/",
  "tooling/",
  "scripts/vercel/",
]);

const SHARED_RUNTIME_FILES = Object.freeze([
  ".bun-version",
  ".node-version",
  ".npmrc",
  ".nvmrc",
  ".vercelignore",
  "bun.lock",
  "bun.lockb",
  "bunfig.toml",
  "eslint.config.mjs",
  "next-env.d.ts",
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "scripts/resolve-monorepo-root.mjs",
  "turbo.json",
  "yarn.lock",
]);

const ROOT_BUILD_CONFIG_PATTERNS = Object.freeze([
  /^next\.config\.[cm]?[jt]s$/,
  /^postcss\.config\.[cm]?[jt]s$/,
  /^tailwind\.config\.[cm]?[jt]s$/,
  /^tsconfig(?:\..+)?\.json$/,
  /^vite\.config\.[cm]?[jt]s$/,
]);

function normalizeChangedFile(file) {
  return file.replaceAll("\\", "/").replace(/^\.\//, "");
}

function hasPathPrefix(file, prefix) {
  return file === prefix.slice(0, -1) || file.startsWith(prefix);
}

export function isSharedRuntimeInput(file) {
  const normalizedFile = normalizeChangedFile(file);

  if (SHARED_RUNTIME_FILES.includes(normalizedFile)) {
    return true;
  }

  if (
    SHARED_RUNTIME_PREFIXES.some((prefix) =>
      hasPathPrefix(normalizedFile, prefix),
    )
  ) {
    return true;
  }

  const isRootFile = !normalizedFile.includes("/");

  return (
    isRootFile &&
    ROOT_BUILD_CONFIG_PATTERNS.some((pattern) => pattern.test(normalizedFile))
  );
}

export function resolveBuildDecision({ app, changedFiles }) {
  const appConfig = APPS[app];

  if (!appConfig) {
    return {
      app,
      build: true,
      matchedFile: null,
      reason: `unknown app: ${app ?? "<missing>"}`,
    };
  }

  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return {
      app,
      build: true,
      matchedFile: null,
      reason: "missing diff context",
    };
  }

  const normalizedFiles = changedFiles
    .map((file) => normalizeChangedFile(file.trim()))
    .filter(Boolean);

  if (normalizedFiles.length === 0) {
    return {
      app,
      build: true,
      matchedFile: null,
      reason: "empty diff context",
    };
  }

  for (const file of normalizedFiles) {
    if (hasPathPrefix(file, `${appConfig.root}/`)) {
      return {
        app,
        build: true,
        matchedFile: file,
        reason: `changed app file: ${file}`,
      };
    }

    if (isSharedRuntimeInput(file)) {
      return {
        app,
        build: true,
        matchedFile: file,
        reason: `changed shared runtime input: ${file}`,
      };
    }
  }

  return {
    app,
    build: false,
    matchedFile: null,
    reason: "changed files do not affect this Vercel app",
  };
}

function listChangedFiles() {
  const previous = process.env.VERCEL_GIT_PREVIOUS_SHA;

  if (!/^[a-f0-9]{40}$/.test(previous ?? "")) {
    return [];
  }

  const repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

  execFileSync(
    "git",
    ["-C", repoRoot, "merge-base", "--is-ancestor", previous, "HEAD"],
    {
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  const diffOutput = execFileSync(
    "git",
    ["-C", repoRoot, "diff", "--name-only", "-z", previous, "HEAD", "--"],
    {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  return diffOutput.split("\0").filter(Boolean);
}

function isRequestedQaPreviewBuild(app) {
  const marker = process.env.CORE_QA_FORCE_BUILD_SHA;

  if (marker === undefined) {
    return false;
  }

  let matched = false;

  if (
    Object.hasOwn(APPS, app) &&
    process.env.VERCEL_ENV === "preview" &&
    /^[a-f0-9]{40}$/.test(marker) &&
    marker === process.env.VERCEL_GIT_COMMIT_SHA
  ) {
    try {
      const head = execFileSync("git", ["rev-parse", "HEAD"], {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();

      matched = marker === head;
    } catch {
      // Missing Git context retains the ordinary ignored-build decision.
    }
  }

  console.log(
    matched
      ? "[vercel-ignore] QA Preview marker matched"
      : "[vercel-ignore] QA Preview marker not matched",
  );

  return matched;
}

function headMatches(marker) {
  try {
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();

    return marker === head;
  } catch {
    // Missing Git context retains the ordinary ignored-build decision.
    return false;
  }
}

/**
 * The release job (scripts/release/vercel-release.mjs) decides which apps a
 * release builds and passes the exact SHA as a build variable. Honoured only
 * for a production-target build of that SHA, so it cannot force anything else.
 */
function isRequestedReleaseBuild(app) {
  const marker = process.env.CORE_RELEASE_FORCE_BUILD_SHA;

  if (marker === undefined) {
    return false;
  }

  const matched =
    Object.hasOwn(APPS, app) &&
    process.env.VERCEL_ENV === "production" &&
    /^[a-f0-9]{40}$/.test(marker) &&
    marker === process.env.VERCEL_GIT_COMMIT_SHA &&
    headMatches(marker);

  if (matched) {
    console.log("[vercel-ignore] release job marker matched");
  }

  return matched;
}

function runCli(argv) {
  const [app] = argv;

  if (isRequestedQaPreviewBuild(app)) {
    return 1;
  }

  if (isRequestedReleaseBuild(app)) {
    return 1;
  }

  let changedFiles;

  try {
    changedFiles = listChangedFiles();
  } catch {
    console.log(
      `[vercel-ignore] building ${app ?? "<missing>"}: previous deployment diff unavailable`,
    );

    return 1;
  }

  const decision = resolveBuildDecision({ app, changedFiles });
  const verb = decision.build ? "building" : "skipping";
  console.log(`[vercel-ignore] ${verb} ${app}: ${decision.reason}`);

  return decision.build ? 1 : 0;
}

const executedPath = process.argv[1] ? path.resolve(process.argv[1]) : null;

if (executedPath === fileURLToPath(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
