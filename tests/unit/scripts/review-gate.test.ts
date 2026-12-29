import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadWorkflowJobs } from "../helpers/workflow-yaml";

const HEAD = "8501fe53e1a7c0de8501fe53e1a7c0de8501fe53";
const OLD = "714d548846a7c0de714d548846a7c0de714d5488";
const REPO = "Asymmetric-al/core";
const CODEX = "chatgpt-codex-connector[bot]";
const NO_REVIEW = `No finished AI review of ${HEAD}`;

const GH_FROM_FILES = String.raw`#!/usr/bin/env bash
cd "$(dirname "$0")"
echo "$*" >> calls
[ "$(wc -l < calls)" -gt "$(cat outages)" ] || { echo 'HTTP 502' >&2; exit 1; }
while [ $# -gt 0 ]; do
  case $1 in
    graphql) file=threads ;;
    repos/*/pulls/42) file=pull ;;
    repos/*/pulls/42/comments*) file=review-comments ;;
    repos/*/issues/42/comments*) file=comments ;;
    --jq) filter=$2; shift ;;
  esac
  shift
done
exec jq -r "$filter" "$file.json"
`;

const codexState = (status: string, commit = HEAD) =>
  `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify(
    {
      code_review: { commit_sha: commit, has_any_findings: false, status },
      security_review: { commit_sha: HEAD, status: "completed" },
    },
  )} --> <!-- codex-other:v1 {} -->\n| Review | Status | Commit | Review trigger |`;

const completed = codexState("completed");
const failed = codexState("failed");

type Pull = {
  codex?: string;
  login?: string;
  description?: string;
  from?: string;
  threads?: { resolved: boolean; authors: string[] }[];
  outages?: number;
};

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true });
  }
});

function gate(pull: Pull, args = ["42"], extra: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "review-gate-"));
  roots.push(root);

  const files = {
    pull: {
      head: { sha: HEAD, repo: { full_name: pull.from ?? REPO } },
      base: { repo: { full_name: REPO } },
      body: pull.description ?? null,
    },
    comments: [
      { user: { login: pull.login ?? CODEX }, body: pull.codex ?? completed },
    ],
    "review-comments": (pull.threads ?? []).flatMap(({ authors }, thread) =>
      authors.map((type, index) => ({
        id: 100 * thread + index + 1,
        in_reply_to_id: index === 0 ? undefined : 100 * thread + 1,
        user: { type },
        html_url: "https://github.com/thread",
      })),
    ),
    threads: {
      data: {
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: (pull.threads ?? []).map(({ resolved }) => ({
                isResolved: resolved,
                comments: { nodes: [{ url: "https://github.com/thread" }] },
              })),
            },
          },
        },
      },
    },
  };

  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(root, `${name}.json`), JSON.stringify(content));
  }

  writeFileSync(path.join(root, "outages"), String(pull.outages ?? 0));
  writeFileSync(path.join(root, "gh"), GH_FROM_FILES);
  chmodSync(path.join(root, "gh"), 0o755);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI: undefined,
    GH_REPO: undefined,
    GITHUB_EVENT_NAME: undefined,
    GITHUB_REF: undefined,
    PATH: `${root}:${process.env.PATH}`,
    ...extra,
  };

  const child = spawnSync(
    process.execPath,
    ["scripts/verify/review-gate.mjs", ...args],
    { env, encoding: "utf-8" },
  );

  const calls = path.join(root, "calls");

  return {
    status: child.status,
    output: child.stdout + child.stderr,
    asked: existsSync(calls) ? readFileSync(calls, "utf-8") : "",
  };
}

describe("review gate", () => {
  it("is a step of the job that ci-gate needs first", () => {
    const plan = loadWorkflowJobs(".github/workflows/ci.yml")[
      "compilation-plan"
    ];

    expect(plan?.steps?.map(({ run }) => run)).toContain(
      "node scripts/verify/review-gate.mjs",
    );
  });

  it.each<[string, Pull]>([
    ["Codex finished on the head", {}],
    [
      "another agent's review of the head is in the description",
      {
        codex: failed,
        description: `Summary\r\n\r\nReviewed: ${OLD}\r\nReviewed: ${HEAD}\r\nBy: a second agent. Approved.`,
      },
    ],
    [
      "someone replied to a bot's finding",
      { threads: [{ resolved: true, authors: ["Bot", "User", "Bot"] }] },
    ],
    [
      "a person's own thread is resolved",
      { threads: [{ resolved: true, authors: ["User"] }] },
    ],
    ["GitHub fails twice", { outages: 2 }],
  ])("passes when %s", (_case, pull) => {
    const { status, output } = gate(pull);

    expect(status, output).toBe(0);
  });

  it.each<[string, Pull, string]>([
    ["Codex failed", { codex: failed }, NO_REVIEW],
    ["Codex is still running", { codex: codexState("running") }, NO_REVIEW],
    [
      "Codex finished on an older commit",
      { codex: codexState("completed", OLD) },
      NO_REVIEW,
    ],
    [
      "Codex finished on another commit that starts the same",
      { codex: codexState("completed", HEAD.slice(0, 7).padEnd(40, "1")) },
      NO_REVIEW,
    ],
    ["Codex leaves no status", { codex: "Codex Review: done" }, NO_REVIEW],
    ["somebody else posts the Codex status", { login: "stranger" }, NO_REVIEW],
    [
      "the description names an older commit",
      { codex: failed, description: `Reviewed: ${OLD}` },
      NO_REVIEW,
    ],
    [
      "the description says the review is not done",
      { codex: failed, description: `Reviewed: ${HEAD} (pending)` },
      NO_REVIEW,
    ],
    [
      "a fork vouches for itself",
      {
        codex: failed,
        description: `Reviewed: ${HEAD}`,
        from: "stranger/core",
      },
      NO_REVIEW,
    ],
    [
      "a thread is open",
      { threads: [{ resolved: false, authors: ["Bot", "User"] }] },
      "Open review thread: https://github.com/thread",
    ],
    [
      "a bot's finding was resolved without a reply",
      {
        threads: [
          { resolved: true, authors: ["Bot", "User"] },
          { resolved: true, authors: ["Bot", "Bot"] },
        ],
      },
      "Bot finding without a reply: https://github.com/thread",
    ],
    ["GitHub stays down", { outages: 99 }, "HTTP 502"],
  ])("fails when %s", (_case, pull, reason) => {
    const { status, output } = gate(pull);

    expect(output).toContain(reason);
    expect(status).toBe(1);
  });

  it("reads the pull request from the merge queue's branch", () => {
    const { status, output } = gate({ codex: failed }, [], {
      CI: "true",
      GITHUB_EVENT_NAME: "merge_group",
      GITHUB_REF: `refs/heads/gh-readonly-queue/develop/pr-42-${OLD}`,
    });

    expect(output).toContain(`::error::${NO_REVIEW}`);
    expect(status).toBe(1);
  });

  it("fails in the merge queue when the branch names no pull request", () => {
    const { status } = gate({}, [], {
      GITHUB_EVENT_NAME: "merge_group",
      GITHUB_REF: "refs/heads/develop",
    });

    expect(status).toBe(1);
  });

  it.each(["pull_request", "push", "workflow_dispatch"])(
    "does nothing on %s",
    (event) => {
      const { status, asked } = gate({ codex: failed }, [], {
        GITHUB_EVENT_NAME: event,
        GITHUB_REF: "refs/pull/42/merge",
      });

      expect(asked).toBe("");
      expect(status).toBe(0);
    },
  );
});
