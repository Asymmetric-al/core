import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const BOT = "github-actions[bot]";
const HEADER = "@cobmojo these runs failed on develop:";
const ISSUE_MARKER = "<!-- develop-alert -->";
const ISSUE_BODY = `${ISSUE_MARKER}\nEach comment lists runs that failed on develop. A failure that comes back without a pass in between is counted in the comment that reported it. Close this issue when develop is green. The next failure reopens it.`;
const MEMORY = /^<!-- develop-alert-failures (?<json>.+) -->\r?$/mu;
const RUN_PATH = /\/runs\/\d+(?:\/attempts\/\d+)?/gu;
const NEEDED_RESULT = /needs(?:\.([\w-]+)|\['([\w-]+)'\])\.result/gu;
const FINE = new Set(["success", "skipped", "neutral", null]);
const BODY_LIMIT = 65_000;
const NAME_LIMIT = 200;
const REPO = `repos/${process.env.GH_REPO}`;

const SINCE = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);

const RUNS = String.raw`.workflow_runs[]
  | select(.event | IN("push", "schedule", "workflow_dispatch"))
  | select(.head_repository.full_name == .repository.full_name)
  | {
      attempt: .run_attempt, conclusion, file: .path, id, sha: .head_sha,
      startedAt: .run_started_at, suite: .check_suite_node_id,
      url: (.html_url + if .run_attempt > 1 then "/attempts/\(.run_attempt)" else "" end),
      workflow: .name, workflowId: .workflow_id
    }`;

const STARTED_SUITES =
  "query($suites: [ID!]!) { nodes(ids: $suites) { ... on CheckSuite { id checkRuns { totalCount } } } }";

