import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import { workflowTriggers } from "../helpers/local-supabase-trigger";
import {
  REPOSITORY,
  allSteps,
  loadWorkflowDocument,
  loadWorkflowJobs,
  runStepShellArgv,
  scriptSpawnEnv,
} from "../helpers/workflow-yaml";

const WORKFLOW = ".github/workflows/develop-alert.yml";
const NEW_ISSUE = 4000;
const MARKER = "<!-- develop-alert -->";

const GH = String.raw`#!/usr/bin/env bash
set -e
shift
method=GET
page=100
fields='{}'
while [ $# -gt 0 ]; do
  case $1 in
    -X) method=$2; shift ;;
    -f?*) set -- "$1" "${"$"}{1#-f}" "${"$"}{@:2}" ;;&
    -f*)
      [ "$method" = GET ] && method=POST
      fields=$(jq --arg key "${"$"}{2%%=*}" --arg value "${"$"}{2#*=}" 'if $key | endswith("[]") then .[$key[:-2]] += [$value] else .[$key] = $value end' <<< "$fields")
      shift ;;
    --jq) filter=$2; shift ;;
    --paginate) page=null ;;
    --silent) ;;
    *) url=$1 ;;
  esac
  shift
done
route=${"$"}{url#repos/${REPOSITORY}/}
query=$(jq -n --arg url "$url" '$url | split("?")[1] // "" | split("&") | map(split("=") | { (.[0]): .[1] }) | add // {}')
number=$(grep -oE '[0-9]+' <<< "${"$"}{route%%\?*}" || true)
down=$(jq -r .down "$STATE")
case "$down" in
  "${"$"}{route%%\?*}" | "${"$"}{route%%\?*} $(jq -r .status <<< "$query")") echo 'HTTP 502' >&2; exit 1 ;;
esac
change() {
  jq --argjson fields "$fields" --argjson number "${"$"}{number:-0}" "$1 | .writes += 1" "$STATE" > "$STATE.new"
  mv "$STATE.new" "$STATE"
}
case "$method $route" in
  "GET actions/runs?"*) answer=$(jq --argjson q "$query" --argjson page "$page" '{ workflow_runs: [.runs[]
    | select(.head_branch == $q.branch and ($q.status == null or .conclusion == $q.status))
    | select(.created_at >= ($q.created | ltrimstr("%3E%3D")))][:$page // 1000] }' "$STATE") ;;
  "POST graphql")
    [ "$(jq '.suites | length' <<< "$fields")" -le 100 ] || { echo 'too many nodes' >&2; exit 1; }
    answer=$(jq --argjson fields "$fields" '.runs as $runs | { data: { nodes: [$fields.suites[] as $id | $runs[]
      | select(.check_suite_node_id == $id) | { id: $id, checkRuns: { totalCount: .jobs } }] } }' "$STATE") ;;
  "GET issues?"*) answer=$(jq --argjson q "$query" --argjson page "$page" '[.issues[]
    | select(($q.state == "all" or .state == "open") and ($q.creator == null or .creator == ($q.creator | sub("%5B"; "[") | sub("%5D"; "]"))))][:$page]' "$STATE") ;;
  "GET issues/"*"/comments?"*) answer=$(jq --argjson number "$number" --argjson page "$page" '[.issues[]
    | select(.number == $number) | .comments[] | { user: { login: .author }, body }][:$page]' "$STATE") ;;
  "POST issues")
    change '.issues = [{ number: ${NEW_ISSUE}, state: "open", creator: "github-actions[bot]", comments: [] } + $fields] + .issues'
    answer='{"number":${NEW_ISSUE}}' ;;
  "POST issues/"*"/comments") change '(.issues[] | select(.number == $number) | .comments) += [{ author: "github-actions[bot]", body: $fields.body }]' ;;
  "PATCH issues/"*) change '(.issues[] | select(.number == $number)) += $fields' ;;
  *) echo "not modelled: $method $url" >&2; exit 1 ;;
esac
[ -z "$filter" ] || jq -r "$filter" <<< "$answer"
`;

