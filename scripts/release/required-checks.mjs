#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { RELEASE_REPO } from "./release-blockers.mjs";

export const RELEASE_TARGET_BRANCH = "production";

const CI = ".github/workflows/ci.yml";
const CI_INTEGRATION = ".github/workflows/ci-integration.yml";
const RELEASE_SOURCE = ".github/workflows/release-source.yml";

export const REQUIRED_RELEASE_CHECKS = Object.freeze([
  { check: "ci-gate", workflow: CI, event: "pull_request" },
  { check: "e2e-gate", workflow: CI_INTEGRATION, event: "pull_request" },
  { check: "e2e-smoke-gate", workflow: CI_INTEGRATION, event: "pull_request" },
  { check: "migrate", workflow: CI_INTEGRATION, event: "pull_request" },
  {
    check: "release-source-gate",
    workflow: RELEASE_SOURCE,
    event: "pull_request_target",
  },
  { check: "smoke", workflow: CI_INTEGRATION, event: "pull_request" },
]);

const FULL_COMMIT = /^[0-9a-f]{40}$/u;
const COUNTED_AS_NOT_GREEN = new Set([
  "failure",
  "cancelled",
  "timed_out",
  "action_required",
  "startup_failure",
  "stale",
]);
const USAGE =
  "Usage: node scripts/release/required-checks.mjs --commit <full 40-character sha>";
const CLEAR_ADVICE =
  "Wait for the pull request's own runs to finish, re-run a failed or cancelled job, or release another commit. Never cancel a run on a commit that is to be released.";

function runGh(_command, args) {
  return spawnSync("gh", args, {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 64 * 1024 * 1024,
    env: process.env,
  });
}

