import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import GuardedFailureSummary from "../../../scripts/ci/guarded-failure-summary.cjs";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reports each failed test and collection failure, with its file rerun, and preserves Vitest's exit status", () => {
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
      { encoding: "utf-8", env },
    );

  const failure = run();
  expect(failure.status).toBe(1);
  expect.soft(failure.stdout + failure.stderr).toContain("::error");
  const result = readFileSync(summary, "utf-8");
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
  expect(readFileSync(summary, "utf-8")).not.toContain("### Failed tests");
  delete env.GITHUB_ACTIONS;
  rmSync(summary);
  expect(run().status).toBe(0);
  expect(existsSync(summary)).toBe(false);
}, 30_000);

test("reports an unexpected browser case with its project, config and line", () => {
  const root = mkdtempSync(path.join(tmpdir(), "core-browser-summary-"));
  roots.push(root);
  const summary = path.join(root, "summary.md");
  const runner = path.resolve("node_modules/@playwright/test");
  const config = path.join(root, "playwright.config.cjs");
  writeFileSync(
    config,
    `module.exports = { reporter: [["list"], [${JSON.stringify(path.resolve("scripts/ci/guarded-failure-summary.cjs"))}]], projects: [{name: "sample project"}] }`,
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
      encoding: "utf-8",
    },
  );

  expect(result.status).toBe(1);
  const text = readFileSync(summary, "utf-8");
  expect(text).toContain("browser &lt;failure&gt;");
  expect(text).toContain(
    "bunx playwright test --config 'playwright.config.cjs' --project 'sample project' --retries=0 'sample.spec.cjs:2'",
  );
  expect(text).not.toContain("expected pass");
}, 30_000);

function runBrowserFixture(name: string, config: string, spec: string) {
  const root = mkdtempSync(path.join(tmpdir(), name));
  roots.push(root);
  const summary = path.join(root, "summary.md");
  const runner = path.resolve("node_modules/@playwright/test");
  writeFileSync(
    path.join(root, "playwright.config.cjs"),
    `module.exports = { reporter: [["list"], [${JSON.stringify(path.resolve("scripts/ci/guarded-failure-summary.cjs"))}]], projects: [{name: "sample project"}], ${config} }`,
  );
  writeFileSync(
    path.join(root, "sample.spec.cjs"),
    `const { test } = require(${JSON.stringify(runner)});\n${spec}`,
  );

  const result = spawnSync(
    process.execPath,
    [path.join(runner, "cli.js"), "test", "-c", "playwright.config.cjs"],
    {
      cwd: root,
      env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
      encoding: "utf-8",
    },
  );

  return {
    status: result.status,
    text: existsSync(summary) ? readFileSync(summary, "utf-8") : "",
  };
}

test("names a browser case that passed only on retry in a passing run", () => {
  const { status, text } = runBrowserFixture(
    "core-browser-flaky-",
    "retries: 1",
    [
      'test("passes first time", () => {});',
      'test("fails once", ({}, info) => { if (info.retry === 0) throw new Error("first attempt"); });',
      'test.skip("skipped on purpose", () => {});',
    ].join("\n"),
  );

  expect(status).toBe(0);
  expect(text).toContain(
    "Run complete (passed): 1 flaky, 1 passed, 1 skipped.",
  );
  expect(text).toContain("sample.spec.cjs:3 [sample project] fails once");
  expect(text).toMatch(/attempt 1 failed in [\d.]+ s; attempt 2 passed in/);
  expect(text).not.toContain("### Failed tests");
}, 120_000);

test("does not call a browser case that failed and then skipped itself on retry a retry pass", () => {
  const { status, text } = runBrowserFixture(
    "core-browser-skip-on-retry-",
    "retries: 1",
    'test("fails, then skips itself on retry", ({}, info) => { test.skip(info.retry > 0, "session unavailable"); throw new Error("first attempt"); });',
  );

  expect(status).toBe(0);
  expect(text).not.toContain("passed on retry");
  expect(text).toMatch(
    /Flaky — the final attempt did not pass:\n {2}sample\.spec\.cjs:2 \[sample project\] fails, then skips itself on retry\n {4}attempt 1 failed in [\d.]+ s; attempt 2 skipped in/,
  );
  expect(text).toContain("Run complete (passed): 1 flaky, 0 passed.");
}, 120_000);

