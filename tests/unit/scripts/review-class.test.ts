import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, it } from "vitest";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
const change = (file: string, before: string, after: string) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "classify-diff-"));
  roots.push(cwd);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Review",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd },
    );
  git("init", "-q");
  mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  writeFileSync(path.join(cwd, file), before);
  git("add", ".");
  git("commit", "-qm", "base");
  writeFileSync(path.join(cwd, file), after);
  git("add", ".");
  git("commit", "-qm", "head");
  return spawnSync(
    process.execPath,
    [
      path.resolve("scripts/ci/review-class.mjs"),
      "--base",
      "HEAD^",
      "--head",
      "HEAD",
    ],
    { cwd, encoding: "utf8" },
  );
};
const workflow = (job: string, content: string) =>
  `name: CI\njobs:\n  ${job}:\n    runs-on: ubuntu-latest\n    steps:\n      - run: ${content}\n`;
it.each([
  ["docs/guide.md", "old", "new", "LIGHT"],
  ["docs/ai/rules/general.md", "old", "new", "HIGH"],
  ["apps/donor/app/page.tsx", "old", "new", "STANDARD"],
  ["tests/e2e/helpers/demo-auth.ts", "old", "new", "HIGH"],
  ["tests/unit/payments.test.ts", "old", "new", "HIGH"],
  [
    "tests/unit/feature.test.ts",
    "old",
    'import { check } from "@asym/auth";',
    "HIGH",
  ],
  [
    "tests/unit/feature.test.ts",
    'import { check } from "@asym/auth";\nexpect(check(row)).toBe(1);',
    'import { check } from "@asym/auth";\nexpect(check(row)).toBe(2);',
    "HIGH",
  ],
  ["scripts/ci/review-class.mjs", "old", "new", "HIGH"],
  [
    ".github/workflows/ci.yml",
    workflow("format", "a"),
    workflow("format", "b"),
    "LIGHT",
  ],
  [
    ".github/workflows/ci.yml",
    workflow("ci-gate", "a"),
    workflow("ci-gate", "b"),
    "HIGH",
  ],
  [
    ".github/workflows/ci.yml",
    "permissions:\n  contents: read\n" + workflow("format", "a"),
    "permissions:\n  contents: write\n" + workflow("format", "a"),
    "HIGH",
  ],
])(
  "classes %s as %s from both revisions",
  (file, oldText, newText, expected) => {
    const result = change(file, oldText, newText);
    expect(result.status).toBe(0);
    expect(result.stdout.split("\n")[0]).toBe(expected);
    expect(result.stdout).toContain(file);
  },
);
