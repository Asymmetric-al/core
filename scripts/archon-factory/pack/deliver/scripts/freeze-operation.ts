import path from "node:path";

import {
  hookEvidence,
  hookedGit,
  restoreHookShims,
} from "../../.shared/publication.mjs";
import {
  emit,
  ensureInstall,
  input,
  type openRound,
  runInIssueRepo,
  workItem,
  writeWorkItem,
} from "../../.shared/round.mjs";
import { planCheckpoint } from "../../.shared/workitem.mjs";
import {
  buildReport,
  cleanupHold,
  freezeCandidate,
  repairOf,
} from "./freeze-logic.mjs";
import { repairFingerprint } from "./repair-logic.mjs";

const posix = path.posix;

type Round = ReturnType<typeof openRound>;
type FreezeRound = Pick<
  Round,
  "runId" | "runDir" | "issue" | "assignment" | "git" | "now"
> & {
  where: Pick<Round["where"], "repo">;
  ledger: Pick<Round["ledger"], "read" | "write">;
  archon: Pick<Round["archon"], "get" | "put">;
};

type FreezeResult = Awaited<ReturnType<typeof freezeCandidate>>;
type Frozen =
  | Extract<FreezeResult, { stop: unknown }>
  | (Extract<FreezeResult, { candidate: unknown }> & {
      stop?: never;
      repair?: unknown;
    });

export async function freezeRound(
  round: FreezeRound,
  dependencies = { input, emit, ensureInstall, runInIssueRepo },
) {
  const claim = round.ledger.read("claim");
  // Null when the build stage was skipped (the review-only route).
  const build = dependencies.input("build");
  const report = buildReport(build);
  const stop = (reason: string, ledger: Record<string, unknown>): never => {
    round.ledger.write("freeze", {
      review: false,
      reason,
      build: report,
      ...ledger,
    });
    dependencies.emit({
      review: "no",
      candidate: "",
      micaiah_assignment: "",
      luke_assignment: "",
      reason,
    });
    process.exit(0);
  };

  let document = await workItem(round);
  let value = document.value;
  const repo = round.where.repo;
  const route: string = claim?.route ?? value.run?.route ?? "initial";

  const stopForCleanup = (error: unknown, step: string) => {
    const held = cleanupHold(error, {
      step,
      runId: round.runId,
      assignment: round.assignment,
      issue: round.issue,
    });
    if (held)
      stop("Owned executor cleanup remains unconfirmed", {
        ...round.ledger.read("freeze"),
        ...held,
        prepared: false,
      });
  };

  const runHookStep = async (
    step: string,
    options: {
      command: string[];
      timeoutMs: number;
      network?: string;
      cache?: boolean;
    },
  ) => {
    let receipt;
    try {
      receipt = await dependencies.runInIssueRepo(round, options);
    } catch (error) {
      stopForCleanup(error, step);
      throw error;
    }
    stopForCleanup(
      {
        name: "Error",
        message: "Executor receipt did not confirm owned workload cleanup",
        receipt,
      },
      step,
    );
    return receipt;
  };

  let hookDependenciesReady = false;

  // One commit through Core's pinned hooks in the executor; the receipt must
  // show the pre-commit hook and lint-staged ran.
  const commitThroughHooks = async (files: string[], message: string) => {
    if (!hookDependenciesReady) {
      try {
        await dependencies.ensureInstall(round, { clean: true });
        hookDependenciesReady = true;
      } catch (error) {
        stopForCleanup(error, "hook-dependencies");
        return {
          blocked: {
            reason:
              "Clean dependencies for Core's commit hooks are unavailable",
            code: "hook-dependencies",
            detail: (error as Error).message,
          },
        };
      }
    }
    const add = await runHookStep("hooks-add", {
      command: ["git", "--literal-pathspecs", "add", "-A", "--", ...files],
      timeoutMs: 120_000,
    });
    if (add.status !== "passed") return add;
    try {
      restoreHookShims(repo);
    } catch (error) {
      return {
        blocked: {
          reason: "Core's commit hooks cannot be pinned",
          code: (error as { code?: string }).code ?? "hooks-unpinned",
          detail: (error as Error).message,
        },
      };
    }
    const commit = await runHookStep("hooks-commit", {
      command: hookedGit(repo, ["commit", "-m", message]),
      network: "bridge",
      cache: false,
      timeoutMs: 30 * 60_000,
    });
    const evidence = hookEvidence("pre-commit", commit);
    const receipt = {
      status: commit.status,
      exitCode: commit.exitCode,
      container: commit.containerId,
      ...evidence,
    };
    if (commit.status === "passed" && !evidence.ran)
      return {
        receipt,
        blocked: {
          reason:
            "The commit's receipt does not show Core's pre-commit hook and lint-staged running",
          code: "hooks-unverified",
          detail: `hook shim ${evidence.shim ? "passed" : "not seen"}; lint-staged ${evidence.tool ? "ran" : "not seen"}. Output tail: ${`${commit.stdout ?? ""}${commit.stderr ?? ""}`.slice(-800)}`,
        },
      };
    return { ...commit, receipt };
  };

  const frozen: Frozen = await freezeCandidate({
    git: round.git,
    repo,
    route,
    value,
    build,
    runId: round.runId,
    message: `${route === "initial" ? "feat" : "fix"}(#${round.issue}): factory round ${value.round}\n\nAssignment ${round.assignment}, acceptance ${String(value.acceptance?.revision ?? "none").slice(0, 12)}.\nRefs #${round.issue}`,
    evidenceDir: posix.join(round.runDir, "strays"),
    ledger: round.ledger,
    commit: commitThroughHooks,
  });
  if (frozen.stop) return stop(frozen.stop.reason, frozen.stop.entry);
  const { candidate, previousHead, hooks, verified } = frozen;
  const changedFiles = (
    await round.git.ok(
      ["diff", "--name-only", `${value.base}...${candidate}`],
      {
        cwd: repo,
      },
    )
  )
    .split("\n")
    .filter(Boolean);
  await writeWorkItem(
    round,
    planCheckpoint(document, {
      runId: round.runId,
      fields: frozen.fields,
      now: round.now(),
    }),
  );
  // Committed and recorded, but Ezra must correct the acceptance before any
  // review: the next round takes the oracle route from this clean head.
  if (frozen.repair)
    stop(
      "Bezalel asked for acceptance changes; the committed candidate waits for Ezra",
      {
        repair: frozen.repair,
        fingerprint: repairFingerprint("oracle", frozen.repair),
        candidate,
        previousHead,
        hooks,
        changedFiles,
      },
    );
  document = await workItem(round);
  value = document.value;
  // The candidate is frozen and recorded. If preparing its reviews fails from
  // here on, record sends the next round to the review-only route.
  round.ledger.write("freeze", {
    review: true,
    prepared: false,
    route,
    candidate,
    previousHead,
    hooks,
    hookRewrites: verified.rewritten,
    build: report,
  });

  // Independent checks must see dependencies derived from the candidate's own
  // lockfile, never node_modules a writer could have changed.
  let install;
  try {
    install = await dependencies.ensureInstall(round, { clean: true });
  } catch (error) {
    stopForCleanup(error, "install");
    stop("Dependencies could not be installed from the candidate lockfile", {
      repair: repairOf([
        `bun install --frozen-lockfile failed for candidate ${candidate}: ${(error as Error).message.slice(-2500)}`,
      ]),
      fingerprint: "install",
    });
  }

  return {
    repo,
    route,
    candidate,
    previousHead,
    hooks,
    verified,
    changedFiles,
    report,
    value,
    install,
  };
}