const issueSchema = z.object({
  number: z.number(),
  state: z.enum(["open", "closed"]),
  creator: z.string(),
  title: z.string(),
  body: z.string().nullable(),
  labels: z.array(z.string()).optional(),
  comments: z.array(z.object({ author: z.string(), body: z.string() })),
});

const stateSchema = z.object({
  issues: z.array(issueSchema),
  writes: z.number(),
});

type Issue = z.infer<typeof issueSchema>;

type WorkflowRun = {
  id: number;
  run_attempt: number;
  check_suite_node_id: string;
  jobs: number;
  name: string;
  event: string;
  head_branch: string;
  head_sha: string;
  conclusion: string;
  created_at: string;
  html_url: string;
  repository: { full_name: string };
  head_repository: { full_name: string } | null;
};

const failedRun = (
  id: number,
  change: Partial<WorkflowRun> = {},
): WorkflowRun => ({
  id,
  run_attempt: 1,
  check_suite_node_id: `CS_${id}`,
  jobs: 1,
  name: "CI Integration",
  event: "push",
  head_branch: "develop",
  head_sha: `sha${id}`,
  conclusion: "failure",
  created_at: new Date().toISOString(),
  html_url: `https://github.example/runs/${id}`,
  repository: { full_name: REPOSITORY },
  head_repository: { full_name: REPOSITORY },
  ...change,
});

const line = (id: number) =>
  `- CI Integration at sha${id}: https://github.example/runs/${id}`;

const comment = (...ids: number[]) => ({
  author: "github-actions[bot]",
  body: `@cobmojo these runs failed on develop:\n\n${ids.map(line).join("\n")}`,
});

const alertIssue = (change: Partial<Issue> = {}): Issue => ({
  number: 3900,
  state: "open",
  creator: "github-actions[bot]",
  title: "AL-3900: Checks failing on develop",
  body: `${MARKER}\nEach comment lists runs`,
  comments: [],
  ...change,
});

const shadscanIssue = alertIssue({
  number: 2189,
  title: "Shadscan",
  body: "<!-- shadscan-audit -->",
});

function alertJob() {
  const jobs = loadWorkflowJobs(WORKFLOW);
  const { alert: job } = jobs;
  assert(job && Object.keys(jobs).length === 1, "one job, alert");
  const [step, ...others] = allSteps(job);
  assert(step?.run !== undefined && others.length === 0, "one run step");

  return { job, step, script: step.run };
}

function runAlert(state: {
  runs: WorkflowRun[];
  issues: Issue[];
  down?: string;
}) {
  const { job, step, script } = alertJob();
  const [shell, args] = runStepShellArgv(step, job);
  const stub = mkdtempSync(path.join(tmpdir(), "develop-alert-"));
  const stateFile = path.join(stub, "state.json");

  try {
    writeFileSync(path.join(stub, "gh"), GH);
    chmodSync(path.join(stub, "gh"), 0o755);
    writeFileSync(stateFile, JSON.stringify({ ...state, writes: 0 }));

    const { status } = spawnSync(shell, [...args, "-c", script], {
      encoding: "utf-8",
      env: {
        ...scriptSpawnEnv({ GH_TOKEN: "not-a-token", GH_REPO: REPOSITORY }),
        PATH: `${stub}:${process.env.PATH}`,
        STATE: stateFile,
      },
    });

    return {
      status,
      ...stateSchema.parse(JSON.parse(readFileSync(stateFile, "utf-8"))),
    };
  } finally {
    rmSync(stub, { recursive: true, force: true });
  }
}

