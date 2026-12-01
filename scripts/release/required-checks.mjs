#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { RELEASE_HOST, RELEASE_REPO } from "./release-blockers.mjs";

export const RELEASE_TARGET_BRANCH = "production";
export const ACTIONS_APP_ID = 15368;
export const CLOSING_LAG_MS = 5 * 60_000;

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
const ACCEPTED_BESIDE = new Set(["success", "skipped", "neutral"]);
const OPTIONS = ["--commit", "--write-verdict", "--same-as"];
const USAGE =
  "Usage: node scripts/release/required-checks.mjs --commit <full 40-character sha> [--write-verdict <file>] [--same-as <file>]";
const CLEAR_ADVICE =
  "Wait for the pull request's own runs to finish, re-run a failed or cancelled job, or release another commit. Never cancel a run on a commit that is to be released.";
const READ_AGAIN = "Run the release command again.";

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

function readOne(run, endpoint, jq, isRow) {
  const rows = readRows(run, endpoint, jq, isRow);
  if (rows.length !== 1) throw new Error("unexpected gh output");
  return rows[0];
}

const isText = (value) => typeof value === "string" && value.length > 0;
const isTextOrNull = (value) => value === null || typeof value === "string";
const isTime = (value) => isText(value) && !Number.isNaN(Date.parse(value));

const isPull = (row) =>
  Number.isInteger(row?.number) &&
  isText(row.state) &&
  isTime(row.created_at) &&
  (row.closed_at === null || isTime(row.closed_at)) &&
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

const isRunNow = (row) =>
  Number.isInteger(row?.id) && Number.isInteger(row.run_attempt);

const isJob = (row) =>
  isText(row?.name) &&
  isText(row.status) &&
  isTextOrNull(row.conclusion) &&
  isTextOrNull(row.html_url) &&
  Number.isInteger(row.run_attempt);

const isCheckRun = (row) =>
  isText(row?.name) &&
  isText(row.status) &&
  isTextOrNull(row.conclusion) &&
  isTextOrNull(row.html_url) &&
  isTextOrNull(row.app) &&
  (row.app_id === null || Number.isInteger(row.app_id));

const state = (row) =>
  row.status === "completed"
    ? (row.conclusion ?? "without a conclusion")
    : row.status;

const PULL_SHAPE = [
  "number",
  "state",
  "created_at",
  "closed_at",
  "head_sha",
  "head_ref",
  "head_repo",
  "base_ref",
];

const samePull = (a, b) => PULL_SHAPE.every((field) => a[field] === b[field]);

const seen = (pull) =>
  pull
    ? `${pull.state} into ${pull.base_ref} at ${pull.head_sha.slice(0, 12)}`
    : "not listed";

function requiredRuns() {
  const pairs = new Map();
  for (const { workflow, event } of REQUIRED_RELEASE_CHECKS) {
    pairs.set(`${workflow} ${event}`, { workflow, event });
  }
  return [...pairs.values()];
}

const requiredIn = (workflow, event) =>
  REQUIRED_RELEASE_CHECKS.filter(
    (required) => required.workflow === workflow && required.event === event,
  );

function changedProblem(pullRequest, now) {
  return `pull request #${pullRequest.number} changed while its checks were being read (it was ${seen(pullRequest)}; a later answer shows it ${seen(now)}). ${READ_AGAIN}`;
}

export function releasePullRequest({ commit, pulls, branchPulls }) {
  const problems = [];
  const heads = pulls.filter(
    (pull) =>
      pull.state === "open" &&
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
  if (branchPulls === undefined) return { problems, pullRequest };

  const again = branchPulls.find((pull) => pull.number === pullRequest.number);
  if (!again || !samePull(again, pullRequest)) {
    problems.push(changedProblem(pullRequest, again));
  }
  const alsoOpen = branchPulls.filter(
    (pull) =>
      pull.number !== pullRequest.number &&
      pull.head_repo === RELEASE_REPO &&
      pull.state === "open" &&
      pull.base_ref === RELEASE_TARGET_BRANCH,
  );
  if (alsoOpen.length > 0) {
    problems.push(
      `the branch ${pullRequest.head_ref} has another open pull request into ${RELEASE_TARGET_BRANCH} (${alsoOpen
        .map((pull) => `#${pull.number}`)
        .join(
          ", ",
        )}): close it, its runs cannot be told from those of #${pullRequest.number}`,
    );
  }
  return { problems, pullRequest };
}

