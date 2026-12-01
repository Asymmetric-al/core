#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  RELEASE_COMMIT_ENV,
  RELEASE_PROBE_ENV,
  RELEASE_PUSH_ENV,
  RELEASE_REASON_ENV,
  RELEASE_VERDICT_ENV,
} from "../git/pre-push-guard.mjs";
import { APPS, resolveBuildDecision } from "../vercel/should-ignore-build.mjs";
import { assertNoReleaseBlockers, RELEASE_REPO } from "./release-blockers.mjs";

const TARGET_BRANCH = "production";
const DEVELOPMENT_BRANCH = "develop";
const DEFAULT_REMOTE = "origin";
const RELEASE_PUSH_URL = new RegExp(
  `^(?:https://github\\.com/|git@github\\.com:|ssh://git@github\\.com/)${RELEASE_REPO}(?:\\.git)?/?$`,
  "iu",
);
// Large release diffs can exceed spawnSync's 1 MiB default maxBuffer.
const DIFF_MAX_BUFFER_BYTES = 256 * 1024 * 1024;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: options.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
    env: options.env ?? process.env,
    ...(options.maxBuffer === undefined
      ? {}
      : { maxBuffer: options.maxBuffer }),
  });

  if (result.error) {
    throw new Error(
      `${command} ${args.join(" ")} failed: ${result.error.message}`,
    );
  }

  if (result.status !== 0) {
    const detail =
      result.stderr?.trim() || result.stdout?.trim() || result.status;
    throw new Error(`${command} ${args.join(" ")} failed: ${detail}`);
  }

  return result.stdout?.trimEnd() ?? "";
}

function parseArgs(argv) {
  const args = {
    dryRun: false,
    remote: DEFAULT_REMOTE,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") {
      args.dryRun = true;
    } else if (arg === "--remote") {
      args.remote = argv.at(index + 1) ?? args.remote;
      index += 1;
    } else if (arg === "--help" || arg === "-h") {
      args.help = true;
    }
  }

  return args;
}

function printHelp() {
  console.log(`Usage: node scripts/release/production.mjs [options]

Runs the hard-gated production release path for Asymmetric.al.

Options:
  --dry-run          Run every gate, prove that the pre-push hook runs, and
                     print the push that would happen (the full local profile
                     runs in the push itself)
  --remote <name>    Git remote to push to. Default: ${DEFAULT_REMOTE}
  -h, --help         Show this help

Open release-blocker issues refuse the release, including --dry-run.
`);
}

function readCurrentBranch() {
  return run("git", ["branch", "--show-current"]);
}

function readCurrentCommit() {
  return run("git", ["rev-parse", "HEAD"]);
}

function assertCleanWorktree() {
  const status = run("git", ["status", "--porcelain"]);
  if (status.length > 0) {
    throw new Error(
      "production release requires a clean worktree; commit or stash local changes first",
    );
  }
}

function assertReleaseSourceBranch(branch) {
  if (branch === TARGET_BRANCH || branch === DEVELOPMENT_BRANCH) return;

  throw new Error(
    `production release must run from ${DEVELOPMENT_BRANCH} or ${TARGET_BRANCH}; current branch is ${branch}`,
  );
}

function readChangedFiles(remote, commit) {
  run("git", ["fetch", remote, TARGET_BRANCH], { inherit: true });
  const targetRef = `${remote}/${TARGET_BRANCH}`;
  const changed = run(
    "git",
    ["diff", "--name-only", "-z", `${targetRef}...${commit}`, "--"],
    { maxBuffer: DIFF_MAX_BUFFER_BYTES },
  );
  return changed.split("\0").filter(Boolean);
}

export function validateProductionSource({ headSha, isAncestor }) {
  return /^[0-9a-f]{40}$/u.test(headSha) && isAncestor(headSha, "FETCH_HEAD");
}

function assertReleaseSourceIsOnDevelop(remote, commit) {
  run("git", ["fetch", "--no-tags", remote, DEVELOPMENT_BRANCH], {
    inherit: true,
  });
  const valid = validateProductionSource({
    headSha: commit,
    isAncestor: (headSha, developRef) =>
      spawnSync("git", ["merge-base", "--is-ancestor", headSha, developRef], {
        stdio: "ignore",
        env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" },
      }).status === 0,
  });
  if (!valid) {
    throw new Error(
      `production release requires HEAD to be reachable from ${remote}/${DEVELOPMENT_BRANCH}`,
    );
  }
}

export function summarizeDeploymentImpact(changedFiles) {
  const apps = Object.keys(APPS);
  return apps.map((app) => {
    const decision = resolveBuildDecision({ app, changedFiles });
    return {
      app,
      build: decision.build,
      reason: decision.reason,
      matchedFile: decision.matchedFile,
    };
  });
}

function formatImpactSummary(impact) {
  return impact
    .map((item) => {
      const verb = item.build ? "build" : "skip";
      const suffix = item.matchedFile ? ` (${item.matchedFile})` : "";
      return `- ${item.app}: ${verb} - ${item.reason}${suffix}`;
    })
    .join("\n");
}

function runGate(label, command, args, options = {}) {
  console.log(`==> ${label}`);
  run(command, args, { inherit: true, ...options });
}

