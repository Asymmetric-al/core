#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  RELEASE_PUSH_ENV,
  RELEASE_REASON_ENV,
} from "../git/pre-push-guard.mjs";
import { APPS, resolveBuildDecision } from "../vercel/should-ignore-build.mjs";
import { assertReleaseAddresses } from "./release-address.mjs";
import { assertNoReleaseBlockers } from "./release-blockers.mjs";
import {
  createReleaseProofDirectory,
  RELEASE_FIRST_READING_FILE,
  RELEASE_PROOF_ENV,
  writeReleaseProof,
} from "./release-proof.mjs";

const TARGET_BRANCH = "production";
const DEVELOPMENT_BRANCH = "develop";
const DEFAULT_REMOTE = "origin";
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
  --dry-run          Run every gate and print the push that would happen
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

function assertCheckoutStill(commit) {
  const head = run("git", ["rev-parse", "HEAD"]);
  const dirty = run("git", ["status", "--porcelain"]).length > 0;
  if (head !== commit || dirty) {
    throw new Error(
      `production release requires the checkout it checked: the checkout moved while the full profile ran (it was at ${commit} and clean; it is at ${head}${dirty ? " with uncommitted changes" : ""}), so the profile did not test the commit to release. Nothing was pushed.`,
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

function pushProduction({ remote, commit, dryRun, proof }) {
  const pushArgs = ["push", remote, `${commit}:refs/heads/${TARGET_BRANCH}`];

  if (dryRun) {
    console.log(`==> dry run: git ${pushArgs.join(" ")}`);
    return;
  }

  console.log(
    `==> pushing ${commit.slice(0, 12)} to ${remote}/${TARGET_BRANCH}`,
  );
  run("git", pushArgs, {
    inherit: true,
    env: {
      ...process.env,
      [RELEASE_PUSH_ENV]: "1",
      [RELEASE_REASON_ENV]: `release ${commit.slice(0, 12)} to ${TARGET_BRANCH}`,
      [RELEASE_PROOF_ENV]: writeReleaseProof({ ...proof, commit }),
    },
  });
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
  assertReleaseAddresses(args.remote);
  assertCleanWorktree();
  assertNoReleaseBlockers({ stage: "pre-flight" });

  runGate("verify deployment discipline", "bun", [
    "run",
    "verify:deployment-discipline",
  ]);
  const directory = createReleaseProofDirectory();
  runGate("read the required checks on this exact commit", "bun", [
    "run",
    "verify:release-required-checks",
    "--",
    "--commit",
    commit,
    "--write-verdict",
    path.join(directory, RELEASE_FIRST_READING_FILE),
  ]);
  runGate("run full CI preflight", "bun", [
    "run",
    "ci:preflight",
    "--",
    "--full",
  ]);
  assertCheckoutStill(commit);
  const proof = { directory, passedAt: Date.now() };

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
  pushProduction({ remote: args.remote, commit, dryRun: args.dryRun, proof });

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
