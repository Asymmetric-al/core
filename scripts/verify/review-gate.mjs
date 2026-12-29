import { execFileSync } from "node:child_process";

import { invokedDirectly } from "../lib/invoked-directly.mjs";

const REPO = process.env.GH_REPO || "Asymmetric-al/core";
const CODEX_ROW = /\*\*Code Review\*\*.*\*\*Completed\*\*.*`([\da-f]{7,40})`/u;
const REVIEWED = /^Reviewed: ([\da-f]{40})\b/mu;

const THREADS = `query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    reviewThreads(first: 50, after: $endCursor) {
      pageInfo { hasNextPage endCursor }
      nodes { isResolved comments(first: 100) { nodes { url author { __typename } } } }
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
    threads: readWithRetries(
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
      ".data.repository.pullRequest.reviewThreads.nodes[] | { resolved: .isResolved, url: .comments.nodes[0].url, authors: [.comments.nodes[].author.__typename] } | tojson",
    ),
  };
}

function problems({ head, description, codex, threads }) {
  const commits = [
    REVIEWED.exec(description)?.[1],
    ...codex.map((body) => CODEX_ROW.exec(body)?.[1]),
  ];

  const reviewed = commits.some((commit) => commit && head.startsWith(commit));

  return [
    ...(reviewed
      ? []
      : [
          `No finished AI review of ${head}. Comment "@codex review" and wait, or have another agent review this commit and put the line "Reviewed: ${head}" in the pull request description, with who reviewed it and the result.`,
        ]),
    ...threads
      .filter(({ resolved }) => !resolved)
      .map(({ url }) => `Open review thread: ${url}`),
    ...threads
      .filter(
        ({ resolved, authors }) =>
          resolved &&
          authors[0] === "Bot" &&
          !authors.some((author) => author === "User"),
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