test("counts a browser case declared to fail apart from passing cases", () => {
  const { status, text } = runBrowserFixture(
    "core-browser-expected-failure-",
    "retries: 1",
    [
      'test("passes", () => {});',
      'test("known defect", () => { test.fail(); throw new Error("known defect"); });',
    ].join("\n"),
  );

  expect(status).toBe(0);
  expect(text).toContain(
    "Run complete (passed): 0 flaky, 1 passed, 1 failed as expected.",
  );
}, 120_000);

test("counts a serial case that passed and was skipped when its group was retried as passed", () => {
  const { status, text } = runBrowserFixture(
    "core-browser-serial-retry-",
    "retries: 1",
    [
      'test.describe.serial("serial group", () => {',
      '  test("passes, then fails when the group is retried", ({}, info) => { if (info.retry) throw new Error("retry"); });',
      '  test("passes before the group is retried", () => {});',
      '  test("fails", () => { throw new Error("retries the group"); });',
      "});",
    ].join("\n"),
  );

  expect(status).toBe(1);
  expect(text).toContain("Run complete (failed): 1 failed, 1 flaky, 1 passed.");
}, 120_000);

test("reports a browser run cut off by its global timeout as incomplete", () => {
  const { status, text } = runBrowserFixture(
    "core-browser-timedout-",
    "globalTimeout: 4000",
    [
      'test("quick", () => {});',
      'test("outlives the run", () => new Promise((resolve) => setTimeout(resolve, 20000)));',
      'test("never reached", () => {});',
    ].join("\n"),
  );

  expect(status).toBe(1);
  expect(text).toContain("Run incomplete (timedout)");
  expect(text).toContain("outlives the run");
  expect(text).not.toMatch(/\b0 flaky/);
}, 120_000);

test("fails a runner whose share of the browser tests is empty, which Playwright itself calls passed", () => {
  const { status, text } = runBrowserFixture(
    "core-browser-empty-share-",
    "shard: { total: 4, current: 2 }, grep: /selects nothing/",
    'test("left out", () => {});',
  );

  expect(text).toContain("No tests ran (failed)");
  expect(status).toBe(1);
}, 120_000);

test("passes a runner whose share holds a test", () => {
  const { status, text } = runBrowserFixture(
    "core-browser-share-",
    "shard: { total: 2, current: 1 }",
    'test("first half", () => {});',
  );

  expect(text).toContain("Run complete (passed): 0 flaky, 1 passed.");
  expect(status).toBe(0);
}, 120_000);

function reporterFixture() {
  const root = mkdtempSync(path.join(tmpdir(), "optional-summary-"));
  roots.push(root);
  mkdirSync(path.join(root, "scripts"), { recursive: true });
  cpSync("scripts/verify", path.join(root, "scripts/verify"), {
    recursive: true,
  });
  cpSync(
    "scripts/lib/invoked-directly.mjs",
    path.join(root, "scripts/lib/invoked-directly.mjs"),
  );
  symlinkSync(
    path.resolve("node_modules"),
    path.join(root, "node_modules"),
    "junction",
  );

  const env = {
    ...process.env,
    GITHUB_ACTIONS: "true",
    GITHUB_WORKSPACE: root,
  };

  for (const key of Object.keys(env)) {
    if (key.startsWith("VITEST") || key === "GITHUB_STEP_SUMMARY") {
      Reflect.deleteProperty(env, key);
    }
  }

  return { root, env };
}

const brokenEvent =
  'export default class { onInit() { throw Error("summary event broke") } onTestRunEnd() { return Promise.reject(Error("summary finish broke")) } onEnd() { throw Error("summary finish broke") } }';