describe("a failed run on develop reaches a person (AL-3537)", () => {
  it("runs every hour, after every landing and one at a time, may read runs and their jobs, write issues and nothing else, and runs no action or repository code", () => {
    const { job, step } = alertJob();
    const document = loadWorkflowDocument(WORKFLOW);
    expect(workflowTriggers(WORKFLOW)).toEqual({
      schedule: [{ cron: "41 * * * *" }],
      push: { branches: ["develop"] },
      workflow_dispatch: null,
    });
    expect(document.concurrency).toEqual({
      group: "develop-alert",
      "cancel-in-progress": false,
    });
    expect(document.permissions).toEqual({});
    expect(job.permissions).toEqual({
      actions: "read",
      checks: "read",
      issues: "write",
    });
    expect(job.env).toEqual({
      GH_TOKEN: `\${{ github.token }}`,
      GH_REPO: `\${{ github.repository }}`,
    });
    expect(Object.keys(step).sort()).toEqual(["name", "run"]);
    expect(step.run).not.toMatch(/\$\{\{|scripts\/|\bgit\b|\bnode\b|\bbun\b/);
  });

  it("opens one issue on the first failure and names the person, the workflow, the commit and the run, and the next hour finds it again", () => {
    const others = [
      shadscanIssue,
      alertIssue({ number: 1107, body: null }),
      alertIssue({ number: 9, creator: "someone-else" }),
    ];

    const runs = [failedRun(1)];
    const first = runAlert({ runs, issues: others });
    expect(first).toMatchObject({
      status: 0,
      issues: [
        {
          number: NEW_ISSUE,
          state: "open",
          title: `AL-${NEW_ISSUE}: Checks failing on develop`,
          labels: ["type:bug", "complexity:medium"],
          comments: [comment(1)],
        },
        ...others,
      ],
    });
    expect(runAlert({ runs, issues: first.issues })).toEqual({
      status: 0,
      issues: first.issues,
      writes: 0,
    });
  });

  it.each(["open", "closed"] as const)(
    "adds one comment with only the new failures to the %s issue, and leaves it open with its number in the title",
    (state) => {
      const issue = alertIssue({ state, comments: [comment(1)] });
      const untitled = { ...issue, title: "Checks failing on develop" };
      const runs = [failedRun(12), failedRun(2), failedRun(1)];

      expect(
        runAlert({ runs, issues: [shadscanIssue, untitled] }),
      ).toMatchObject({
        status: 0,
        issues: [
          shadscanIssue,
          { ...issue, state: "open", comments: [comment(1), comment(12, 2)] },
        ],
      });
    },
  );

  it("writes nothing when the closed issue already lists every failure", () => {
    const issue = alertIssue({ state: "closed", comments: [comment(2, 1)] });
    const runs = [failedRun(2), failedRun(1)];

    expect(runAlert({ runs, issues: [issue] })).toEqual({
      status: 0,
      issues: [issue],
      writes: 0,
    });
  });

  it("reads past the first hundred runs, issues and comments", () => {
    const hundred = Array.from({ length: 100 }, (_, index) => index + 1000);

    const runs = [
      ...hundred.map((id) => failedRun(id, { conclusion: "success" })),
      failedRun(2),
      failedRun(1),
    ];

    const comments = [...hundred.map((id) => comment(id)), comment(1)];
    const newer = hundred.map((number) => ({ ...shadscanIssue, number }));

    expect(
      runAlert({ runs, issues: [...newer, alertIssue({ comments })] }),
    ).toMatchObject({
      issues: [...newer, { comments: [...comments, comment(2)] }],
    });
  });

  it("finds a failure behind more newer runs than GitHub lists", () => {
    const green = Array.from({ length: 1000 }, (_, index) =>
      failedRun(index + 1000, { conclusion: "success" }),
    );

    expect(
      runAlert({ runs: [...green, failedRun(1)], issues: [alertIssue()] }),
    ).toMatchObject({ issues: [{ comments: [comment(1)] }] });
  });

  it("finds the one run that a time limit stopped among hundreds that newer runs replaced", () => {
    const replaced = Array.from({ length: 250 }, (_, index) =>
      failedRun(index + 1000, { conclusion: "cancelled", jobs: 0 }),
    );

    const stopped = failedRun(1, { conclusion: "cancelled" });

    expect(
      runAlert({ runs: [...replaced, stopped], issues: [alertIssue()] }),
    ).toMatchObject({ status: 0, issues: [{ comments: [comment(1)] }] });
  });

  it("reports a listed run once more when someone reran it and it failed again", () => {
    const runs = [failedRun(1, { run_attempt: 2 }), failedRun(12)];
    const issue = alertIssue({ state: "closed", comments: [comment(12, 1)] });

    const again = {
      author: "github-actions[bot]",
      body: `@cobmojo these runs failed on develop:\n\n${line(1)}/attempts/2`,
    };

    const second = runAlert({ runs, issues: [issue] });

    expect(second).toMatchObject({
      status: 0,
      issues: [{ state: "open", comments: [comment(12, 1), again] }],
    });
    expect(runAlert({ runs, issues: second.issues })).toMatchObject({
      status: 0,
      writes: 0,
    });
  });

  it("knows a failure from an edited comment of its own, and trusts nobody else's", () => {
    const edited = { ...comment(1), body: `seen\r\n${line(1)}\r\n` };
    const stranger = { ...comment(2), author: "stranger" };
    const issue = alertIssue({ comments: [edited, stranger] });

    expect(
      runAlert({ runs: [failedRun(2), failedRun(1)], issues: [issue] }),
    ).toMatchObject({
      issues: [{ comments: [edited, stranger, comment(2)] }],
    });
  });

  it.each([
    ["could not start", { conclusion: "startup_failure" }],
    ["ran out of time", { conclusion: "timed_out" }],
    [
      "GitHub calls cancelled because a job reached its time limit",
      { conclusion: "cancelled" },
    ],
    ["was scheduled", { event: "schedule" }],
    ["was started by hand", { event: "workflow_dispatch" }],
    [
      "failed three days ago, before a quiet weekend",
      { created_at: new Date(Date.now() - 3 * 86_400_000).toISOString() },
    ],
  ])("reports a run that %s", (_, change) => {
    expect(
      runAlert({ runs: [failedRun(1, change)], issues: [alertIssue()] }),
    ).toMatchObject({ issues: [{ comments: [comment(1)] }] });
  });

  it.each([
    [
      "replaced by a newer one before any job started",
      { conclusion: "cancelled", jobs: 0 },
    ],
    ["green", { conclusion: "success" }],
    ["on a pull request from develop", { event: "pull_request" }],
    ["on a pull request's target", { event: "pull_request_target" }],
    ["a Dependabot update", { event: "dynamic" }],
    ["from a fork", { head_repository: { full_name: "stranger/core" } }],
    ["from a deleted fork", { head_repository: null }],
    ["on another branch", { head_branch: "production" }],
    ["days old", { created_at: "2026-01-01T00:00:00Z" }],
  ])("says nothing about a run that is %s", (_, change) => {
    expect(runAlert({ runs: [failedRun(1, change)], issues: [] })).toEqual({
      status: 0,
      issues: [],
      writes: 0,
    });
  });

  it("reports a workflow whatever its name when the issue is new", () => {
    const run = failedRun(1, { name: "Leave none behind" });

    expect(runAlert({ runs: [run], issues: [] }).issues).toMatchObject([
      { number: NEW_ISSUE, comments: [{ author: "github-actions[bot]" }] },
    ]);
  });

  it.each([
    "actions/runs failure",
    "actions/runs startup_failure",
    "actions/runs timed_out",
    "actions/runs cancelled",
    "graphql",
    "issues",
    "issues/3900/comments",
  ])("fails and writes nothing when GitHub does not answer %s", (down) => {
    const issues = [alertIssue()];
    const stopped = failedRun(9, { conclusion: "cancelled" });
    const result = runAlert({ runs: [failedRun(1), stopped], issues, down });

    expect(result.status).not.toBe(0);
    expect(result).toMatchObject({ issues, writes: 0 });
  });
});
