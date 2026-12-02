import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, it } from "vitest";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

it("reports each failed test and collection failure, with its file rerun, and preserves Vitest's exit status", () => {
  const root = mkdtempSync(path.join(tmpdir(), "core-summary-"));
  roots.push(root);
  mkdirSync(path.join(root, "tests/unit"), { recursive: true });
  mkdirSync(path.join(root, "tests/setup"), { recursive: true });
  writeFileSync(path.join(root, "tests/setup/unit-env.ts"), "");
  const sample = path.join(root, "tests/unit/sample.realstack.test.ts");
  const broken = path.join(root, "tests/unit/collection.test.ts");
  writeFileSync(
    sample,
    'test("a < b", () => expect(1).toBe(2)); test("it works", () => {});',
  );
  writeFileSync(broken, 'throw new Error("private diagnostic");');
  const summary = path.join(root, "summary.md");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GITHUB_ACTIONS: "true",
    GITHUB_STEP_SUMMARY: summary,
    TENANT_GUARD_IT_ADMIN_DATABASE_URL: "fixture-value-never-display",
  };
  delete env.VITEST_WORKER_ID;
  const run = () =>
    spawnSync(
      process.execPath,
      [
        path.resolve("node_modules/vitest/vitest.mjs"),
        "run",
        "--globals",
        "--root",
        root,
        "--config",
        path.resolve("vitest.config.mts"),
      ],
      { encoding: "utf8", env },
    );
  const failure = run();
  expect(failure.status).toBe(1);
  expect.soft(failure.stdout + failure.stderr).toContain("::error");
  const result = readFileSync(summary, "utf8");
  expect(result).toContain("a &lt; b");
  expect(result).toContain("TENANT_GUARD_IT_ADMIN_DATABASE_URL");
  expect(result).not.toContain("fixture-value-never-display");
  expect(result).toContain(
    "bunx vitest run './tests/unit/sample.realstack.test.ts'",
  );
  expect(result).toContain("bunx vitest run './tests/unit/collection.test.ts'");
  expect(result).not.toContain("private diagnostic");
  expect(result).not.toContain("it works");
  writeFileSync(sample, 'test("it works", () => {});');
  rmSync(broken);
  rmSync(summary);
  expect(run().status).toBe(0);
  expect(readFileSync(summary, "utf8")).not.toContain("### Failed tests");
  delete env.GITHUB_ACTIONS;
  rmSync(summary);
  expect(run().status).toBe(0);
  expect(existsSync(summary)).toBe(false);
}, 30_000);

it("reports an unexpected browser case with its project, config and line", () => {
  const root = mkdtempSync(path.join(tmpdir(), "core-browser-summary-"));
  roots.push(root);
  const summary = path.join(root, "summary.md");
  const runner = path.resolve("node_modules/@playwright/test");
  const config = path.join(root, "playwright.config.cjs");
  writeFileSync(
    config,
    `module.exports = { reporter: [["list"], [${JSON.stringify(path.resolve("scripts/ci/playwright-failure-summary.mjs"))}]], projects: [{name: "sample project"}] }`,
  );
  writeFileSync(
    path.join(root, "sample.spec.cjs"),
    `const { test, expect } = require(${JSON.stringify(runner)});\ntest("browser <failure>", () => expect(1).toBe(2));\ntest("expected pass", () => {});`,
  );
  const result = spawnSync(
    process.execPath,
    [path.join(runner, "cli.js"), "test", "-c", config],
    {
      cwd: root,
      env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
      encoding: "utf8",
    },
  );
  expect(result.status).toBe(1);
  const text = readFileSync(summary, "utf8");
  expect(text).toContain("browser &lt;failure&gt;");
  expect(text).toContain(
    "bunx playwright test --config 'playwright.config.cjs' --project 'sample project' --retries=0 'sample.spec.cjs:2'",
  );
  expect(text).not.toContain("expected pass");
}, 30_000);
