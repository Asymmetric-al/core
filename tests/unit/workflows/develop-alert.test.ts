import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, assert, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { workflowTriggers } from "../helpers/local-supabase-trigger";
import {
  REPOSITORY,
  allSteps,
  checkoutSteps,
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
read -ra numbers <<< "$(tr -c '0-9\n' ' ' <<< "${"$"}{route%%\?*}")"
number=${"$"}{numbers[0]}
down=$(jq -r .down "$STATE")
case "$down" in
  "$method ${"$"}{route%%\?*}" | "$method ${"$"}{route%%\?*} $(jq -r .status <<< "$query")") echo 'HTTP 502' >&2; exit 1 ;;
esac
change() {
  jq --argjson fields "$fields" --argjson number "${"$"}{number:-0}" "$1 | .writes += 1" "$STATE" > "$STATE.new"
  mv "$STATE.new" "$STATE"
}
case "$method $route" in
  "GET actions/runs/"*"/jobs?"*) answer=$(jq --argjson id "$number" --argjson attempt "${"$"}{numbers[1]}" --argjson page "$page" '{ jobs: [.runs[]
    | select(.id == $id and .run_attempt == $attempt) | .jobs[]][:$page] }' "$STATE") ;;
  "GET actions/runs?"* | "GET actions/workflows/"*"/runs?"*) answer=$(jq --argjson q "$query" --argjson page "$page" --argjson workflow "${"$"}{number:-null}" '{ workflow_runs: [.runs[]
    | select($workflow == null or .workflow_id == $workflow)
    | select(.head_branch == $q.branch and ($q.status == null or .conclusion == $q.status))
    | select(.created_at >= ($q.created | ltrimstr("%3E%3D")))][:$page // 1000] }' "$STATE") ;;
  "POST graphql")
    [ "$(jq '.suites | length' <<< "$fields")" -le 100 ] || { echo 'too many nodes' >&2; exit 1; }
    answer=$(jq --argjson fields "$fields" '.runs as $runs | { data: { nodes: [$fields.suites[] as $id | $runs[]
      | select(.check_suite_node_id == $id) | { id: $id, checkRuns: { totalCount: (.jobs | length) } }] } }' "$STATE") ;;
  "GET issues?"*) answer=$(jq --argjson q "$query" --argjson page "$page" '[.issues[]
    | select(($q.state == "all" or .state == "open") and ($q.creator == null or .creator == ($q.creator | sub("%5B"; "[") | sub("%5D"; "]"))))][:$page]' "$STATE") ;;
  "GET issues/"*"/comments?"*) answer=$(jq --argjson number "$number" --argjson page "$page" '[.issues[]
    | select(.number == $number) | .comments | to_entries[] | { id: ($number * 1000 + .key), user: { login: .value.author }, body: .value.body, created_at: (.value.created_at // (now | todate)) }][:$page]' "$STATE") ;;
  "GET issues/"*"/events?"*) answer=$(jq --argjson number "$number" --argjson page "$page" '[.issues[]
    | select(.number == $number) | .events // [] | .[]][:$page]' "$STATE") ;;
  "POST issues")
    change '.issues = [{ number: ${NEW_ISSUE}, state: "open", creator: "github-actions[bot]", comments: [] } + $fields] + .issues'
    answer='{"number":${NEW_ISSUE}}' ;;
  "POST issues/"*"/comments") change '(now | todate) as $at | (.issues[] | select(.number == $number)) |= (
    .comments += [{ author: "github-actions[bot]", body: $fields.body, created_at: $at }] | .events += [{ event: "mentioned", created_at: $at }])' ;;
  "PATCH issues/comments/"*) change '(.issues[] | select(.number == ($number / 1000 | floor)) | .comments[$number % 1000]) += $fields' ;;
  "PATCH issues/"*) change '(.issues[] | select(.number == $number)) += $fields' ;;
  *) echo "not modelled: $method $url" >&2; exit 1 ;;
