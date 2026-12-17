import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { parseAttemptCount } from "../../../scripts/verify-e2e-loop.mjs";
import { summarizeRun } from "../../../scripts/verify-e2e.mjs";

import type {
  JSONReport,
  JSONReportTest,
  JSONReportTestResult,
} from "@playwright/test/reporter";

type ReportCorruption = {
  status?: string | undefined;
  specs?: Record<string, never>;
  suites?:
    | Record<string, never>
    | { title: string; specs: Record<string, never> }[];
  tests?: Record<string, never>;
  results?: Record<string, never> | (string | number | never[] | null)[];
  attachments?: ({ name: number; path: number } | null)[];
};

const repoRoot = process.cwd();
const wrapperPath = path.join(repoRoot, "scripts", "verify-e2e.mjs");
const loopPath = path.join(repoRoot, "scripts", "verify-e2e-loop.mjs");
const REPORT = "/r/playwright-report/results.json";
const CASE = "a.spec.ts > case";
const PR = "playwright-report";

// The PATH-shim subprocess cases are POSIX-only, like bun-version.test.ts.
const isWindows = process.platform === "win32";

const attempt = (
  status: JSONReportTestResult["status"],
  message?: string,
  trace?: string,
) => ({
  status,
  error: message ? { message } : undefined,
  attachments: trace
    ? [{ name: "trace", path: trace, contentType: "application/zip" }]
    : [],
});

const testCase = (
  status: JSONReportTest["status"],
  results: ReturnType<typeof attempt>[],
  expectedStatus: JSONReportTest["expectedStatus"] = "passed",
) => ({ status, expectedStatus, results });

function buildReport(
  tests: ReturnType<typeof testCase>[],
  extra: { errors?: JSONReport["errors"]; unexpected?: number } = {},
) {
  const count = (s: JSONReportTest["status"]) =>
    tests.filter((t) => t.status === s).length;

  const specs = [{ title: "case", file: "a.spec.ts", line: 4, tests }];

  return {
    suites: [{ title: "a.spec.ts", specs }],
    errors: extra.errors ?? [],
    stats: {
      expected: count("expected"),
      unexpected: extra.unexpected ?? count("unexpected"),
      flaky: count("flaky"),
      skipped: count("skipped"),
    },
  };
}

type Fixture = ReturnType<typeof buildReport>;

type Suite = Fixture["suites"][number];

type Spec = Suite["specs"][number];

type ReportEntry =
  | Suite
  | Spec
  | ReturnType<typeof testCase>
  | ReturnType<typeof attempt>;

const report = (...args: Parameters<typeof buildReport>) =>
  JSON.stringify(buildReport(...args));

const PASSED = testCase("expected", [attempt("passed")]);
const passing = buildReport([PASSED]);
const PASS = JSON.stringify(passing);

const failingReport = buildReport([
  testCase("unexpected", [
    attempt("failed", "first", "/t/1.zip"),
    attempt("timedOut", "last", "/t/2.zip"),
  ]),
]);

const FAILED = JSON.stringify(failingReport);

const EXPECTED_FAILURE = report([
  testCase("expected", [attempt("failed", "known")], "failed"),
]);

const UNEXPECTED_PASS = report([
  testCase("unexpected", [attempt("passed")], "failed"),
]);

const flakyReport = buildReport([
  testCase("flaky", [attempt("failed", "x"), attempt("passed")]),
]);

const FLAKY = JSON.stringify(flakyReport);

const RUNNER_ERROR = report([], { errors: [{ message: "setup broke" }] });
const ALL_SKIPPED = report([testCase("skipped", [], "skipped")]);
const NO_RESULTS = report([PASSED, testCase("expected", [])]);
const STATS_MISMATCH = report([PASSED], { unexpected: 1 });

const verdict = z.looseObject({
  exit: z.number(),
  summary: z.looseObject({
    ok: z.boolean(),
    failed: z.array(
      z.looseObject({
        test: z.string(),
        message: z.string(),
        tracePath: z.string().optional(),
      }),
    ),
  }),
});

