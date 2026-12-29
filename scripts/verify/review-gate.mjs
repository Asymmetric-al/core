import { execFileSync } from "node:child_process";

import { invokedDirectly } from "../lib/invoked-directly.mjs";

const REPO = process.env.GH_REPO || "Asymmetric-al/core";
const CODEX_STATE = /<!-- codex-review-state:v1 (\{.*?\}) -->/u;

const THREADS = `query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    reviewThreads(first: 50, after: $endCursor) {
      pageInfo { hasNextPage endCursor }
      nodes { isResolved comments(first: 1) { nodes { url } } }
    }
  } }
}`;

function readWithRetries(...args) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const output = execFileSync("gh", ["api", "--paginate", ...args], {
        encoding: "utf-8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      });

      return output
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    } catch (error) {
      if (attempt === 3) {
        throw error;
      }

      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    }
  }
}

function readPullRequest(number) {
  const [owner, name] = REPO.split("/");

  return {
    ...readWithRetries(
      `repos/${REPO}/pulls/${number}`,
      "--jq",
      '{ head: .head.sha, description: (if .head.repo.full_name == .base.repo.full_name then .body else null end // "") } | tojson',
    )[0],
    codex: readWithRetries(
      `repos/${REPO}/issues/${number}/comments?per_page=100`,
      "--jq",
      '.[] | select(.user.login == "chatgpt-codex-connector[bot]") | .body | tojson',
    ),
    comments: readWithRetries(
      `repos/${REPO}/pulls/${number}/comments?per_page=100`,
      "--jq",
      ".[] | { id, answers: .in_reply_to_id, author: .user.type, url: .html_url } | tojson",
    ),
    openThreads: readWithRetries(
      "graphql",
      "-f",
      `query=${THREADS}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${number}`,
      "--jq",
      ".data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not) | .comments.nodes[0].url | tojson",
    ),
  };
}

function codexFinished(comment, head) {
  const state = CODEX_STATE.exec(comment)?.[1];
  const review = state && JSON.parse(state).code_review;

  return review?.commit_sha === head && review.status === "completed";
}

function problems({ head, description, codex, comments, openThreads }) {
  const reviewed =
    description.split(/\r?\n/u).includes(`Reviewed: ${head}`) ||
    codex.some((comment) => codexFinished(comment, head));

  const answered = new Set(
    comments
      .filter(({ author }) => author === "User")
      .map(({ answers }) => answers),
  );

  return [
    ...(reviewed
      ? []
      : [
          `No finished AI review of ${head}. Comment "@codex review" and wait, or have another agent review this commit and put "Reviewed: ${head}" on a line of its own in the pull request description, with who reviewed it and the result below it.`,
        ]),
    ...openThreads.map((url) => `Open review thread: ${url}`),
    ...comments
      .filter(
        ({ id, answers, author }) =>
          author === "Bot" && !answers && !answered.has(id),
      )
      .map(({ url }) => `Bot finding without a reply: ${url}`),
  ];
}

function main([number]) {
  const { CI, GITHUB_EVENT_NAME: event, GITHUB_REF: ref = "" } = process.env;

  const reviewsMayStillRun = event !== undefined && event !== "merge_group";

  if (number === undefined && reviewsMayStillRun) {
    return 0;
  }

  const pull = number ?? /\/pr-(\d+)-/u.exec(ref)?.[1];

  if (!pull) {
    throw new Error(
      "Usage: node scripts/verify/review-gate.mjs <pull request number>",
    );
  }

  const found = problems(readPullRequest(pull));

  for (const problem of found) {
    console.log(CI ? `::error::${problem}` : problem);
  }

  console.log(
    `#${pull}: ${found.length === 0 ? "reviewed, and every bot finding is answered" : "not ready to merge"}`,
  );

  return found.length === 0 ? 0 : 1;
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
