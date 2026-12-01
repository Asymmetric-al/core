#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { assertNoReleaseBlockers } from "../release/release-blockers.mjs";
import {
  consumeReleaseProof,
  readReleaseProof,
  RELEASE_PROOF_ENV,
} from "../release/release-proof.mjs";
import { repositoryGitEnvironment } from "./environment.mjs";
import {
  evaluatePrePushGuard,
  isDeletion,
  parsePrePushUpdates,
  RELEASE_PUSH_ENV,
  RELEASE_REASON_ENV,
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

export function provenReleasePush({
  updates,
  env = process.env,
  pushTo = [],
  readProof = readReleaseProof,
}) {
  const reason = env[RELEASE_REASON_ENV];
  const file = env[RELEASE_PROOF_ENV];
  if (
    env[RELEASE_PUSH_ENV] !== "1" ||
    typeof reason !== "string" ||
    reason.trim().length === 0 ||
    typeof file !== "string" ||
    file.length === 0 ||
    updates.length !== 1 ||
    !targetsBranch(updates[0]) ||
    isDeletion(updates[0])
  ) {
    return null;
  }
  const [remote, address] = pushTo;
  const proof = readProof({
    file,
    commit: updates[0].localSha,
    remote,
    address,
  });
  return proof.ok ? { file, ...proof } : null;
}

export function runPrePush({
  env = process.env,
  input,
  runCommand = spawnSync,
  pushTo = process.argv.slice(2),
  checkReleaseBlockers = assertNoReleaseBlockers,
  readProof = readReleaseProof,
  consumeProof = consumeReleaseProof,
}) {
  const updates = parsePrePushUpdates(input);
  const guardResult = evaluatePrePushGuard({ updates, env });

  if (!guardResult.allowed) {
    console.error(`[pre-push-guard] blocked: ${guardResult.reason}`);
    console.error(`[pre-push-guard] ${guardResult.remediation}`);
    return 1;
  }

  console.log(`[pre-push-guard] allowed: ${guardResult.reason}`);

  const proven = provenReleasePush({ updates, env, pushTo, readProof });
  if (proven) {
    consumeProof(proven.file);
    console.log(
      `[pre-push] the release command ran the full profile on ${proven.commit} at ${proven.passedAt}: this push does not run it again`,
    );
    try {
      checkReleaseBlockers({ stage: "at the push" });
    } catch (error) {
      console.error(`[pre-push] blocked: ${error.message}`);
      return 1;
    }
    return 0;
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

  return result.status ?? 1;
}

function runCli() {
  const input = readFileSync(0, "utf8");
  return runPrePush({ input });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = runCli();
}