const run = (exitCode: number, reportText: string | null) =>
  verdict.parse(summarizeRun({ exitCode, reportText, reportPath: REPORT }));

describe("summarizeRun", () => {
  it.each([
    ["O1 passed", PASS],
    ["O3 expected failure", EXPECTED_FAILURE],
    ["O5a flaky", FLAKY],
  ])("%s with exit 0 passes", (_label, reportText) => {
    const { summary, exit } = run(0, reportText);
    expect([summary.ok, exit, summary.failed]).toEqual([true, 0, []]);
    expect(Object.keys(summary).sort()).toEqual(["artifacts", "failed", "ok"]);
  });

  it.each([
    ["O2/O5b", 1, FAILED, CASE, "last"],
    ["O4", 1, UNEXPECTED_PASS, CASE, "Expected to fail, but passed."],
    ["O6", 1, RUNNER_ERROR, "playwright-runner", "setup broke"],
    ["O7 invalid JSON", 0, "{", PR, "Failed to read JSON report."],
    ["O8", 1, "{}", PR, "Invalid Playwright JSON report: suites"],
    ["O8 null", 0, "null", PR, "Invalid Playwright JSON report: (root)"],
    ["O9", 0, ALL_SKIPPED, PR, "No tests executed (expected=0, flaky=0"],
    ["O10 no results", 0, NO_RESULTS, PR, "Incomplete run: 1 test(s)"],
    ["O10 stats", 0, STATS_MISMATCH, PR, "Incomplete run: stats.unex"],
    ["O11", 2, PASS, "playwright-process", "Playwright exited with code 2"],
    ["O12", 0, FAILED, CASE, "last"],
  ] as const)("%s fails with exit 1", (_l, exitCode, text, test, message) => {
    const { summary, exit } = run(exitCode, text);
    expect([summary.ok, exit]).toEqual([false, 1]);
    const hit = summary.failed.find((f) => f.test === test);
    const prefix = hit?.message.slice(0, message.length);
    expect(prefix, JSON.stringify(summary.failed)).toBe(message);
  });

  it("O7: an unreadable report keeps the exitCode || 1 passthrough", () => {
    expect(run(3, null).exit).toBe(3);
    expect(run(0, null).exit).toBe(1);
    expect(run(0, null).summary.failed[0]?.test).toBe(PR);
  });

  it("Q4: causes are cumulative, one entry each; O11 only when none apply", () => {
    const failing = testCase("unexpected", [attempt("failed", "boom")]);

    const text = report([failing], {
      errors: [{ message: "setup broke" }, { value: "second" }],
      unexpected: 2,
    });

    const { summary } = run(1, text);
    expect(
      summary.failed.map((f) => [f.test, f.message.split(" (")[0]]),
    ).toEqual([
      ["playwright-runner", "setup broke"],
      ["playwright-runner", "second"],
      [CASE, "boom"],
      [PR, "No tests executed"],
      [
        PR,
        "Incomplete run: stats.unexpected=2 but 1 unexpected test(s) listed",
      ],
    ]);
  });

  // #2239: a self-contradicting report must never produce ok:true.
  const withStats = (fixture: Fixture, stats: Partial<Fixture["stats"]>) =>
    JSON.stringify({ ...fixture, stats: { ...fixture.stats, ...stats } });

  const mutate = (
    fixture: Fixture,
    pick: (r: Fixture) => ReportEntry | undefined,
    corruption: ReportCorruption,
  ) => {
    const parsed = structuredClone(fixture);
    const entry = pick(parsed);

    if (entry === undefined) {
      throw new Error("The report fixture has no entry at that path");
    }

    Object.assign(entry, corruption);

    return JSON.stringify(parsed);
  };

  const reportMessages = (exitCode: number, text: string) => {
    const { summary, exit } = run(exitCode, text);
    expect([summary.ok, exit], JSON.stringify(summary)).toEqual([false, 1]);

    return summary.failed.filter((f) => f.test === PR).map((f) => f.message);
  };

  it.each([
    [
      "suites: [] with stats.expected=1",
      0,
      withStats(buildReport([]), { expected: 1 }),
      "expected",
    ],
    [
      "stats.expected above listed",
      0,
      withStats(passing, { expected: 2 }),
      "expected",
    ],
    ["stats.flaky above listed", 0, withStats(passing, { flaky: 1 }), "flaky"],
    [
      "stats.skipped above listed",
      0,
      withStats(passing, { skipped: 1 }),
      "skipped",
    ],
    [
      "stats.flaky below listed",
      0,
      withStats(flakyReport, { flaky: 0, expected: 1 }),
      "flaky",
    ],
    [
      "stats.unexpected below listed",
      1,
      withStats(failingReport, { unexpected: 0, expected: 1 }),
      "unexpected",
    ],
  ] as const)(
    "#2239 item 1: %s → Incomplete run",
    (_l, exitCode, text, counter) => {
      // Each row must fail on its named counter, not only on stats.expected.
      const messages = reportMessages(exitCode, text);
      expect(
        messages.some((m) => m.startsWith(`Incomplete run: stats.${counter}=`)),
        messages.join("\n"),
      ).toBe(true);
    },
  );

  it.each(["expected", "unexpected", "flaky", "skipped"])(
    "#2239 item 2: negative stats.%s is rejected",
    (key) => {
      const text = withStats(buildReport([PASSED, PASSED]), { [key]: -1 });
      expect(reportMessages(0, text)).toEqual([
        `Invalid Playwright JSON report: stats.${key}`,
      ]);
    },
  );

  it("#2239 item 2: a non-integer stats counter is rejected", () => {
    expect(reportMessages(0, withStats(passing, { expected: 1.5 }))).toEqual([
      "Invalid Playwright JSON report: stats.expected",
    ]);
  });

  it.each(["interrupted", "passed", "failed", "timedOut", undefined])(
    "#2239 item 2: aggregate test status %s is rejected",
    (status) => {
      const text = mutate(passing, (r) => r.suites[0]?.specs[0]?.tests[0], {
        status,
      });

      expect(reportMessages(0, text)).toEqual([
        "Invalid Playwright JSON report: suites[0].specs[0].tests[0].status",
      ]);
    },
  );

  it.each([
    [
      "specs: {}",
      () => mutate(passing, (r) => r.suites[0], { specs: {} }),
      "suites[0].specs",
    ],
    [
      "nested suites: {}",
      () => mutate(passing, (r) => r.suites[0], { suites: {} }),
      "suites[0].suites",
    ],
    [
      "nested specs: {}",
      () =>
        mutate(passing, (r) => r.suites[0], {
          suites: [{ title: "d", specs: {} }],
        }),
      "suites[0].suites[0].specs",
    ],
    [
      "tests: {}",
      () => mutate(passing, (r) => r.suites[0]?.specs[0], { tests: {} }),
      "suites[0].specs[0].tests",
    ],
    [
      "results: {}",
      () =>
        mutate(passing, (r) => r.suites[0]?.specs[0]?.tests[0], {
          results: {},
        }),
      "suites[0].specs[0].tests[0].results",
    ],
  ] as const)("#2239 item 3: %s fails cleanly", (_l, corrupted, field) => {
    expect(reportMessages(0, corrupted())).toEqual([
      `Invalid Playwright JSON report: ${field}`,
    ]);
  });

  // PR #2659 review: a non-object result entry must not crash collectFailures.
  it.each([null, "x", 1, []])(
    "#2239 item 3: unexpected test result entry %j fails cleanly",
    (entry) => {
      const text = mutate(
        failingReport,
        (r) => r.suites[0]?.specs[0]?.tests[0],
        {
          results: [entry],
        },
      );

      expect(reportMessages(1, text)).toEqual([
        "Invalid Playwright JSON report: suites[0].specs[0].tests[0].results[0]",
      ]);
    },
  );

  it("#2239 item 3: a non-object attachment entry does not crash", () => {
    const text = mutate(
      failingReport,
      (r) => r.suites[0]?.specs[0]?.tests[0]?.results[1],
      { attachments: [null] },
    );

    const { summary, exit } = run(1, text);
    expect([summary.ok, exit]).toEqual([false, 1]);
    const hits = summary.failed.filter((f) => f.test === CASE);
    expect(hits.map((f) => [f.message, f.tracePath])).toEqual([
      ["last", undefined],
    ]);
  });

  it("#2239 item 3: a non-string attachment name or path does not crash", () => {
    const text = mutate(
      failingReport,
      (r) => r.suites[0]?.specs[0]?.tests[0]?.results[1],
      { attachments: [{ name: 1, path: 2 }] },
    );

    const { summary, exit } = run(1, text);
    expect([summary.ok, exit]).toEqual([false, 1]);
    const hits = summary.failed.filter((f) => f.test === CASE);
    expect(hits.map((f) => [f.message, f.tracePath])).toEqual([
      ["last", undefined],
    ]);
  });

  it("O5b: one entry with the last failing attempt's trace; flaky is counted", () => {
    const { summary } = run(1, FAILED);
    expect(summary.failed.filter((f) => f.test === CASE)).toHaveLength(1);
    expect(summary.artifacts).toEqual({
      reportPath: REPORT,
      traces: ["/t/2.zip"],
    });
    expect(run(0, FLAKY).flaky).toBe(1);
  });
});