function gh(...args) {
  return execFileSync("gh", ["api", ...args], {
    encoding: "utf-8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
}

function readAll(route, filter) {
  return gh("--paginate", `${REPO}/${route}`, "--jq", filter)
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function orElse(fallback, problem, read) {
  try {
    return read();
  } catch {
    console.log(`::warning::${problem}`);

    return fallback;
  }
}

function remember(read) {
  const answers = new Map();

  return (key, ...rest) => {
    if (!answers.has(key)) {
      answers.set(key, read(key, ...rest));
    }

    return answers.get(key);
  };
}

function readRuns(source, status) {
  return readAll(
    `${source}/runs?branch=develop&created=%3E%3D${SINCE}&status=${status}&per_page=100`,
    RUNS,
  );
}

function withStartedJob(runs) {
  const started = new Set();

  for (let index = 0; index < runs.length; index += 100) {
    const suites = runs
      .slice(index, index + 100)
      .flatMap(({ suite }) => ["-f", `suites[]=${suite}`]);

    const ids = gh(
      "graphql",
      "-f",
      `query=${STARTED_SUITES}`,
      ...suites,
      "--jq",
      ".data.nodes[] | select(.checkRuns.totalCount > 0) | .id",
    );

    for (const id of ids.split("\n")) {
      started.add(id);
    }
  }

  return runs.filter(({ suite }) => started.has(suite));
}

const jobsByUrl = remember((_url, { id, attempt }) =>
  readAll(
    `actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`,
    ".jobs[] | { name, conclusion, steps: [.steps[]? | { name, conclusion }] }",
  ),
);

const jobsOf = (run) => jobsByUrl(run.url, run);

const greenRuns = remember((workflowId) =>
  readRuns(`actions/workflows/${workflowId}`, "success"),
);

const byStart = (a, b) =>
  Number(a.startedAt > b.startedAt) - Number(a.startedAt < b.startedAt);

const isBad = ({ conclusion }) => !FINE.has(conclusion);
const stepKey = (job, step) => JSON.stringify([job, step]);
const jobId = (name) => name.replace(/ \(.*$/u, "").split(" / ")[0];

const judgedJobs = remember((file) => {
  const judged = new Map();
  const source = path.join(".github/workflows", path.basename(file));
  let job;
  let step;

  for (const line of readFileSync(source, "utf-8").split("\n")) {
    const nextJob = /^ {2}([\w-]+):/u.exec(line);

    if (nextJob) {
      [, job] = nextJob;
    }

    if (nextJob || /^ {6}- /u.test(line)) {
      step = undefined;
    }

    step = /^ {6}[- ] name: (.+)$/u.exec(line)?.[1] ?? step;

    if (/^\s+(?:- )?if:/u.test(line)) {
      continue;
    }

    for (const [, plain, quoted] of line.matchAll(NEEDED_RESULT)) {
      const key = stepKey(job, step);
      judged.set(key, [...(judged.get(key) ?? []), plain ?? quoted]);
    }
  }

  return judged;
});

function failuresOf(run) {
  const jobs = jobsOf(run).filter(isBad);
  const badIds = new Set(jobs.map(({ name }) => jobId(name)));

  const judged = orElse(
    new Map(),
    `Could not read the workflow of ${run.url}, so its gates are named too.`,
    () => judgedJobs(run.file),
  );

  const onlyReports = (job, steps) =>
    steps.length > 0 &&
    steps.every(({ name }) =>
      judged.get(stepKey(job.name, name))?.some((id) => badIds.has(id)),
    );

  return jobs.flatMap((job) => {
    const steps = job.steps.filter(isBad);
    const neverStarted = steps.length === 0 && job.conclusion === "cancelled";

    if (neverStarted || onlyReports(job, steps)) {
      return [];
    }

    return (steps.length > 0 ? steps : [{ name: null }]).map(({ name }) => ({
      workflow: run.workflow,
      job: job.name,
      step: name,
      conclusion: job.conclusion,
    }));
  });
}

function passedIn(run, { job, step }) {
  const jobs = jobsOf(run).filter(({ name }) => name === job);

  const results =
    step === null
      ? jobs
      : jobs.flatMap(({ steps }) => steps.filter(({ name }) => name === step));

  return results.some(({ conclusion }) => conclusion === "success");
}

const failureKey = ({ workflow, job, step }) =>
  JSON.stringify([workflow, job, step]);

function readComment({ id, body }) {
  const memory = MEMORY.exec(body);

  if (!memory) {
    return { id, failures: [] };
  }

  const { reopened, failures } = JSON.parse(memory.groups.json);

  return {
    id,
    head: body.slice(0, memory.index).trimEnd(),
    reopened,
    failures: failures.map(({ again, ...failure }) => ({
      ...failure,
      again: [...again],
    })),
    repeats: new Map(),
  };
}

function inCode(text) {
  const flat = String(text)
    .replaceAll(/[\s\p{C}]+/gu, " ")
    .replaceAll("`", "'")
    .trim();

  return `\`${flat.slice(0, NAME_LIMIT) || "unnamed"}\``;
}

const nameOf = ({ job, step }) =>
  `${inCode(job)}: ${step === null ? "no failed step" : inCode(step)}`;

function runLine({ workflow, sha, url }) {
  return `- ${inCode(workflow)} at ${sha}: ${url}`;
}

function failureLine(failure) {
  const ending =
    failure.conclusion === "failure"
      ? ""
      : ` (${failure.conclusion.replaceAll("_", " ")})`;

  return `  - ${nameOf(failure)}${ending}${failure.known ? " (reported before)" : ""}`;
}

function againLine(failure) {
  const { length } = failure.again;

  return `- ${nameOf(failure)} in ${inCode(failure.workflow)}: ${length} more ${length === 1 ? "time" : "times"}, last in ${failure.again.at(-1)}`;
}

function bodyOf({ head, reopened, failures }) {
  if (failures.length === 0) {
    return head;
  }

  const memory = JSON.stringify({ reopened, failures }).replaceAll(
    /[^\u0020-\u007E]|[<>@]/g,
    (unit) => `\\u${unit.codePointAt(0).toString(16).padStart(4, "0")}`,
  );

  const again = failures.filter((failure) => failure.again.length > 0);

  return [
    `${head}\n\n<!-- develop-alert-failures ${memory} -->`,
    ...(again.length > 0
      ? [
          "Failed again the same way, so nobody was notified again:\n",
          ...again.map(againLine),
        ]
      : []),
  ].join("\n");
}

function findIssue() {
  const [found] = readAll(
    "issues?creator=github-actions%5Bbot%5D&state=all&per_page=100",
    `.[] | select(.body // "" | contains("${ISSUE_MARKER}")) | { number, state }`,
  );

  if (found) {
    return found;
  }

  const number = gh(
    `${REPO}/issues`,
    "-f",
    "title=Checks failing on develop",
    "-f",
    `body=${ISSUE_BODY}`,
    "-f",
    "labels[]=type:bug",
    "-f",
    "labels[]=complexity:medium",
    "--jq",
    ".number",
  ).trim();

  return { number, state: "open" };
}

function recall(comments) {
  const known = new Map();

  for (const comment of comments) {
    const { reopened, failures, ...rest } = orElse(
      { failures: [] },
      `Could not read what comment ${comment.id} remembers.`,
      () => readComment(comment),
    );

    if (reopened) {
      known.clear();
    }

    const home = { ...rest, reopened, failures };

    for (const failure of failures) {
      known.set(failureKey(failure), { comment: home, failure });
    }
  }

  return known;
}

function passedBetween(failure, { since, again }, run, failed) {
  return [...greenRuns(run.workflowId), ...failed]
    .filter(
      (other) =>
        other.workflowId === run.workflowId &&
        other.startedAt > since &&
        other.startedAt < run.startedAt &&
        !again.includes(other.url),
    )
    .toSorted((a, b) => byStart(b, a))
    .some((other) => passedIn(other, failure));
}

function stillFailing(failure, run, { known, failed }) {
  const entry = known.get(failureKey(failure));

  if (!entry || !(entry.failure.last >= SINCE)) {
    return null;
  }

  return passedBetween(failure, entry.failure, run, failed) ? null : entry;
}

function report(run, failures, { known, fresh }) {
  fresh.runs.set(run, failures);

  for (const { workflow, job, step } of failures) {
    const { startedAt: since } = run;
    const key = failureKey({ workflow, job, step });
    const { again = [] } = fresh.failures.get(key) ?? {};
    const failure = { workflow, job, step, since, last: since, again };
    fresh.failures.set(key, failure);
    known.set(key, { comment: fresh, failure });
  }
}

function count(run, failures, { comment, failure }) {
  comment.repeats.set(run, failures);

  if (run.startedAt < failure.last) {
    failure.again.unshift(run.url);
  } else {
    failure.again.push(run.url);
    failure.last = run.startedAt;
  }
}

function sortOut(run, state) {
  const failures = orElse(
    [],
    `Could not read the jobs of ${run.url}, so it is reported without them.`,
    () => failuresOf(run),
  );

  const entries = failures.map((failure) =>
    orElse(
      null,
      `Could not tell whether a failure of ${run.url} passed before, so it counts as new.`,
      () => stillFailing(failure, run, state),
    ),
  );

  if (failures.length === 0 || entries.includes(null)) {
    const marked = failures.map((failure, index) => ({
      ...failure,
      known: entries[index] !== null,
    }));

    report(run, marked, state);

    return;
  }

  for (const entry of entries) {
    count(run, failures, entry);
    state.counted.add(entry.comment);
  }
}

function edit(comment) {
  const body = bodyOf(comment);

  if (body.length > BODY_LIMIT) {
    return false;
  }

  gh(
    "-X",
    "PATCH",
    `${REPO}/issues/comments/${comment.id}`,
    "-f",
    `body=${body}`,
    "--silent",
  );

  return true;
}

function newComment(runs, fresh, reopened) {
  const withoutNames = [HEADER, "", ...runs.map(runLine)].join("\n");

  const lines = runs.flatMap((run) => [
    runLine(run),
    ...fresh.runs.get(run).map(failureLine),
  ]);

  const withNames = bodyOf({
    head: [HEADER, "", ...lines].join("\n"),
    reopened,
    failures: [...fresh.failures.values()],
  });

  return withNames.length > BODY_LIMIT ? withoutNames : withNames;
}

function reportNewFailures(failed) {
  const issue = findIssue();
  const reopened = issue.state === "closed";

  const comments = readAll(
    `issues/${issue.number}/comments?per_page=100`,
    `.[] | select(.user.login == "${BOT}") | { id, body }`,
  );

  const listed = new Set(
    comments.flatMap(({ body }) => body.match(RUN_PATH) ?? []),
  );

  const fresh = { runs: new Map(), failures: new Map(), repeats: new Map() };
  const known = recall(reopened ? [] : comments);
  const state = { counted: new Set(), failed, fresh, known };

  for (const run of failed.toSorted(byStart)) {
    const [runPath] = run.url.match(RUN_PATH);

    if (!listed.has(runPath)) {
      listed.add(runPath);
      sortOut(run, state);
    }
  }

  state.counted.delete(fresh);

  for (const comment of state.counted) {
    const edited = orElse(
      false,
      `Could not edit comment ${comment.id}, so its repeats are reported as new.`,
      () => edit(comment),
    );

    if (!edited) {
      for (const [run, failures] of comment.repeats) {
        report(run, failures, state);
      }
    }
  }

  const runs = failed.filter((run) => fresh.runs.has(run));

  if (runs.length === 0) {
    return;
  }

  gh(
    `${REPO}/issues/${issue.number}/comments`,
    "-f",
    `body=${newComment(runs, fresh, reopened)}`,
    "--silent",
  );
  gh(
    "-X",
    "PATCH",
    `${REPO}/issues/${issue.number}`,
    "-f",
    "state=open",
    "-f",
    `title=AL-${issue.number}: Checks failing on develop`,
    "--silent",
  );
}

const failed = [
  ...["failure", "startup_failure", "timed_out"].flatMap((status) =>
    readRuns("actions", status),
  ),
  ...withStartedJob(readRuns("actions", "cancelled")),
];

if (failed.length > 0) {
  reportNewFailures(failed);
}
