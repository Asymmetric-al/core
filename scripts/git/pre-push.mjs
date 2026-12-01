#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { assertNoReleaseBlockers } from "../release/release-blockers.mjs";
import { repositoryGitEnvironment } from "./environment.mjs";
import {
  evaluatePrePushGuard,
  parsePrePushUpdates,
  RELEASE_COMMIT_ENV,
  RELEASE_PROBE_ENV,
  RELEASE_PUSH_ENV,
  RELEASE_VERDICT_ENV,
  targetsBranch,
} from "./pre-push-guard.mjs";

// Selects the preflight profile for a push that does not target production.
// The Core factory's publish step sets it to "full"
// (scripts/archon-factory/pack/.shared/publication.mjs FULL_PREFLIGHT_ENV).
export const PRE_PUSH_PROFILE_ENV = "ASYM_PRE_PUSH_PROFILE";

const PREFLIGHT = ["run", "ci:preflight"];

/**
 * Production pushes always run the full profile with every app compiled.
 * Otherwise the selector chooses: unset, empty or "fast" runs the fast
 * profile, "full" runs `bun run ci:preflight`, and anything else is refused
 * so a mistyped selector can never quietly weaken the gate.
 */
export function selectPreflight({ updates, env = process.env }) {
  if (updates.some((update) => targetsBranch(update)))
    return { ok: true, profile: "full", args: [...PREFLIGHT, "--", "--full"] };
  const requested = env[PRE_PUSH_PROFILE_ENV] ?? "";
  if (requested === "full")
    return { ok: true, profile: "full", args: [...PREFLIGHT] };
  if (requested === "" || requested === "fast")
    return { ok: true, profile: "fast", args: [...PREFLIGHT, "--", "--fast"] };
  return {
    ok: false,
    reason: `${PRE_PUSH_PROFILE_ENV} must be unset, "fast" or "full"; got ${JSON.stringify(requested)}`,
  };
}

function readCheckoutWithGit(env) {
  const git = (args) => spawnSync("git", args, { encoding: "utf8", env });
  const head = git(["rev-parse", "HEAD"]);
  const status = git(["status", "--porcelain"]);
  if (head.status !== 0 || status.status !== 0) {
    return { head: "", dirty: true };
  }
  return {
    head: String(head.stdout).trim(),
    dirty: String(status.stdout).trim().length > 0,
  };
}

function checkoutProblem(commit, checkout) {
  const tested = "the full profile would test other files than the push sends";
  if (checkout.head !== commit) {
    return `the checkout is at ${checkout.head || "a commit that cannot be read"}, not ${commit}, the commit being released: ${tested}`;
  }
  return checkout.dirty
    ? `the checkout has uncommitted changes: ${tested}`
    : "";
}

function blocked(reason) {
  console.error(`[pre-push] blocked: ${reason}`);
  return 1;
}

export function runPrePush({
  env = process.env,
  input,
  runCommand = spawnSync,
  checkReleaseBlockers = assertNoReleaseBlockers,
  readCheckout = readCheckoutWithGit,
  writeProbe = writeFileSync,
}) {
  const updates = parsePrePushUpdates(input);
  const guardResult = evaluatePrePushGuard({ updates, env });

  if (!guardResult.allowed) {
    console.error(`[pre-push-guard] blocked: ${guardResult.reason}`);
    console.error(`[pre-push-guard] ${guardResult.remediation}`);
    return 1;
  }

  console.log(`[pre-push-guard] allowed: ${guardResult.reason}`);

  const release =
    env[RELEASE_PUSH_ENV] === "1" &&
    updates.some((update) => targetsBranch(update));
  const commit = release ? env[RELEASE_COMMIT_ENV] : "";

  if (env[RELEASE_PROBE_ENV]) {
    if (!release) {
      return blocked(
        `${RELEASE_PROBE_ENV} is set, but this push is not the release command's push to production`,
      );
    }
    writeProbe(env[RELEASE_PROBE_ENV], JSON.stringify({ commit }));
    console.error(
      `[pre-push] release probe answered for ${commit}: this hook runs for the release push. Nothing is pushed.`,
    );
    return 1;
  }

  if (release) {
    if (!env[RELEASE_VERDICT_ENV]) {
      return blocked(
        `the release marker is set without ${RELEASE_VERDICT_ENV}, the release command's first reading of the checks`,
      );
    }
    const before = checkoutProblem(commit, readCheckout(env));
    if (before) return blocked(before);
  }

  const selection = selectPreflight({ updates, env });
  if (!selection.ok) {
    console.error(`[pre-push] blocked: ${selection.reason}`);
    return 1;
  }
  console.log(
    `[pre-push] running the ${selection.profile} profile: bun ${selection.args.join(" ")}`,
  );

  const result = runCommand("bun", selection.args, {
    // Preflight creates disposable repositories; hook-local Git variables must
    // not redirect their commands into the repository being pushed.
    env: repositoryGitEnvironment(env),
    stdio: "inherit",
  });

  if (result.error) {
    console.error(
      `[pre-push] failed to run ci:preflight: ${result.error.message}`,
    );
    return 1;
  }

  const status = result.status ?? 1;
  if (status !== 0 || !release) return status;

  const after = checkoutProblem(commit, readCheckout(env));
  if (after) return blocked(after);

  console.log(
    "[pre-push] reading the required checks, the pull request and the release blockers again",
  );
  const reread = runCommand(
    "bun",
    [
      "run",
      "verify:release-required-checks",
      "--",
      "--commit",
      commit,
      "--same-as",
      env[RELEASE_VERDICT_ENV],
    ],
    { env: repositoryGitEnvironment(env), stdio: "inherit" },
  );
  if (reread.error || reread.status !== 0) {
    return blocked(
      "the required checks or the pull request changed while the full profile ran, or could not be read again",
    );
  }
  try {
    checkReleaseBlockers({ stage: "after the push's full profile" });
  } catch (error) {
    return blocked(error.message);
  }
  return 0;
}

function runCli() {
  const input = readFileSync(0, "utf8");
  return runPrePush({ input });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = runCli();
}
