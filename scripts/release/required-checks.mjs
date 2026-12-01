#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { RELEASE_HOST, RELEASE_REPO } from "./release-blockers.mjs";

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
const ACTIONS_APP = "github-actions";
const ACCEPTED_BESIDE = new Set(["success", "skipped", "neutral"]);
const CLOCK_TOLERANCE_MS = 60_000;
const USAGE =
  "Usage: node scripts/release/required-checks.mjs --commit <full 40-character sha> [--write-verdict <file> | --same-as <file>]";
const CLEAR_ADVICE =
  "Wait for the pull request's own runs to finish, re-run a failed or cancelled job, or release another commit. Never cancel a run on a commit that is to be released.";

function runGh(_command, args) {
  return spawnSync("gh", args, {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GH_HOST: RELEASE_HOST },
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
  const result = run("gh", [
    "api",
    "--hostname",
    RELEASE_HOST,
    "--paginate",
    endpoint,
    "--jq",
    jq,
  ]);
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
const isTime = (value) => isText(value) && !Number.isNaN(Date.parse(value));

const isPull = (row) =>
  Number.isInteger(row?.number) &&
  isTime(row.created_at) &&
  isText(row.head_sha) &&
  isText(row.head_ref) &&
  isTextOrNull(row.head_repo) &&
  isText(row.base_ref);

const isRun = (row) =>
  Number.isInteger(row?.id) &&
  isText(row.path) &&
  isText(row.event) &&
  isText(row.status) &&
  isTextOrNull(row.conclusion) &&
  isText(row.head_sha) &&
  isTextOrNull(row.head_branch) &&
  Number.isInteger(row.run_attempt) &&
  isTime(row.created_at) &&
  isText(row.html_url) &&
  isTextOrNull(row.head_repo) &&
  Array.isArray(row.pull_requests) &&
  row.pull_requests.every(
    (pull) => Number.isInteger(pull?.number) && isTextOrNull(pull.base_ref),
  );

const isJob = (row) =>
  isText(row?.name) &&
  isText(row.status) &&
  isTextOrNull(row.conclusion) &&
  isTextOrNull(row.html_url);

const isCheckRun = (row) => isJob(row) && isTextOrNull(row.app);

const state = (row) =>
  row.status === "completed"
    ? (row.conclusion ?? "without a conclusion")
    : row.status;

function requiredRuns() {
  const seen = new Map();
  for (const { workflow, event } of REQUIRED_RELEASE_CHECKS) {
    seen.set(`${workflow} ${event}`, { workflow, event });
  }
  return [...seen.values()];
}

export function releasePullRequest({ commit, pulls, branchPulls }) {
  const problems = [];
  const heads = pulls.filter(
    (pull) =>
      pull.head_sha === commit &&
      pull.head_repo === RELEASE_REPO &&
      pull.base_ref === RELEASE_TARGET_BRANCH,
  );
  if (heads.length === 0) {
    problems.push(
      `no open pull request into ${RELEASE_TARGET_BRANCH} has this commit as its head: open a draft pull request from a branch of ${RELEASE_REPO} at this commit and let its checks run`,
    );
    return { problems, pullRequest: null };
  }
  if (heads.length > 1) {
    problems.push(
      `more than one open pull request into ${RELEASE_TARGET_BRANCH} has this commit as its head (${heads
        .map((pull) => `#${pull.number}`)
        .sort()
        .join(", ")}): close all but one, their runs cannot be told apart`,
    );
    return { problems, pullRequest: null };
  }
  const pullRequest = heads[0];
  const others = (branchPulls ?? []).filter(
    (pull) =>
      pull.head_repo === RELEASE_REPO &&
      pull.head_ref === pullRequest.head_ref &&
      pull.number !== pullRequest.number,
  );
  if (others.length > 0) {
    problems.push(
      `the branch ${pullRequest.head_ref} has another open pull request (${others
        .map((pull) => `#${pull.number} into ${pull.base_ref}`)
        .join(
          ", ",
        )}): close it, its runs cannot be told from those of #${pullRequest.number}`,
    );
  }
  return { problems, pullRequest };
}

export function boundRun({ commit, pullRequest, runs, workflow, event }) {
  const opened = Date.parse(pullRequest.created_at) - CLOCK_TOLERANCE_MS;
  const bound = runs.filter(
    (run) =>
      run.path === workflow &&
      run.event === event &&
      run.head_sha === commit &&
      run.head_repo === RELEASE_REPO &&
      run.head_branch === pullRequest.head_ref &&
      Date.parse(run.created_at) >= opened &&
      run.pull_requests.every(
        (pull) =>
          pull.number === pullRequest.number &&
          pull.base_ref === RELEASE_TARGET_BRANCH,
      ),
  );
  bound.sort(
    (a, b) =>
      Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id,
  );
  return bound[0] ?? null;
}