test.each(["missing", "load", "event"])(
  "preserves acceptance's outcome, default output and annotations when the summary reporter fails at %s",
  (fault) => {
    const { root, env } = reporterFixture();
    const dir = path.join(root, "tests/unit/acceptance");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(root, "vitest.config.mts"),
      "export default {test: {globals: true}}",
    );

    if (fault !== "missing") {
      cpSync("scripts/ci", path.join(root, "scripts/ci"), { recursive: true });
      writeFileSync(
        path.join(root, "scripts/ci/vitest-failure-summary.mjs"),
        fault === "load" ? 'throw Error("summary load broke");' : brokenEvent,
      );
    }

    const ansiSgrPattern = new RegExp(
      `${String.fromCodePoint(0x1b)}\\[[\\d;]*m`,
      "g",
    );

    function run(summary: boolean) {
      const childEnv: NodeJS.ProcessEnv = { ...env };

      if (summary) {
        childEnv.GITHUB_STEP_SUMMARY = path.join(root, "summary.md");
      }

      const child = spawnSync(
        process.execPath,
        ["scripts/verify/acceptance-tests.mjs"],
        {
          cwd: root,
          encoding: "utf-8",
          env: childEnv,
        },
      );

      const output = (child.stdout + child.stderr).replaceAll(
        ansiSgrPattern,
        "",
      );

      return {
        status: child.status,
        acceptance: output
          .split("\n")
          .filter((line) => line.startsWith("acceptance-tests:")),
        files: /Test Files\s+[^\n]+/.exec(output)?.[0],
        tests: /Tests\s+\d+ (?:passed|failed)[^\n]*/.exec(output)?.[0],
        output,
      };
    }

    function verifyOutcome(expected: 0 | 1) {
      writeFileSync(
        path.join(dir, "proof.test.ts"),
        `test("fixture outcome", () => expect(0).toBe(${expected}));`,
      );
      const reference = run(false);
      const result = run(true);
      expect(result.status, result.output).toBe(expected);
      expect(result.acceptance).toEqual(reference.acceptance);
      expect(result.acceptance[0]).toContain("1 files");
      expect(result.files).toBeTruthy();
      expect(result.files).toBe(reference.files);
      expect(result.tests).toBe(reference.tests);
      expect(result.output).not.toMatch(
        /summary (?:load|event|finish) broke|Failed to load custom Reporter/,
      );

      return result;
    }

    verifyOutcome(0);
    const failedResult = verifyOutcome(1);
    expect(failedResult.output).toContain("::error");
  },
  60_000,
);

test.each(["missing", "load", "event"])(
  "keeps Playwright's normal result and output with a %s optional reporter",
  (fault) => {
    const { root, env } = reporterFixture();
    cpSync(
      "playwright.n2-on.config.ts",
      path.join(root, "playwright.n2-on.config.ts"),
    );

    if (fault !== "missing") {
      cpSync("scripts/ci", path.join(root, "scripts/ci"), { recursive: true });
      writeFileSync(
        path.join(root, "scripts/ci/playwright-failure-summary.mjs"),
        fault === "load" ? 'throw Error("summary load broke");' : brokenEvent,
      );
    }

    mkdirSync(path.join(root, "tests/e2e"), { recursive: true });
    writeFileSync(
      path.join(root, "tests/e2e/n2-on-fixture.spec.ts"),
      'import {test} from "@playwright/test"; test("plain case", () => {});',
    );

    const run = spawnSync(
      process.execPath,
      [
        path.resolve("node_modules/@playwright/test/cli.js"),
        "test",
        "--config",
        "playwright.n2-on.config.ts",
      ],
      {
        cwd: root,
        env: { ...env, GITHUB_STEP_SUMMARY: path.join(root, "summary.md") },
        encoding: "utf-8",
      },
    );

    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("1 passed");
    expect(run.stdout + run.stderr).not.toMatch(
      /summary (?:load|event|finish) broke/,
    );
  },
  30_000,
);

test("keeps optional summary write errors out of the runner's normal output", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "summary-write-"));
  roots.push(root);
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("GITHUB_STEP_SUMMARY", root);

  try {
    const reporter = new GuardedFailureSummary();
    await reporter.onBegin(
      { configFile: "playwright.config.ts" },
      {
        allTests: () => [
          {
            title: "fixture",
            outcome: () => "unexpected",
            parent: { project: () => null },
            location: { file: "fixture.spec.ts", line: 1 },
          },
        ],
      },
    );
    await reporter.onEnd({ status: "failed" });
    expect(warning).not.toHaveBeenCalled();
  } finally {
    warning.mockRestore();
    vi.unstubAllEnvs();
  }
});

test("fails a runner with an empty share when the summary cannot be written", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "summary-share-"));
  roots.push(root);
  vi.stubEnv("GITHUB_STEP_SUMMARY", root);

  try {
    const reporter = new GuardedFailureSummary();
    await reporter.onBegin(
      {
        configFile: "playwright.config.ts",
        shard: { current: 1, total: 4 },
      },
      { allTests: () => [] },
    );

    await expect(reporter.onEnd({ status: "passed" })).resolves.toEqual({
      status: "failed",
    });
  } finally {
    vi.unstubAllEnvs();
  }
});