function rivalsOf(run, pullRequest, branchPulls) {
  const started = Date.parse(run.created_at);
  return branchPulls.filter(
    (other) =>
      other.number !== pullRequest.number &&
      other.head_repo === RELEASE_REPO &&
      other.head_ref === pullRequest.head_ref &&
      Date.parse(other.created_at) <= started &&
      (other.closed_at === null ||
        started <= Date.parse(other.closed_at) + CLOSING_LAG_MS),
  );
}

export function runsOfPullRequest({
  commit,
  pullRequest,
  branchPulls,
  runs,
  workflow,
  event,
}) {
  const opened = Date.parse(pullRequest.created_at);
  const onTheBranch = runs.filter(
    (run) =>
      run.path === workflow &&
      run.event === event &&
      run.head_sha === commit &&
      run.head_repo === RELEASE_REPO &&
      run.head_branch === pullRequest.head_ref &&
      (run.pull_requests.length === 0 ||
        run.pull_requests.some(
          (pull) =>
            pull.number === pullRequest.number &&
            pull.base_ref === RELEASE_TARGET_BRANCH,
        )),
  );
  return {
    earlier: onTheBranch.filter((run) => Date.parse(run.created_at) < opened),
    candidates: onTheBranch
      .filter((run) => Date.parse(run.created_at) >= opened)
      .sort(
        (a, b) =>
          Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id,
      )
      .map((run) => ({
        run,
        rivals: rivalsOf(run, pullRequest, branchPulls),
      })),
  };
}

function decidingRun({ pullRequest, workflow, event, jobsOf, ...facts }) {
  const { earlier, candidates } = runsOfPullRequest({
    pullRequest,
    workflow,
    event,
    ...facts,
  });
  const setAside = [];
  for (const { run, rivals } of candidates) {
    const intoProduction = rivals.filter(
      (other) => other.base_ref === RELEASE_TARGET_BRANCH,
    );
    if (intoProduction.length > 0) {
      const other = intoProduction[0];
      return {
        run: null,
        problem: `cannot tell whether ${run.html_url} is a run of pull request #${pullRequest.number} or of #${other.number}, which went into ${RELEASE_TARGET_BRANCH} from the same branch and ${other.closed_at === null ? "is open" : `closed at ${other.closed_at}`}: a run that started before five minutes after that may be its own. Close and reopen #${pullRequest.number} later so that its checks start again, and wait for them`,
      };
    }
    const jobs = jobsOf(run);
    const skipped = requiredIn(workflow, event).filter((required) =>
      jobs.some(
        (job) =>
          job.name === required.check &&
          job.status === "completed" &&
          job.conclusion === "skipped",
      ),
    );
    if (rivals.length > 0 && skipped.length > 0) {
      setAside.push({ rival: rivals[0], check: skipped[0].check });
      continue;
    }
    return { run, jobs };
  }
  const details = [];
  if (earlier.length > 0) {
    details.push(
      `${earlier.length} started before it was opened at ${pullRequest.created_at} and belong to an earlier pull request`,
    );
  }
  if (setAside.length > 0) {
    const { rival, check } = setAside[0];
    details.push(
      `${setAside.length} skipped ${check} and were taken for #${rival.number} into ${rival.base_ref}, from the same branch`,
    );
  }
  return {
    run: null,
    problem: `no ${event} run of ${workflow} belongs to pull request #${pullRequest.number} on this commit${details.length > 0 ? ` (${details.join("; ")})` : ""}`,
  };
}

