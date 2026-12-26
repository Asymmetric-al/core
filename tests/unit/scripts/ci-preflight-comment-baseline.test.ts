import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import { readCompilationChanges } from "../../../scripts/verify/ci-build-policy.mjs";
import { getFastStages } from "../../../scripts/verify/ci-preflight.mjs";

const baseline = "tooling/eslint-config/comment-baseline.json";
const source = "apps/donor/view.tsx";
let root: string;

function git(...args: string[]) {
  execFileSync("git", args, { cwd: root });
}

function write(file: string, text: string) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

function commit(message: string) {
  git("add", "-A");
  git("commit", "-q", "-m", message);
}

function counts(count: unknown, other = 2) {
  return `${JSON.stringify({ [source]: count, "other.ts": other }, null, 2)}\n`;
}

function setCount(count: number) {
  write(source, `${"// kept\n".repeat(count)}export const view = 1;\n`);
  write(baseline, counts(count));
}

function stage(id: string) {
  const options = { cwd: root, includeWorkingTree: true };
  const changedFiles = readCompilationChanges(options);

  return getFastStages({ changedFiles, root }).find((item) => item.id === id);
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "preflight-comments-"));
  git("init", "-q", "-b", "feature");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  write("other.ts", "// old\n// old\nexport const other = 1;\n");
  setCount(11);
  commit("base");
  git("update-ref", "refs/remotes/origin/develop", "HEAD");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("keeps every scoped lint pass and formats the baseline when a changed file's allowance falls", () => {
  git("switch", "-q", "-c", "upstream");
  setCount(3);
  commit("develop lowers the same file further");
  git("update-ref", "refs/remotes/origin/develop", "HEAD");
  git("switch", "-q", "feature");
  setCount(6);
  commit("lower the allowance");
  write("working.ts", "export const working = 1;\n");

  const files = [`./${source}`, "./working.ts"];
  expect(stage("lint")?.runs?.map((run) => run.args)).toEqual([
    ["run", "lint:fast", "--typed", ...files],
    ["tooling/quality/eslint-bridge.mjs", "residual-files", ...files],
    [
      "run",
      "turbo",
      "run",
      "lint:query",
      "--affected",
      "--concurrency=1",
      "--continue=always",
    ],
    ["run", "lint:ui", "apps/donor"],
  ]);
  expect(stage("format")?.runs?.[0]?.args).toContain(`./${baseline}`);
});

const fullLint = { id: "lint", script: "lint" };

test("requires positive integer decreases on existing checked paths and unambiguous generated data", () => {
  setCount(6);

  for (const text of [
    counts(12),
    counts(6, 1),
    counts(6, 3),
    counts(0),
    counts(1.5),
    counts("6"),
    counts(null),
    counts(undefined),
    counts(6).replace("other.ts", "renamed.ts"),
    counts(6).replace("{", `{\n  "${source}": 12,`),
    "{",
  ]) {
    write(baseline, text);
    commit("change the baseline");
    expect(stage("lint"), text).toEqual(fullLint);
  }
});

test("a working copy cannot mask an increase in the push or relax a committed reduction", () => {
  setCount(12);
  commit("increase in HEAD");
  write(baseline, counts(6));
  expect(stage("lint")).toEqual(fullLint);
  setCount(6);
  commit("reduction in HEAD");
  write(baseline, counts(7));
  expect(stage("lint")).toEqual(fullLint);
  git("add", baseline);
  write(baseline, counts(6));
  expect(stage("lint")).toEqual(fullLint);
});

test("an untracked copy cannot put a removed source back in the push", () => {
  setCount(6);
  git("mv", source, "moved.tsx");
  commit("move the source");
  setCount(6);
  expect(stage("lint")).toEqual(fullLint);
});

test("uses full lint without a usable base or with an invalid base record", () => {
  write(baseline, counts("11"));
  commit("invalid base");
  git("update-ref", "refs/remotes/origin/develop", "HEAD");
  setCount(6);
  commit("lower the allowance");
  expect(stage("lint")).toEqual(fullLint);
  git("update-ref", "-d", "refs/remotes/origin/develop");
  expect(stage("lint")).toEqual(fullLint);
});

test("keeps full lint for missing, moved or unchecked files and other broad triggers", () => {
  setCount(6);
  commit("lower the allowance");
  write("tooling/eslint-config/no-comments.mjs", "export const rule = 1;\n");
  expect(stage("lint")).toEqual(fullLint);
  write(".gitignore", "build/\n");
  expect(stage("lint")?.runs).toEqual([
    { args: ["run", "verify:eslint"] },
    { args: ["run", "lint"] },
  ]);
  rmSync(path.join(root, ".gitignore"));
  rmSync(path.join(root, "tooling/eslint-config/no-comments.mjs"));
  renameSync(path.join(root, source), path.join(root, "moved.tsx"));
  expect(stage("lint")).toEqual(fullLint);
  renameSync(path.join(root, "moved.tsx"), path.join(root, source));
  git("mv", baseline, "moved.json");
  expect(stage("lint")).toEqual(fullLint);
});