describe("parseAttemptCount", () => {
  it.each([
    [undefined, 3],
    ["", 3],
    ["1", 1],
    ["03", 3],
    ["1000000", 1_000_000],
    ["9007199254740991", Number.MAX_SAFE_INTEGER],
  ])("accepts %j as %i", (raw, count) => {
    expect(parseAttemptCount(raw)).toBe(count);
  });

  const invalid = ["0", "-1", "+3", "2.5", "3abc", "1e3", " 3", "abc"];

  it.each([...invalid, "NaN", "Infinity", "9007199254740993"])(
    "rejects %j",
    (raw) => expect(parseAttemptCount(raw)).toBeNull(),
  );
});

const subprocessSuite = "verify:e2e scripts as subprocesses (fake bun on PATH)";

describe.skipIf(isWindows)(subprocessSuite, () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const r of roots.splice(0)) {
      rmSync(r, { recursive: true, force: true });
    }
  });

  type Step = { exit: number; report?: string; stdout?: string };

  // Each fake-bun call logs its argv, takes the next step and writes the
  // report where Playwright would.
  const FAKE_BUN = `import fs from "node:fs";
fs.appendFileSync("calls.jsonl", JSON.stringify(process.argv.slice(2)) + "\\n");
const n = fs.readFileSync("calls.jsonl", "utf8").trim().split("\\n").length;
const steps = JSON.parse(fs.readFileSync("steps.json", "utf8"));
const step = steps[Math.min(n, steps.length) - 1];
const dir = process.env.PLAYWRIGHT_REPORT_DIR || "playwright-report";
if (step.report) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + "/results.json", step.report);
}
process.stdout.write(step.stdout ?? "");
process.exitCode = step.exit;
`;

  function runScript(
    script: string,
    steps: Step[],
    opts: {
      args?: string[];
      env?: Record<string, string>;
      cwd?: string;
      via?: "relative" | "symlink";
    } = {},
  ) {
    const cwd =
      opts.cwd ?? realpathSync(mkdtempSync(path.join(tmpdir(), "verify-e2e-")));

    if (!opts.cwd) {
      roots.push(cwd);
    }

    mkdirSync(path.join(cwd, "bin"), { recursive: true });
    writeFileSync(path.join(cwd, "steps.json"), JSON.stringify(steps));
    writeFileSync(path.join(cwd, "fake-bun.mjs"), FAKE_BUN);
    const shim = `#!/bin/sh\nexec "${process.execPath}" "${cwd}/fake-bun.mjs" "$@"\n`;
    writeFileSync(path.join(cwd, "bin", "bun"), shim, { mode: 0o755 });
    let argv1 = script;

    if (opts.via === "relative") {
      argv1 = path.relative(cwd, script);
    }

    if (opts.via === "symlink") {
      argv1 = `linked-${path.basename(script)}`;
      symlinkSync(script, path.join(cwd, argv1));
    }

    const result = spawnSync(process.execPath, [argv1, ...(opts.args ?? [])], {
      cwd,
      env: { PATH: path.join(cwd, "bin"), ...opts.env },
      encoding: "utf-8",
    });

    const log = path.join(cwd, "calls.jsonl");
    const lines = existsSync(log) ? readFileSync(log, "utf-8").trim() : "";

    const calls =
      lines === ""
        ? []
        : lines
            .split("\n")
            .map((line) => z.array(z.string()).parse(JSON.parse(line)));

    return { ...result, cwd, calls };
  }

  it("a failing run exits 1 with one JSON line and the default argv", () => {
    const r = runScript(wrapperPath, [{ exit: 1, report: FAILED }]);
    expect(r.status).toBe(1);
    expect(r.stdout.split("\n")).toHaveLength(2);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: false });
    const projects = ["chromium", "mobile-chrome", "chromium-donor"];
    expect(r.calls).toEqual([
      [
        "run",
        "test:e2e",
        ...[...projects, "chromium-admin"].map((p) => `--project=${p}`),
      ],
    ]);
  });

  it("a stale report in PLAYWRIGHT_REPORT_DIR is never read", () => {
    const env = { PLAYWRIGHT_REPORT_DIR: "custom" };

    const first = runScript(wrapperPath, [{ exit: 0, report: PASS }], {
      env,
    });

    expect(first.status).toBe(0);
    const cwd = first.cwd;
    const rerun = runScript(wrapperPath, [{ exit: 0 }], { env, cwd });
    expect(rerun.status).toBe(1);
    const summary = verdict.shape.summary.parse(JSON.parse(rerun.stdout));
    expect(summary.failed[0]).toMatchObject({
      test: PR,
      file: path.join(cwd, "custom", "results.json"),
    });
  });

  it("the loop rejects an invalid count before spawning bun", () => {
    const r = runScript(loopPath, [{ exit: 0, stdout: '{"ok":true}' }], {
      args: ["0"],
    });

    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      'verify:e2e:loop: attempt count must be a positive integer, got "0"',
    );
    expect(r.calls).toEqual([]);
  });

  it.each([
    ["wrapper", "relative"],
    ["wrapper", "symlink"],
    ["loop", "relative"],
    ["loop", "symlink"],
  ] as const)("Q7: the %s runs main() via a %s argv[1]", (name, via) => {
    const script = name === "wrapper" ? wrapperPath : loopPath;
    const step = { exit: 0, report: PASS, stdout: '{"ok":true,"failed":[]}' };
    const r = runScript(script, [step], { via });
    expect([r.status, r.calls.length], r.stderr).toEqual([0, 1]);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true });
  });

  it.each(["[]", '[{"ok":true}]'])(
    "the loop exits 1 on array stdout %s without retrying",
    (stdout) => {
      const ok = { exit: 0, stdout: '{"ok":true}' };
      const r = runScript(loopPath, [{ exit: 0, stdout }, ok]);
      expect([r.status, r.calls.length]).toEqual([1, 1]);
    },
  );

  it("the loop retries exit 1 with ok:true and reports the retry", () => {
    const ok = '{"ok":true,"failed":[]}';

    const r = runScript(loopPath, [
      { exit: 1, stdout: ok },
      { exit: 0, stdout: ok },
    ]);

    expect([r.status, r.calls.length]).toEqual([0, 2]);
    expect(r.stderr).toContain(
      "verify:e2e exited 1 with ok=true; treating attempt as failed",
    );
    expect(r.stderr).toContain(
      "Passed on attempt 2/3 after 1 failed attempt(s)",
    );
  });
});