esac
[ -z "$filter" ] || jq -rc "$filter" <<< "$answer"
`;

const issueSchema = z.object({
  number: z.number(),
  state: z.enum(["open", "closed"]),
  creator: z.string(),
  title: z.string(),
  body: z.string().nullable(),
  labels: z.array(z.string()).optional(),
  events: z
    .array(z.object({ event: z.string(), created_at: z.string() }))
    .optional(),
  comments: z.array(
    z.object({
      author: z.string(),
      body: z.string(),
      created_at: z.string().optional(),
    }),
  ),
});

const stateSchema = z.object({
  issues: z.array(issueSchema),
  writes: z.number(),
});

type Issue = z.infer<typeof issueSchema>;

type Step = { name: string; conclusion: string | null };

type Job = { name: string; conclusion: string; steps: Step[] };

type WorkflowRun = {
  id: number;
  run_attempt: number;
  check_suite_node_id: string;
  jobs: Job[];
  workflow_id: number;
  path: string;
  name: string;
  event: string;
  head_branch: string;
  head_sha: string;
  conclusion: string;
  created_at: string;
  run_started_at: string;
  html_url: string;
  repository: { full_name: string };
  head_repository: { full_name: string } | null;
};

const failedJob = (name: string, ...steps: string[]): Job => ({
  name,
  conclusion: "failure",
  steps: [
    { name: "Set up job", conclusion: "success" },
    ...steps.map((step) => ({ name: step, conclusion: "failure" })),
    { name: "Upload artifact", conclusion: "skipped" },
  ],
});

const passedJob = (name: string, ...steps: string[]): Job => ({
  name,
  conclusion: "success",
  steps: steps.map((step) => ({ name: step, conclusion: "success" })),
});

const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const failedRun = (
  id: number,
  change: Partial<WorkflowRun> = {},
): WorkflowRun => ({
  id,
  run_attempt: 1,
  check_suite_node_id: `CS_${id}`,
  jobs: [failedJob(`job-${id}`, "Run tests")],
  workflow_id: 7,
  path: ".github/workflows/ci-integration.yml",
  name: "CI Integration",
  event: "push",
  head_branch: "develop",
  head_sha: `sha${id}`,
  conclusion: "failure",
  created_at: minutesAgo(0),
  run_started_at: minutesAgo(0),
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

const BOT = "github-actions[bot]";

const named = (id: number, ...failures: string[]) =>
  [
    `- \`CI Integration\` at sha${id}: https://github.example/runs/${id}`,
    ...failures.map((failure) => `  - ${failure}`),
  ].join("\n");

const literal = (text: string) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

const POSTED_AT: unknown = expect.any(String);
const HIDDEN = "\n\n<!-- develop-alert-failures [^\n]+ -->";

const said = (lines: string[], again: string[] = []) => {
  const listed = `@cobmojo these runs failed on develop:\n\n${lines.join("\n")}`;

  const counted =
    again.length > 0
      ? `\nFailed again in the same step, so nobody was notified again:\n\n${again.join("\n")}`
      : "";

  const body: unknown = expect.stringMatching(
    new RegExp(`^${literal(listed)}${HIDDEN}${literal(counted)}$`),
  );

  return { author: BOT, body, created_at: POSTED_AT };
};

const posted = (...ids: number[]) =>
  said(ids.map((id) => named(id, `\`job-${id}\`: \`Run tests\``)));