export function requiredCheckProblems({
  commit,
  pulls,
  branchPulls,
  runs,
  jobsByRun,
  checkRuns,
}) {
  const { problems, pullRequest } = releasePullRequest({
    commit,
    pulls,
    branchPulls,
  });
  const verdict = {
    commit,
    pullRequest: pullRequest?.number ?? null,
    runs: [],
  };
  if (!pullRequest) return { problems, verdict };

  for (const { workflow, event } of requiredRuns()) {
    const run = boundRun({ commit, pullRequest, runs, workflow, event });
    if (!run) {
      problems.push(
        `no ${event} run of ${workflow} belongs to pull request #${pullRequest.number} on this commit`,
      );
      continue;
    }
    verdict.runs.push({
      workflow,
      event,
      id: run.id,
      attempt: run.run_attempt,
    });
    const jobs = jobsByRun[String(run.id)] ?? [];
    for (const required of REQUIRED_RELEASE_CHECKS) {
      if (required.workflow !== workflow || required.event !== event) continue;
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

  for (const { check } of REQUIRED_RELEASE_CHECKS) {
    const named = checkRuns.filter((row) => row.name === check);
    if (!named.some((row) => row.app === ACTIONS_APP)) {
      problems.push(
        `no check run named ${check} from GitHub Actions on this commit`,
      );
    }
    for (const found of named) {
      const link = found.html_url ?? "no link";
      if (found.status !== "completed") {
        problems.push(
          `a check named ${check} is still ${found.status} on this commit (${link})`,
        );
      } else if (!ACCEPTED_BESIDE.has(found.conclusion)) {
        problems.push(
          `a check named ${check} is ${found.conclusion ?? "without a conclusion"} on this commit (${link}); branch protection counts it`,
        );
      }
    }
  }

  return { problems, verdict };
}

const PULL_FIELDS =
  ".[] | {number, created_at, head_sha: .head.sha, head_ref: .head.ref, head_repo: .head.repo.full_name, base_ref: .base.ref}";

export function readRequiredChecks({ commit, run = runGh } = {}) {
  if (!FULL_COMMIT.test(String(commit ?? ""))) {
    return { ok: false, reason: "the commit is not a full 40-character sha" };
  }
  try {
    const pulls = readRows(
      run,
      `repos/${RELEASE_REPO}/pulls?state=open&base=${RELEASE_TARGET_BRANCH}&per_page=100`,
      PULL_FIELDS,
      isPull,
    );
    const first = releasePullRequest({ commit, pulls, branchPulls: [] });
    if (!first.pullRequest) {
      return {
        ok: true,
        problems: first.problems,
        verdict: { commit, pullRequest: null, runs: [] },
      };
    }
    const pullRequest = first.pullRequest;
    const [owner] = RELEASE_REPO.split("/");
    const branchPulls = readRows(
      run,
      `repos/${RELEASE_REPO}/pulls?state=open&head=${owner}:${encodeURIComponent(pullRequest.head_ref)}&per_page=100`,
      PULL_FIELDS,
      isPull,
    );
    const runs = readRows(
      run,
      `repos/${RELEASE_REPO}/actions/runs?head_sha=${commit}&per_page=100`,
      ".workflow_runs[] | {id, path, event, status, conclusion, head_sha, head_branch, run_attempt, created_at, html_url, head_repo: .head_repository.full_name, pull_requests: [.pull_requests[]? | {number, base_ref: .base.ref}]}",
      isRun,
    );
    const jobsByRun = {};
    for (const { workflow, event } of requiredRuns()) {
      const found = boundRun({ commit, pullRequest, runs, workflow, event });
      if (!found) continue;
      jobsByRun[String(found.id)] = readRows(
        run,
        `repos/${RELEASE_REPO}/actions/runs/${found.id}/jobs?filter=latest&per_page=100`,
        ".jobs[] | {name, status, conclusion, html_url}",
        isJob,
      );
    }
    const checkRuns = readRows(
      run,
      `repos/${RELEASE_REPO}/commits/${commit}/check-runs?filter=latest&per_page=100`,
      ".check_runs[] | {name, status, conclusion, html_url, app: .app.slug}",
      isCheckRun,
    );
    return {
      ok: true,
      ...requiredCheckProblems({
        commit,
        pulls,
        branchPulls,
        runs,
        jobsByRun,
        checkRuns,
      }),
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
  return {
    allowed: true,
    message: `${names} are green on the own runs of pull request #${result.verdict.pullRequest}, with no unfinished, failed or cancelled check of those names on the commit`,
  };
}

function compareWithFirstReading(verdict, file, commit) {
  let first;
  try {
    first = JSON.stringify(JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    throw new Error(
      `release:production refused: could not read the release command's first reading of the checks (${firstLine(error?.message) || "unknown error"})`,
    );
  }
  const now = JSON.stringify(verdict);
  if (first !== now) {
    throw new Error(
      `release:production refused: the pull request or its runs changed on ${commit} since the release command read them (then ${first}, now ${now}). Run the release command again.`,
    );
  }
}

export function assertRequiredChecksGreen({
  commit,
  run = runGh,
  log = console.log,
  writeVerdict,
  sameAs,
} = {}) {
  const result = readRequiredChecks({ commit, run });
  const verdict = evaluateRequiredChecks(result, commit);
  if (!verdict.allowed) throw new Error(verdict.message);
  if (sameAs) compareWithFirstReading(result.verdict, sameAs, commit);
  if (writeVerdict) writeFileSync(writeVerdict, JSON.stringify(result.verdict));
  log(
    `==> required checks on ${String(commit).slice(0, 12)}: ${verdict.message}`,
  );
}

function argument(argv, name) {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const commit = argument(argv, "--commit");
  if (!FULL_COMMIT.test(String(commit ?? ""))) {
    console.error(USAGE);
    process.exitCode = 1;
  } else {
    try {
      assertRequiredChecksGreen({
        commit,
        writeVerdict: argument(argv, "--write-verdict"),
        sameAs: argument(argv, "--same-as"),
      });
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
