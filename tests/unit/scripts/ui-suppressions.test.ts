import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { runUiSuppressions } from "../../../scripts/verify/ui-suppressions.mjs";
import {
  evaluateExpression,
  parseExpression,
} from "../helpers/github-expression";
import type { ExprValue } from "../helpers/github-expression";
import { loadWorkflowJobs } from "../helpers/workflow-yaml";

const ledger = "tooling/eslint-config/suppressions.json";
const legacy = "apps/donor/legacy.tsx";
const fresh = "apps/donor/other.tsx";
const rule = "shadcn/no-raw-colors";
const directories: string[] = [];

function git(root: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=UI test",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.autocrlf=false",
      ...args,
    ],
    { cwd: root, encoding: "utf-8" },
  ).trim();
}

function write(root: string, file: string, text: string) {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function allowance(count: number) {
  return { [rule]: { count } };
}

function repository() {
  const root = mkdtempSync(path.join(tmpdir(), "ui-ledger-"));
  directories.push(root);
  git(root, "init", "--quiet", "--initial-branch=develop");
  write(root, legacy, 'export const oldColor = "bg-zinc-500";\n');
  write(root, fresh, 'export const newColor = "bg-background";\n');
  write(root, ledger, JSON.stringify({ [legacy]: allowance(2) }));
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message=base");

  return root;
}

function check(root: string, sha = git(root, "rev-parse", "HEAD")) {
  const messages: string[] = [];

  const record = (line: string) => {
    messages.push(line);
  };

  const status = runUiSuppressions({
    root,
    args: ["--require-base"],
    env: { QUALITY_RATCHET_BASE_SHA: sha },
    log: record,
    error: record,
  });

  return { status, output: messages.join("\n") };
}

afterEach(() => {
  for (const root of directories.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("UI suppression ledger", () => {
  it.each([2, 1, 0])("accepts an existing path with %i findings", (count) => {
    const root = repository();
    write(
      root,
      ledger,
      JSON.stringify(count ? { [legacy]: allowance(count) } : {}),
    );
    expect(check(root).status).toBe(0);
  });

  it.each([
    [
      "new file",
      fresh,
      rule,
      { [legacy]: allowance(2), [fresh]: allowance(1) },
    ],
    ["increase", legacy, rule, { [legacy]: allowance(3) }],
    ["transfer", fresh, rule, { [fresh]: allowance(2) }],
    [
      "new rule",
      legacy,
      "shadcn/no-restyle",
      { [legacy]: { "shadcn/no-restyle": { count: 2 } } },
    ],
  ] as const)("rejects %s even after a commit", (_, file, name, changed) => {
    const root = repository();
    const base = git(root, "rev-parse", "HEAD");
    write(root, ledger, JSON.stringify(changed));
    git(root, "commit", "--quiet", "--all", "--message=growth");
    git(root, "update-ref", "refs/remotes/origin/develop", "HEAD");

    const result = check(root, base);
    expect(result.status).toBe(1);
    expect(result.output).toContain(file);
    expect(result.output).toContain(name);
  });

  it("accepts an exact rename without duplicating or enlarging the allowance", () => {
    const root = repository();
    const moved = "apps/donor/moved.tsx";
    git(root, "mv", legacy, moved);
    write(root, ledger, JSON.stringify({ [moved]: allowance(2) }));
    expect(check(root).status).toBe(0);
    write(root, ledger, JSON.stringify({ [moved]: allowance(3) }));
    expect(check(root).status).toBe(1);
    write(
      root,
      ledger,
      JSON.stringify({ [legacy]: allowance(2), [moved]: allowance(2) }),
    );
    expect(check(root).status).toBe(1);
  });

  it("rejects a copy and a rewritten file masquerading as a rename", () => {
    const root = repository();
    const copy = "apps/donor/copy.tsx";
    write(root, copy, 'export const oldColor = "bg-zinc-500";\n');
    git(root, "add", copy);
    write(root, ledger, JSON.stringify({ [copy]: allowance(2) }));
    expect(check(root).status).toBe(1);
    git(root, "rm", legacy);
    write(root, copy, 'export const newColor = "text-red-500";\n');
    expect(check(root).status).toBe(1);
  });

  it("rejects a stale file", () => {
    const root = repository();
    rmSync(path.join(root, legacy));
    expect(check(root).status).toBe(1);
  });

  it("rejects invalid input and a missing comparison", () => {
    const root = repository();
    expect(() => check(root, "")).toThrow(/origin\/develop/);
    expect(() => check(root, "missing-base")).toThrow(/missing-base/);
    expect(() => check(root, "1".repeat(40))).toThrow(/not in this checkout/);
    write(root, ledger, JSON.stringify({ [legacy]: allowance(-1) }));
    expect(() => check(root)).toThrow(/Invalid/);
  });
});

describe("required comparisons use the event commit", () => {
  it.each([
    "bun run verify:comments -- --require-base",
    "bun run verify:ui-suppressions",
  ])("pins %s to the event and fails closed", (command) => {
    const job = loadWorkflowJobs(".github/workflows/ci.yml").lint;
    const checkStep = job?.steps?.find((step) => step.run === command);
    expect(checkStep).toBeDefined();
    expect(checkStep?.if).toBeUndefined();

    const expression = parseExpression(
      z.string().parse(checkStep?.env?.QUALITY_RATCHET_BASE_SHA),
    );

    const evaluate = (eventName: string, event: ExprValue) =>
      evaluateExpression(expression, {
        contexts: { github: { event_name: eventName, event } },
      });

    expect(
      evaluate("pull_request", { pull_request: { base: { sha: "pr" } } }),
    ).toBe("pr");
    expect(
      evaluate("merge_group", { merge_group: { base_sha: "queue" } }),
    ).toBe("queue");
    expect(evaluate("push", { before: "before" })).toBe("before");
    expect(
      evaluate("pull_request", { pull_request: { base: { sha: null } } }),
    ).toBe("missing-base");
    expect(evaluate("merge_group", { merge_group: { base_sha: null } })).toBe(
      "missing-base",
    );
    expect(evaluate("push", { before: null })).toBe("missing-base");
    expect(evaluate("workflow_dispatch", {})).toBe("");
  });
});