const plain = (...ids: number[]) => ({
  author: BOT,
  body: `@cobmojo these runs failed on develop:\n\n${ids.map((id) => named(id)).join("\n")}`,
  created_at: POSTED_AT,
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

const checkoutSchema = z.object({ "sparse-checkout": z.string() });

function alertJob() {
  const jobs = loadWorkflowJobs(WORKFLOW);
  const { alert: job } = jobs;
  assert(job && Object.keys(jobs).length === 1, "one job, alert");
  const steps = allSteps(job);
  const [checkout, ...moreCheckouts] = checkoutSteps(job);
  assert(checkout && moreCheckouts.length === 0, "one checkout");
  const scripts = steps.filter((step) => step.run !== undefined);
  const [step] = scripts;
  assert(step?.run !== undefined && scripts.length === 1, "one run step");

  const { "sparse-checkout": sparse } = checkoutSchema.parse(checkout.with);
  const folders = sparse.trim().split("\n");

  return { job, steps, checkout, sparse, folders, step, script: step.run };
}

let checkedOut: string;

beforeAll(() => {
  checkedOut = mkdtempSync(path.join(tmpdir(), "develop-alert-checkout-"));

  for (const folder of alertJob().folders) {
    cpSync(folder, path.join(checkedOut, folder), { recursive: true });
  }
});

afterAll(() => {
  rmSync(checkedOut, { recursive: true, force: true });
});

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
      cwd: checkedOut,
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
  it("runs every hour, after every landing and one at a time, may read the repository, runs and their jobs, write issues and nothing else", () => {
    const { job, steps, checkout, sparse, folders, step } = alertJob();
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
      contents: "read",
      issues: "write",
    });
    expect(job.env).toBeUndefined();
    expect(steps.map(({ uses }) => uses?.split("@")[0])).toEqual([
      "actions/checkout",
      "actions/setup-node",
      undefined,
    ]);
    expect(checkout.with).toEqual({
      "persist-credentials": false,
      "sparse-checkout": sparse,
    });
    expect(folders).toEqual([".github/workflows", "scripts/ci"]);
    expect(step).toEqual({
      name: "Report new failures in the one issue",
      env: {
        GH_TOKEN: `\${{ github.token }}`,
        GH_REPO: `\${{ github.repository }}`,
      },
      run: "node scripts/ci/develop-alert.mjs",
    });
    expect(steps.indexOf(step)).toBe(steps.length - 1);
  });

  it("still starts when Node.js could not be set up, on the one the runner has", () => {
    const { steps } = alertJob();

    expect(
      steps
        .filter(({ uses }) => uses?.startsWith("actions/setup-node@"))
        .map((step) => step["continue-on-error"]),
    ).toEqual([true]);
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
          comments: [posted(1)],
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
          { ...issue, state: "open", comments: [comment(1), posted(12, 2)] },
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
      issues: [...newer, { comments: [...comments, posted(2)] }],
    });
  });

  it("finds a failure behind more newer runs than GitHub lists", () => {
    const green = Array.from({ length: 1000 }, (_, index) =>
      failedRun(index + 1000, { conclusion: "success" }),
    );

    expect(
      runAlert({ runs: [...green, failedRun(1)], issues: [alertIssue()] }),
    ).toMatchObject({ issues: [{ comments: [posted(1)] }] });
  });

  it("finds the one run that a time limit stopped among hundreds that newer runs replaced", () => {
    const replaced = Array.from({ length: 250 }, (_, index) =>
      failedRun(index + 1000, { conclusion: "cancelled", jobs: [] }),
    );

    const stopped = failedRun(1, { conclusion: "cancelled" });

    expect(
      runAlert({ runs: [...replaced, stopped], issues: [alertIssue()] }),
    ).toMatchObject({ status: 0, issues: [{ comments: [posted(1)] }] });
  });

  it("reports a listed run once more when someone reran it and it failed again", () => {
    const runs = [failedRun(1, { run_attempt: 2 }), failedRun(12)];
    const issue = alertIssue({ state: "closed", comments: [comment(12, 1)] });

    const again = said([
      `- \`CI Integration\` at sha1: https://github.example/runs/1/attempts/2\n  - \`job-1\`: \`Run tests\``,
    ]);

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
      issues: [{ comments: [edited, stranger, posted(2)] }],
    });
  });

  it.each([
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
    ).toMatchObject({ issues: [{ comments: [posted(1)] }] });
  });

  it.each([
    [
      "replaced by a newer one before any job started",
      { conclusion: "cancelled", jobs: [] },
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

  it("reports a run that could not start, which has no job to name", () => {
    const run = failedRun(1, { conclusion: "startup_failure", jobs: [] });

    expect(runAlert({ runs: [run], issues: [alertIssue()] })).toMatchObject({
      status: 0,
      issues: [{ comments: [plain(1)] }],
    });
  });

  it("reports a workflow whatever its name when the issue is new", () => {
    const run = failedRun(1, { name: "Leave none behind" });

    expect(runAlert({ runs: [run], issues: [] }).issues).toMatchObject([
      { number: NEW_ISSUE, comments: [{ author: "github-actions[bot]" }] },
    ]);
  });

  it.each([
    "GET actions/runs failure",
    "GET actions/runs startup_failure",
    "GET actions/runs timed_out",
    "GET actions/runs cancelled",
    "POST graphql",
    "GET issues",
    "GET issues/3900/comments",
  ])("fails and writes nothing when GitHub does not answer %s", (down) => {
    const issues = [alertIssue()];
    const stopped = failedRun(9, { conclusion: "cancelled" });
    const result = runAlert({ runs: [failedRun(1), stopped], issues, down });

    expect(result.status).not.toBe(0);
    expect(result).toMatchObject({ issues, writes: 0 });
  });

  it("fails when GitHub refuses to open the issue, and opens it at the next start", () => {
    const runs = [failedRun(1)];
    const refused = runAlert({ runs, issues: [], down: "POST issues" });

    expect(refused.status).not.toBe(0);
    expect(refused).toMatchObject({ issues: [], writes: 0 });
    expect(runAlert({ runs, issues: refused.issues }).issues).toMatchObject([
      { number: NEW_ISSUE, comments: [posted(1)] },
    ]);
  });
});

const CMS_STEP = "Run Playwright CMS E2E";
const CMS = `\`test-e2e\`: \`${CMS_STEP}\``;
const SHARD_STEP = "Verify AL-2671 program suites, shard 1 (real stack)";
const SHARD = `\`migrate-program-1\`: \`${SHARD_STEP}\``;
const cmsFails = failedJob("test-e2e", CMS_STEP);
const shardFails = failedJob("migrate-program-1", SHARD_STEP);
const smokeGateFails = failedJob("e2e-smoke-gate", "Fail if E2E smoke failed");

const gateFails = failedJob(
  "integration-gate",
  "Fail if integration prerequisites failed",
);

const NEED_USE = /\bneeds\b(?:\.[\w-]+|\['[\w-]+'\])?(?:\.\w+)?/g;
const NEED_RESULT = /^needs(?:\.([\w-]+)|\['([\w-]+)'\])\.result$/;

function judgedIn(text: string) {
  const uses = [...text.matchAll(/\$\{\{.*?\}\}/gs)]
    .flatMap(([expression]) => expression.match(NEED_USE) ?? [])
    .filter((use) => !use.endsWith(".outputs"));

  const judged = uses.map((use) => {
    const [, dotted, quoted] = NEED_RESULT.exec(use) ?? [];
    const need = dotted ?? quoted;
    assert(need, `the alert cannot follow ${use}: write needs.<job>.result`);

    return need;
  });

  return [...new Set(judged)];
}

const closedByAPerson = (issues: Issue[]): Issue[] =>
  issues.map((issue) => ({
    ...issue,
    state: "closed",
    events: [
      { event: "closed", created_at: minutesAgo(9000) },
      { event: "closed", created_at: minutesAgo(5) },
      { event: "mentioned", created_at: minutesAgo(4) },
    ],
    comments: issue.comments.map((posting) => ({
      ...posting,
      created_at: minutesAgo(10),
    })),
  }));

const startedAgo = (minutes: number) => ({
  created_at: minutesAgo(minutes),
  run_started_at: minutesAgo(minutes),
});

const ran = (id: number, minutes: number, ...jobs: Job[]) =>
  failedRun(id, { jobs, ...startedAgo(minutes) });

const greenRun = (id: number, minutes: number, ...jobs: Job[]) => ({
  ...ran(id, minutes, ...jobs),
  conclusion: "success",
});

const more = (failure: string, times: string, id: number) =>
  `- ${failure} in \`CI Integration\`: ${times}, last in https://github.example/runs/${id}`;

function commentsAfter(...starts: Parameters<typeof runAlert>[0]["runs"][]) {
  let issues = [alertIssue()];

  for (const runs of starts) {
    const result = runAlert({ runs, issues });
    expect(result.status).toBe(0);
    ({ issues } = result);
  }

  expect(issues).toMatchObject([{ state: "open" }]);

  return issues[0]?.comments;
}

describe("the alert names what failed (AL-3618)", () => {
  it("names each failed job and step, and leaves out the gates that only report another job", () => {
    const run = ran(1, 9, shardFails, smokeGateFails, cmsFails, gateFails);

    expect(commentsAfter([run])).toEqual([said([named(1, SHARD, CMS)])]);
  });

  it("names a gate when no failed job explains it", () => {
    expect(commentsAfter([ran(1, 9, cmsFails, smokeGateFails)])).toEqual([
      said([named(1, CMS, "`e2e-smoke-gate`: `Fail if E2E smoke failed`")]),
    ]);
  });

  it("recognises every step of every workflow that reads the result of another job", () => {
    const gates = readdirSync(".github/workflows").flatMap((file) => {
      const jobs = loadWorkflowJobs(`.github/workflows/${file}`);
      const apiName = (id: string) => jobs[id]?.name ?? id;

      return Object.entries(jobs).flatMap(([id, job]) => {
        expect(judgedIn(JSON.stringify(job.env ?? {}))).toEqual([]);

        return allSteps(job).flatMap(({ name = "", run = "", env = {} }) =>
          judgedIn([run, ...Object.values(env).map(String)].join("\n")).map(
            (need) => ({
              file,
              gate: apiName(id),
              step: name,
              need: apiName(need),
            }),
          ),
        );
      });
    });

    expect(gates.map(({ gate }) => gate)).toEqual(
      expect.arrayContaining(["ci-gate", "e2e-smoke-gate", "integration-gate"]),
    );

    const runs = gates.map(({ file, gate, step, need }, index) =>
      failedRun(index + 1, {
        path: `.github/workflows/${file}`,
        jobs: [failedJob(need, `Work ${index}`), failedJob(gate, step)],
      }),
    );

    expect(commentsAfter(runs)).toEqual([
      said(
        gates.map(({ need }, index) =>
          named(index + 1, `\`${need}\`: \`Work ${index}\``),
        ),
      ),
    ]);
  });

  it("names a step that runs because another job failed, and then fails itself", () => {
    const step = "Publish unavailable evidence";

    expect(
      allSteps(
        loadWorkflowJobs(".github/workflows/shadscan.yml").publish ?? {},
      ).find(({ name }) => name === step)?.if,
    ).toContain("needs.report.result");

    const run = failedRun(1, {
      path: ".github/workflows/shadscan.yml",
      jobs: [failedJob("report", "Audit"), failedJob("publish", step)],
    });

    expect(commentsAfter([run])).toEqual([
      said([named(1, "`report`: `Audit`", `\`publish\`: \`${step}\``)]),
    ]);
  });

  it("matches a gate to one shard of a matrix", () => {
    const step = "Validate correctness checks and requested compilation";

    const run = failedRun(1, {
      path: ".github/workflows/ci.yml",
      jobs: [
        failedJob("test-unit (2)", "Run unit tests"),
        failedJob("ci-gate", step),
      ],
    });

    expect(commentsAfter([run])).toEqual([
      said([named(1, "`test-unit (2)`: `Run unit tests`")]),
    ]);
  });

  it("says how a job ended when it did not simply fail, and leaves out one that never started", () => {
    const stopped = (name: string, conclusion: string, steps: Step[]): Job => ({
      name,
      conclusion,
      steps,
    });

    const run = failedRun(1, {
      conclusion: "cancelled",
      jobs: [
        stopped("migrate", "cancelled", [
          { name: "Apply migrations", conclusion: "cancelled" },
          { name: "Apply demo seed", conclusion: null },
        ]),
        stopped("smoke", "timed_out", [
          { name: "Start donor app", conclusion: "timed_out" },
        ]),
        stopped("test-e2e", "cancelled", []),
        stopped("instant-nav", "failure", []),
        stopped("migrate-release", "cancelled", [
          { name: "Set up job", conclusion: "success" },
        ]),
        stopped("test-e2e-smoke", "cancelled", [
          { name: "Run Playwright smoke suite", conclusion: "failure" },
          { name: "Show dev server logs on failure", conclusion: "cancelled" },
        ]),
      ],
    });

    expect(commentsAfter([run])).toEqual([
      said([
        named(
          1,
          "`migrate`: `Apply migrations` (cancelled)",
          "`smoke`: `Start donor app` (timed out)",
          "`instant-nav`: no failed step",
          "`migrate-release`: no failed step (cancelled)",
          "`test-e2e-smoke`: `Run Playwright smoke suite`",
          "`test-e2e-smoke`: `Show dev server logs on failure` (cancelled)",
        ),
      ]),
    ]);
  });

  it("shows a name from the API as text, whatever it holds, and still knows it again", () => {
    const hostile =
      "x`\n@everyone --> <img src=x> $(touch pwned) [a](https://evil.example) \u2028é";

    const shown =
      "x' @everyone --> <img src=x> $(touch pwned) [a](https://evil.example) é";

    const job = failedJob(hostile, hostile);

    const first = { ...ran(1, 9, job), name: hostile };
    const second = { ...ran(2, 5, job), name: hostile };
    const comments = commentsAfter([first], [second, first]);

    expect(comments).toEqual([
      said(
        [
          `- \`${shown}\` at sha1: https://github.example/runs/1\n  - \`${shown}\`: \`${shown}\``,
        ],
        [
          `- \`${shown}\`: \`${shown}\` in \`${shown}\`: 1 more time, last in https://github.example/runs/2`,
        ],
      ),
    ]);
    expect(comments?.[0]?.body.match(/<!--.*-->/)?.[0]).not.toMatch(
      /-->.|<img|@/,
    );
  });
});

describe("a failure that keeps coming back notifies once (AL-3618)", () => {
  const first = ran(1, 90, cmsFails);
  const second = ran(2, 80, cmsFails);
  const third = ran(3, 70, cmsFails);

  it("counts a repeat in the comment that reported it, once, and touches nothing else", () => {
    const { issues } = runAlert({ runs: [first], issues: [alertIssue()] });
    const again = runAlert({ runs: [second, first], issues });

    expect(again).toMatchObject({ status: 0, writes: 1 });
    expect(again.issues[0]?.comments).toEqual([
      said([named(1, CMS)], [more(CMS, "1 more time", 2)]),
    ]);

    const runs = [third, second, first];
    const later = runAlert({ runs, issues: again.issues });

    expect(later).toMatchObject({ status: 0, writes: 1 });
    expect(later.issues[0]?.comments).toEqual([
      said([named(1, CMS)], [more(CMS, "2 more times", 3)]),
    ]);
    expect(runAlert({ runs, issues: later.issues })).toEqual({
      status: 0,
      issues: later.issues,
      writes: 0,
    });
  });

  it("names a failure once when it repeats within one start", () => {
    expect(commentsAfter([third, second, first])).toEqual([
      said([named(1, CMS)], [more(CMS, "2 more times", 3)]),
    ]);
  });

  it.each([
    [
      "a new job",
      [ran(3, 70, shardFails, cmsFails)],
      [SHARD, `${CMS} (reported before)`],
    ],
    [
      "a pass",
      [third, greenRun(5, 75, passedJob("test-e2e", CMS_STEP))],
      [CMS],
    ],
  ])(
    "loses no repeat when %s follows it within one start",
    (_, then, failures) => {
      const runs = [ran(4, 60, cmsFails), ...then, second, first];
      const { issues } = runAlert({ runs, issues: [alertIssue()] });

      expect(issues[0]?.comments).toEqual([
        said(
          [named(3, ...failures), named(1, CMS)],
          [more(CMS, "2 more times", 4)],
        ),
      ]);
      expect(runAlert({ runs, issues })).toMatchObject({ writes: 0 });
    },
  );

  it("counts a rerun that fails the same way", () => {
    const rerun = { ...first, run_attempt: 2, ...startedAgo(60) };

    expect(commentsAfter([first], [rerun])).toEqual([
      said([named(1, CMS)], [`${more(CMS, "1 more time", 1)}/attempts/2`]),
    ]);
  });

  it("notifies about a new job beside an old failure, and counts the old one there from then on", () => {
    const both = ran(2, 80, shardFails, smokeGateFails, cmsFails, gateFails);

    expect(commentsAfter([first], [both, first], [third, both, first])).toEqual(
      [
        said([named(1, CMS)]),
        said(
          [named(2, SHARD, `${CMS} (reported before)`)],
          [more(CMS, "1 more time", 3)],
        ),
      ],
    );
  });

  it("notifies about a new step in a job that already failed", () => {
    const tenant = failedJob("test-e2e", "Web Studio tenant (admin app)");

    expect(commentsAfter([first], [ran(2, 80, tenant), first])).toEqual([
      said([named(1, CMS)]),
      said([named(2, "`test-e2e`: `Web Studio tenant (admin app)`")]),
    ]);
  });

  it("notifies about the first real failure of a step that was only cancelled before", () => {
    const cancelled: Job = {
      name: "test-e2e",
      conclusion: "cancelled",
      steps: [{ name: CMS_STEP, conclusion: "cancelled" }],
    };

    const stopped = { ...ran(4, 95, cancelled), conclusion: "cancelled" };

    expect(commentsAfter([stopped], [second, first, stopped])).toEqual([
      said([named(4, `${CMS} (cancelled)`)]),
      said([named(1, CMS)], [more(CMS, "1 more time", 2)]),
    ]);
  });

  it("notifies about the same job and step in another workflow", () => {
    const other = { ...second, name: "CI", workflow_id: 8 };

    expect(commentsAfter([first], [other, first])).toHaveLength(2);
  });

  it.each([
    ["a green run", greenRun(2, 80, passedJob("test-e2e", CMS_STEP))],
    [
      "a run that failed elsewhere",
      ran(2, 80, shardFails, passedJob("test-e2e", CMS_STEP)),
    ],
    [
      "a run where a later step of the job failed",
      ran(2, 80, {
        ...failedJob("test-e2e", "Tenant address"),
        steps: [
          { name: CMS_STEP, conclusion: "success" },
          { name: "Tenant address", conclusion: "failure" },
        ],
      }),
    ],
  ])("notifies again when it passed in between, in %s", (_, passed) => {
    const comments = commentsAfter([first], [third, passed, first]);

    expect(comments?.[0]).toEqual(said([named(1, CMS)]));
    expect(comments).toHaveLength(2);
    expect(comments?.[1]?.body).toContain(`${named(3, CMS)}\n`);
  });

  it("notifies about the next one when the pass between two failures ended after both", () => {
    const passed = greenRun(4, 85, passedJob("test-e2e", CMS_STEP));

    expect(
      commentsAfter([first], [second, first], [third, passed, second, first]),
    ).toEqual([
      said([named(1, CMS)], [more(CMS, "1 more time", 2)]),
      said([named(3, CMS)]),
    ]);
  });

  it("keeps the count of a repeat when the failure also passed and came back before the next start", () => {
    const passed = greenRun(4, 75, passedJob("test-e2e", CMS_STEP));

    expect(commentsAfter([first], [third, passed, second, first])).toEqual([
      said([named(1, CMS)], [more(CMS, "1 more time", 2)]),
      said([named(3, CMS)]),
    ]);
  });

  it("counts a run in both comments when it repeats a failure of each", () => {
    const shard = ran(2, 80, shardFails);
    const both = ran(3, 70, shardFails, cmsFails);

    expect(
      commentsAfter([first], [shard, first], [both, shard, first]),
    ).toEqual([
      said([named(1, CMS)], [more(CMS, "1 more time", 3)]),
      said([named(2, SHARD)], [more(SHARD, "1 more time", 3)]),
    ]);
  });

  it.each([
    ["was skipped", { ...passedJob("test-e2e"), conclusion: "skipped" }],
    [
      "skipped the step",
      {
        ...passedJob("test-e2e"),
        steps: [{ name: CMS_STEP, conclusion: "skipped" }],
      },
    ],
  ])("does not take a green run whose job %s for a pass", (_, job) => {
    expect(
      commentsAfter([first], [third, greenRun(2, 80, job), first]),
    ).toEqual([said([named(1, CMS)], [more(CMS, "1 more time", 3)])]);
  });

  it("counts an older run that ended later", () => {
    expect(
      commentsAfter([first], [third, first], [third, second, first]),
    ).toEqual([said([named(1, CMS)], [more(CMS, "2 more times", 2)])]);
    expect(commentsAfter([second], [second, first])).toEqual([
      said([named(2, CMS)], [more(CMS, "1 more time", 1)]),
    ]);
  });

  it("ignores a pass in another workflow", () => {
    const other = {
      ...ran(2, 80, shardFails, passedJob("test-e2e", CMS_STEP)),
      workflow_id: 8,
    };

    expect(commentsAfter([other, first], [third, other, first])).toEqual([
      said([named(2, SHARD), named(1, CMS)], [more(CMS, "1 more time", 3)]),
    ]);
  });

  it("ignores a pass on another branch, on a pull request, before the first failure and after the last", () => {
    const passed = passedJob("test-e2e", CMS_STEP);

    expect(
      commentsAfter(
        [first],
        [
          third,
          { ...greenRun(4, 80, passed), head_branch: "production" },
          { ...greenRun(5, 80, passed), event: "pull_request" },
          greenRun(6, 95, passed),
          greenRun(7, 60, passed),
          first,
        ],
      ),
    ).toEqual([said([named(1, CMS)], [more(CMS, "1 more time", 3)])]);
  });

  it.each<[string, (closed: Issue[]) => Issue[]]>([
    ["and the issue is still closed", (closed) => closed],
    [
      "and reopened it by hand",
      (closed) => closed.map((issue) => ({ ...issue, state: "open" })),
    ],
    [
      "and the alert reopened it for a run without a named failure",
      (closed) => {
        const run = failedRun(9, { conclusion: "startup_failure", jobs: [] });

        return runAlert({ runs: [run], issues: closed }).issues;
      },
    ],
    [
      "and the comment that reopened it is gone",
      (closed) =>
        runAlert({ runs: [ran(9, 85, shardFails)], issues: closed }).issues.map(
          (issue) => ({ ...issue, comments: issue.comments.slice(0, 1) }),
        ),
    ],
  ])("notifies again after a person closed the issue, %s", (_, then) => {
    const { issues } = runAlert({ runs: [first], issues: [alertIssue()] });
    const before = then(closedByAPerson(issues));
    const after = runAlert({ runs: [second], issues: before });

    expect(after).toMatchObject({ status: 0, issues: [{ state: "open" }] });
    expect(after.issues[0]?.comments).toEqual([
      ...(before[0]?.comments ?? []),
      said([named(2, CMS)]),
    ]);
    expect(
      runAlert({ runs: [third], issues: after.issues }).issues[0]?.comments.at(
        -1,
      ),
    ).toEqual(said([named(2, CMS)], [more(CMS, "1 more time", 3)]));
  });

  it("notifies again once a day about a step that never passes, however often it fails", () => {
    const hours = (id: number, ago: number) => ran(id, ago * 60, cmsFails);
    const day = [hours(3, 10), hours(2, 20), hours(1, 30)];
    const next = [hours(4, 5), ...day];

    expect(commentsAfter(day, next, [hours(5, 1), ...next])).toEqual([
      said([named(1, CMS)], [more(CMS, "2 more times", 3)]),
      said([named(4, CMS)], [more(CMS, "1 more time", 5)]),
    ]);
  });

  it("does not believe a stranger who says that a failure is known", () => {
    const { issues } = runAlert({ runs: [first], issues: [alertIssue()] });

    const copied = issues.map((issue) => ({
      ...issue,
      comments: issue.comments.map(({ body }) => ({
        author: "stranger",
        body,
      })),
    }));

    expect(
      runAlert({ runs: [second], issues: copied }).issues[0]?.comments,
    ).toEqual([copied[0]?.comments[0], said([named(2, CMS)])]);
  });
});

describe("an error in the new part never silences the alert (AL-3618)", () => {
  const first = ran(1, 90, cmsFails);
  const second = ran(2, 80, cmsFails);

  const reported = () =>
    runAlert({ runs: [first], issues: [alertIssue()] }).issues;

  it("reports a run whose jobs cannot be read, as before", () => {
    expect(
      runAlert({
        runs: [second, first],
        issues: reported(),
        down: "GET actions/runs/2/attempts/1/jobs",
      }),
    ).toMatchObject({
      status: 0,
      issues: [{ comments: [said([named(1, CMS)]), plain(2)] }],
    });
  });

  it("notifies when it cannot tell whether the failure passed in between", () => {
    expect(
      runAlert({
        runs: [second, first],
        issues: reported(),
        down: "GET actions/workflows/7/runs",
      }),
    ).toMatchObject({
      status: 0,
      issues: [{ comments: [said([named(1, CMS)]), said([named(2, CMS)])] }],
    });
  });

  it("notifies when the comment cannot be edited", () => {
    expect(
      runAlert({
        runs: [second, first],
        issues: reported(),
        down: "PATCH issues/comments/3900000",
      }),
    ).toMatchObject({
      status: 0,
      issues: [{ comments: [said([named(1, CMS)]), said([named(2, CMS)])] }],
    });
  });

  it.each([
    ["is not JSON", (body: string) => body.replace("{", "")],
    ["lost a field", (body: string) => body.replace('"again"', '"gone"')],
    ["is gone", (body: string) => body.replace(/<!--.*-->/, "")],
    ["lost its date", (body: string) => body.replace('"since"', '"before"')],
    [
      "has a damaged date",
      (body: string) => body.replace(/"since":"2/, '"since":"x'),
    ],
    [
      "has a date far ahead",
      (body: string) => body.replace(/"since":"2/, '"since":"3'),
    ],
  ])("notifies when what a comment remembers %s", (_, damage) => {
    const issues = reported().map((issue) => ({
      ...issue,
      comments: issue.comments.map(({ author, body }) => ({
        author,
        body: damage(body),
      })),
    }));

    expect(runAlert({ runs: [second, first], issues })).toMatchObject({
      status: 0,
      issues: [{ comments: [issues[0]?.comments[0], said([named(2, CMS)])] }],
    });
  });

  it("notifies when it cannot tell whether a person closed the issue", () => {
    expect(
      runAlert({
        runs: [second, first],
        issues: reported(),
        down: "GET issues/3900/events",
      }),
    ).toMatchObject({
      status: 0,
      issues: [{ comments: [said([named(1, CMS)]), said([named(2, CMS)])] }],
    });
  });

  it.each(["POST issues/3900/comments", "PATCH issues/3900"])(
    "fails when GitHub refuses %s, and reports the run at the next start",
    (down) => {
      const issues = closedByAPerson(reported());
      const runs = [second, first];
      const refused = runAlert({ runs, issues, down });

      expect(refused.status).not.toBe(0);
      expect(refused.issues[0]?.comments).toEqual(issues[0]?.comments);

      expect(runAlert({ runs, issues: refused.issues })).toMatchObject({
        status: 0,
        issues: [
          {
            state: "open",
            comments: [said([named(1, CMS)]), said([named(2, CMS)])],
          },
        ],
      });
    },
  );

  it("names the gates too when it cannot read the workflow", () => {
    const run = {
      ...ran(1, 9, shardFails, smokeGateFails),
      path: "dynamic/gone",
    };

    expect(commentsAfter([run])).toEqual([
      said([named(1, SHARD, "`e2e-smoke-gate`: `Fail if E2E smoke failed`")]),
    ]);
  });

  it("starts a new comment when the old one is full, and drops the names when they do not fit", () => {
    const full = reported().map((issue) => ({
      ...issue,
      comments: issue.comments.map(({ author, body }) => ({
        author,
        body: `${"x".repeat(65_000)}\n${body}`,
      })),
    }));

    expect(runAlert({ runs: [second, first], issues: full })).toMatchObject({
      status: 0,
      issues: [{ comments: [full[0]?.comments[0], said([named(2, CMS)])] }],
    });

    const steps = Array.from(
      { length: 400 },
      (_, index) => `${index} ${"y".repeat(190)}`,
    );

    expect(commentsAfter([ran(1, 9, failedJob("huge", ...steps))])).toEqual([
      plain(1),
    ]);
  });
});