export function requiredCheckProblems({
  commit,
  pulls,
  branchPulls,
  runs,
  jobsByRun,
  checkRuns,
  attemptsNow = {},
  pullNow,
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
    const decided = decidingRun({
      commit,
      pullRequest,
      branchPulls,
      runs,
      workflow,
      event,
      jobsOf: (run) => jobsByRun[String(run.id)] ?? [],
    });
    if (!decided.run) {
      problems.push(decided.problem);
      continue;
    }
    const { run, jobs } = decided;
    verdict.runs.push({
      workflow,
      event,
      id: run.id,
      attempt: run.run_attempt,
    });
    const attempts = new Set([
      ...jobs.map((job) => job.run_attempt),
      ...(String(run.id) in attemptsNow ? [attemptsNow[String(run.id)]] : []),
    ]);
    attempts.delete(run.run_attempt);
    if (attempts.size > 0) {
      problems.push(
        `${run.html_url} was re-run while its jobs were being read (attempt ${run.run_attempt} in the list of runs, attempt ${[...attempts].sort().join(" and ")} after it). ${READ_AGAIN}`,
      );
    }
    for (const required of requiredIn(workflow, event)) {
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
    const named = checkRuns.filter(
      (row) => row.name === check && row.app_id === ACTIONS_APP_ID,
    );
    if (named.length === 0) {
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

  if (pullNow !== undefined && (!pullNow || !samePull(pullNow, pullRequest))) {
    problems.push(changedProblem(pullRequest, pullNow));
  }

  return { problems, verdict };
}

const PULL_FIELDS =
  "{number, state, created_at, closed_at, head_sha: .head.sha, head_ref: .head.ref, head_repo: .head.repo.full_name, base_ref: .base.ref}";

export function readRequiredChecks({ commit, run = runGh } = {}) {
  if (!FULL_COMMIT.test(String(commit ?? ""))) {
    return { ok: false, reason: "the commit is not a full 40-character sha" };
  }
  try {
    const pulls = readRows(
      run,
      `repos/${RELEASE_REPO}/pulls?state=open&base=${RELEASE_TARGET_BRANCH}&per_page=100`,
      `.[] | ${PULL_FIELDS}`,
      isPull,
    );
    const first = releasePullRequest({ commit, pulls });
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
      `repos/${RELEASE_REPO}/pulls?state=all&head=${owner}:${encodeURIComponent(pullRequest.head_ref)}&per_page=100`,
      `.[] | ${PULL_FIELDS}`,
      isPull,
    );
    const runs = readRows(
      run,
      `repos/${RELEASE_REPO}/actions/runs?head_sha=${commit}&per_page=100`,
      ".workflow_runs[] | {id, path, event, status, conclusion, head_sha, head_branch, run_attempt, created_at, html_url, head_repo: .head_repository.full_name, pull_requests: [.pull_requests[]? | {number, base_ref: .base.ref}]}",
      isRun,
    );
    const jobsByRun = {};
    const decided = [];
    for (const { workflow, event } of requiredRuns()) {
      const found = decidingRun({
        commit,
        pullRequest,
        branchPulls,
        runs,
        workflow,
        event,
        jobsOf: (candidate) => {
          const id = String(candidate.id);
          jobsByRun[id] ??= readRows(
            run,
            `repos/${RELEASE_REPO}/actions/runs/${id}/jobs?filter=latest&per_page=100`,
            ".jobs[] | {name, status, conclusion, html_url, run_attempt}",
            isJob,
          );
          return jobsByRun[id];
        },
      });
      if (found.run) decided.push(found.run);
    }
    const attemptsNow = {};
    for (const found of decided) {
      attemptsNow[String(found.id)] = readOne(
        run,
        `repos/${RELEASE_REPO}/actions/runs/${found.id}`,
        "{id, run_attempt}",
        isRunNow,
      ).run_attempt;
    }
    const checkRuns = readRows(
      run,
      `repos/${RELEASE_REPO}/commits/${commit}/check-runs?filter=latest&per_page=100`,
      ".check_runs[] | {name, status, conclusion, html_url, app: .app.slug, app_id: .app.id}",
      isCheckRun,
    );
    const pullNow = readOne(
      run,
      `repos/${RELEASE_REPO}/pulls/${pullRequest.number}`,
      PULL_FIELDS,
      isPull,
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
        attemptsNow,
        pullNow,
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
    message: `${names} are green on the own runs of pull request #${result.verdict.pullRequest}, with no unfinished, failed or cancelled check of those names from GitHub Actions on the commit`,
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
      `release:production refused: the pull request or its runs changed on ${commit} since the release command read them (then ${first}, now ${now}). ${READ_AGAIN}`,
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

export function parseArguments(argv) {
  const given = {};
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === "--") continue;
    if (!OPTIONS.includes(name)) throw new Error(`unknown argument ${name}`);
    const value = argv[index + 1];
    if (value === undefined || value === "" || value.startsWith("--")) {
      throw new Error(`${name} is given without a value`);
    }
    given[name] = value;
    index += 1;
  }
  if (!FULL_COMMIT.test(String(given["--commit"] ?? ""))) {
    throw new Error("--commit needs a full 40-character sha");
  }
  return {
    commit: given["--commit"],
    writeVerdict: given["--write-verdict"],
    sameAs: given["--same-as"],
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let options = null;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    process.exitCode = 1;
  }
  if (options) {
    try {
      assertRequiredChecksGreen(options);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