function firstLine(text) {
  return (
    String(text ?? "")
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

function assertReleaseRemote(remote) {
  const addresses = run("git", ["remote", "get-url", "--push", "--all", remote])
    .split(/\r?\n/u)
    .filter(Boolean);
  if (addresses.length !== 1 || !RELEASE_PUSH_URL.test(addresses[0])) {
    throw new Error(
      `production release pushes only to ${RELEASE_REPO} on github.com; remote "${remote}" does not push there, or pushes to more than one address (the address is not printed: it may hold a secret)`,
    );
  }
}

function assertCheckoutStill(commit) {
  const head = run("git", ["rev-parse", "HEAD"]);
  const dirty = run("git", ["status", "--porcelain"]).length > 0;
  if (head !== commit || dirty) {
    throw new Error(
      `production release requires the checkout it checked: the checkout moved while the release was being checked (it was at ${commit} and clean; it is at ${head}${dirty ? " with uncommitted changes" : ""}). Nothing was pushed.`,
    );
  }
}

function assertFastForward(remote, commit) {
  const target = run("git", ["rev-parse", `${remote}/${TARGET_BRANCH}`]);
  if (target === commit) {
    throw new Error(
      `${TARGET_BRANCH} already is at ${commit}: there is nothing to release`,
    );
  }
  const contained =
    spawnSync("git", ["merge-base", "--is-ancestor", target, commit], {
      stdio: "ignore",
    }).status === 0;
  if (!contained) {
    throw new Error(
      `production release requires ${commit} to contain ${remote}/${TARGET_BRANCH} (${target}): the push would not be a fast-forward`,
    );
  }
}

function createVerdictFile() {
  const directory = mkdtempSync(path.join(tmpdir(), "core-release-checks-"));
  process.on("exit", () => rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, "first-reading.json");
}

function releasePushEnvironment(commit, verdict) {
  return {
    ...process.env,
    [RELEASE_PUSH_ENV]: "1",
    [RELEASE_REASON_ENV]: `release ${commit.slice(0, 12)} to ${TARGET_BRANCH}`,
    [RELEASE_COMMIT_ENV]: commit,
    [RELEASE_VERDICT_ENV]: verdict,
  };
}

function assertPushHookAnswers({ remote, refspec, commit, env }) {
  const directory = mkdtempSync(path.join(tmpdir(), "core-release-probe-"));
  const answer = path.join(directory, "answer.json");
  try {
    const probe = spawnSync("git", ["push", "--dry-run", remote, refspec], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...env, [RELEASE_PROBE_ENV]: answer },
    });
    let answered = "";
    try {
      answered = JSON.parse(readFileSync(answer, "utf8")).commit ?? "";
    } catch {
      answered = "";
    }
    if (answered === commit) return;
    if (!probe.error && probe.status === 0) {
      throw new Error(
        "production release requires the pre-push hook: the pre-push hook did not run for a push from this checkout, so the release would run no local full profile. Install the hooks (`bun install`), leave HUSKY unset and core.hooksPath on the repository's hooks, then run the release again.",
      );
    }
    throw new Error(
      `production release requires the pre-push hook: a dry-run push failed before the hook answered (${firstLine(probe.error?.message || probe.stderr) || `exit ${probe.status}`})`,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function pushProduction({ remote, commit, dryRun, verdict }) {
  const refspec = `${commit}:refs/heads/${TARGET_BRANCH}`;
  const pushArgs = ["push", remote, refspec];
  const env = releasePushEnvironment(commit, verdict);

  assertCheckoutStill(commit);
  console.log("==> prove that the pre-push hook runs for this push");
  assertPushHookAnswers({ remote, refspec, commit, env });

  if (dryRun) {
    console.log(`==> dry run: git ${pushArgs.join(" ")}`);
    return;
  }

  console.log(
    `==> pushing ${commit.slice(0, 12)} to ${remote}/${TARGET_BRANCH}`,
  );
  run("git", pushArgs, { inherit: true, env });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const branch = readCurrentBranch();
  const commit = readCurrentCommit();

  assertReleaseSourceBranch(branch);
  assertReleaseRemote(args.remote);
  assertCleanWorktree();
  assertNoReleaseBlockers({ stage: "pre-flight" });

  runGate("verify deployment discipline", "bun", [
    "run",
    "verify:deployment-discipline",
  ]);
  const verdict = createVerdictFile();
  runGate("read the required checks on this exact commit", "bun", [
    "run",
    "verify:release-required-checks",
    "--",
    "--commit",
    commit,
    "--write-verdict",
    verdict,
  ]);

  assertReleaseSourceIsOnDevelop(args.remote, commit);

  const changedFiles = readChangedFiles(args.remote, commit);
  assertFastForward(args.remote, commit);
  const impact = summarizeDeploymentImpact(changedFiles);

  console.log("");
  console.log("# Production Release Summary");
  console.log("");
  console.log(`Source branch: ${branch}`);
  console.log(`Target branch: ${TARGET_BRANCH}`);
  console.log(`Commit: ${commit}`);
  console.log(
    `Changed files since ${args.remote}/${TARGET_BRANCH}: ${changedFiles.length}`,
  );
  console.log("");
  console.log(formatImpactSummary(impact));
  console.log("");

  assertNoReleaseBlockers({ stage: "pre-push" });
  pushProduction({ remote: args.remote, commit, dryRun: args.dryRun, verdict });

  console.log("");
  console.log("Next verification:");
  console.log(
    "- watch the Release workflow run for this push: it migrates, gates, stages, health-checks and promotes (docs/ops/release-job.md)",
  );
  console.log(`- bun run verify:vercel-production -- --commit ${commit}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(`release:production failed: ${error.message}`);
    process.exitCode = 1;
  });
}