function firstLine(text) {
  return (
    String(text ?? "")
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

function readRows(run, endpoint, jq, isRow) {
  const result = run("gh", ["api", "--paginate", endpoint, "--jq", jq]);
  if (result?.error) {
    throw new Error(`gh api failed: ${firstLine(result.error.message)}`);
  }
  if (result?.status !== 0) {
    throw new Error(
      `gh api failed: ${firstLine(result?.stderr) || `exit ${result?.status}`}`,
    );
  }
  return String(result.stdout ?? "")
    .split(/\r?\n/u)
    .filter((line) => line.trim())
    .map((line) => {
      const row = JSON.parse(line);
      if (!isRow(row)) throw new Error("unexpected gh output");
      return row;
    });
}

const isText = (value) => typeof value === "string" && value.length > 0;
const isTextOrNull = (value) => value === null || typeof value === "string";

const isPull = (row) =>
  Number.isInteger(row?.number) &&
  isText(row.head_sha) &&
  isText(row.head_ref) &&
  isTextOrNull(row.head_repo);

const isRun = (row) =>
  Number.isInteger(row?.id) &&
  isText(row.path) &&
  isText(row.event) &&
  isText(row.status) &&
  isTextOrNull(row.conclusion) &&
  isText(row.head_sha) &&
  isTextOrNull(row.head_branch) &&
  isText(row.html_url) &&
  isTextOrNull(row.head_repo);

const isJobOrCheck = (row) =>
  isText(row?.name) &&
  isText(row.status) &&
  isTextOrNull(row.conclusion) &&
  isTextOrNull(row.html_url);

const state = (row) =>
  row.status === "completed" ? (row.conclusion ?? "unknown") : row.status;

function requiredRuns() {
  const seen = new Map();
  for (const { workflow, event } of REQUIRED_RELEASE_CHECKS) {
    seen.set(`${workflow} ${event}`, { workflow, event });
  }
  return [...seen.values()];
}

const holdsARequiredCheck = (run, commit) =>
  run.head_sha === commit &&
  requiredRuns().some(
    ({ workflow, event }) => run.path === workflow && run.event === event,
  );

export function requiredCheckProblems({
  commit,
  pulls,
  runs,
  jobsByRun,
  checkRuns,
}) {
  const problems = [];
  const heads = pulls.filter(
    (pull) => pull.head_sha === commit && pull.head_repo === RELEASE_REPO,
  );
  if (heads.length === 0) {
    problems.push(
      `no open pull request into ${RELEASE_TARGET_BRANCH} has this commit as its head: open a draft pull request from a branch of ${RELEASE_REPO} at this commit and let its checks run`,
    );
  }
  const branches = new Set(heads.map((pull) => pull.head_ref));

  for (const { workflow, event } of requiredRuns()) {
    const own = runs.filter(
      (run) =>
        run.path === workflow &&
        run.event === event &&
        run.head_sha === commit &&
        run.head_repo === RELEASE_REPO &&
        branches.has(run.head_branch),
    );
    if (own.length === 0) {
      problems.push(
        `no ${event} run of ${workflow} for that pull request on this commit`,
      );
      continue;
    }
    for (const run of own) {
      if (run.status !== "completed" || run.conclusion !== "success") {
        problems.push(
          `${workflow} (${event}) run ${run.html_url} is ${state(run)}, not completed with success`,
        );
      }
      const jobs = jobsByRun[String(run.id)] ?? [];
      for (const required of REQUIRED_RELEASE_CHECKS) {
        if (required.workflow !== workflow || required.event !== event) {
          continue;
        }
        const named = jobs.filter((job) => job.name === required.check);
        if (named.length !== 1) {
          problems.push(
            `required check ${required.check}: ${named.length} jobs of that name in ${run.html_url}`,
          );
        } else if (
          named[0].status !== "completed" ||
          named[0].conclusion !== "success"
        ) {
          problems.push(
            `required check ${required.check} is ${state(named[0])} in ${run.html_url}; only success passes (a skipped or neutral check is not a pass)`,
          );
        }
      }
    }
  }

  for (const { check } of REQUIRED_RELEASE_CHECKS) {
    for (const found of checkRuns.filter((row) => row.name === check)) {
      if (found.status !== "completed") {
        problems.push(
          `a check named ${check} is still ${found.status} on this commit (${found.html_url ?? "no link"})`,
        );
      } else if (COUNTED_AS_NOT_GREEN.has(found.conclusion)) {
        problems.push(
          `a check named ${check} is ${found.conclusion} on this commit (${found.html_url ?? "no link"}); branch protection counts it`,
        );
      }
    }
  }

  return { problems, pullRequests: heads.map((pull) => pull.number) };
}

export function readRequiredChecks({ commit, run = runGh } = {}) {
  if (!FULL_COMMIT.test(String(commit ?? ""))) {
    return { ok: false, reason: "the commit is not a full 40-character sha" };
  }
  try {
    const pulls = readRows(
      run,
      `repos/${RELEASE_REPO}/pulls?state=open&base=${RELEASE_TARGET_BRANCH}&per_page=100`,
      ".[] | {number, head_sha: .head.sha, head_ref: .head.ref, head_repo: .head.repo.full_name}",
      isPull,
    );
    const runs = readRows(
      run,
      `repos/${RELEASE_REPO}/actions/runs?head_sha=${commit}&per_page=100`,
      ".workflow_runs[] | {id, path, event, status, conclusion, head_sha, head_branch, run_attempt, html_url, head_repo: .head_repository.full_name}",
      isRun,
    );
    const jobsByRun = {};
    for (const found of runs
      .filter((row) => holdsARequiredCheck(row, commit))
      .sort((a, b) => a.id - b.id)) {
      jobsByRun[String(found.id)] = readRows(
        run,
        `repos/${RELEASE_REPO}/actions/runs/${found.id}/jobs?filter=latest&per_page=100`,
        ".jobs[] | {name, status, conclusion, run_attempt, html_url}",
        isJobOrCheck,
      );
    }
    const checkRuns = readRows(
      run,
      `repos/${RELEASE_REPO}/commits/${commit}/check-runs?filter=latest&per_page=100`,
      ".check_runs[] | {name, status, conclusion, html_url}",
      isJobOrCheck,
    );
    return {
      ok: true,
      ...requiredCheckProblems({ commit, pulls, runs, jobsByRun, checkRuns }),
    };
  } catch (error) {
    const reason =
      error instanceof SyntaxError
        ? "unparseable gh output"
        : firstLine(error?.message);
    return { ok: false, reason: reason || "unknown error" };
  }
}

export function evaluateRequiredChecks(result, commit) {
  if (!result?.ok) {
    return {
      allowed: false,
      message: `release:production refused: could not read the required checks on ${commit} (${result?.reason || "unknown error"}). Check \`gh auth status\` and network, then re-run.`,
    };
  }
  if (result.problems.length > 0) {
    return {
      allowed: false,
      message: [
        `release:production refused: the required checks are not all green on ${commit}`,
        ...result.problems.map((problem) => `  - ${problem}`),
        CLEAR_ADVICE,
      ].join("\n"),
    };
  }
  const names = REQUIRED_RELEASE_CHECKS.map((entry) => entry.check).join(", ");
  const pulls = result.pullRequests.map((number) => `#${number}`).join(", ");
  return {
    allowed: true,
    message: `${names} are green on the own runs of pull request ${pulls}, with no unfinished, failed or cancelled check of those names on the commit`,
  };
}

export function assertRequiredChecksGreen({
  commit,
  run = runGh,
  log = console.log,
} = {}) {
  const verdict = evaluateRequiredChecks(
    readRequiredChecks({ commit, run }),
    commit,
  );
  if (!verdict.allowed) throw new Error(verdict.message);
  log(
    `==> required checks on ${String(commit).slice(0, 12)}: ${verdict.message}`,
  );
}

function commitArgument(argv) {
  const index = argv.indexOf("--commit");
  const value = index === -1 ? undefined : argv[index + 1];
  return FULL_COMMIT.test(String(value ?? "")) ? value : undefined;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const commit = commitArgument(process.argv.slice(2));
  if (!commit) {
    console.error(USAGE);
    process.exitCode = 1;
  } else {
    try {
      assertRequiredChecksGreen({ commit });
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
