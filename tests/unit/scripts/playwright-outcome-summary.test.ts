import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import PlaywrightFailureSummary from "../../../scripts/ci/playwright-failure-summary.mjs";

type Status = "passed" | "failed" | "timedOut" | "skipped" | "interrupted";

type Attempt = {
  status: Status;
  duration?: number;
  annotations?: { type: string; description?: string }[];
};

function browserTest(options: {
  title: string;
  line: number;
  outcome: "skipped" | "expected" | "unexpected" | "flaky";
  results: Attempt[];
  expectedStatus?: "passed" | "skipped" | "failed";
  file?: string;
  project?: string;
}) {
  const file = options.file ?? "tests/e2e/missionary-account-frame.spec.ts";
  const project = options.project ?? "missionary-boneyard";

  return {
    title: options.title,
    expectedStatus: options.expectedStatus ?? "passed",
    outcome: () => options.outcome,
    results: options.results.map((attempt, retry) => ({
      retry,
      duration: 1_000,
      annotations: [],
      ...attempt,
    })),
    titlePath: () => ["", project, path.basename(file), options.title],
    parent: { project: () => ({ name: project }) },
    location: { file: path.resolve(file), line: options.line, column: 5 },
  };
}

const passing = (title: string, line: number) =>
  browserTest({
    title,
    line,
    outcome: "expected",
    results: [{ status: "passed" }],
  });

const config = { configFile: path.resolve("playwright.missionary.config.ts") };

let scratch: string;
let summary: string;

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "playwright-outcome-"));
  summary = path.join(scratch, "summary.md");
  vi.stubEnv("GITHUB_STEP_SUMMARY", summary);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(scratch, { recursive: true, force: true });
});

function report(
  tests: ReturnType<typeof browserTest>[],
  status: "passed" | "failed" | "timedout" | "interrupted",
) {
  const reporter = new PlaywrightFailureSummary();
  reporter.onBegin(config, { allTests: () => tests });
  reporter.onEnd({ status });

  return existsSync(summary) ? readFileSync(summary, "utf-8") : "";
}

describe("the Playwright step summary", () => {
  it("says so explicitly when every test passed on its first attempt", () => {
    const text = report(
      [passing("one", 10), passing("two", 20), passing("three", 30)],
      "passed",
    );

    expect(text).toContain("playwright.missionary.config.ts");
    expect(text).toContain("missionary-boneyard");
    expect(text).toContain("Run complete (passed): 0 flaky, 3 passed.");
  });

  it("names a test that passed only on retry, with its file, line, project and attempts", () => {
    const text = report(
      [
        passing("anonymous login", 128),
        browserTest({
          title: "mobile workspace sign-out restores navigation",
          line: 276,
          outcome: "flaky",
          results: [
            { status: "timedOut", duration: 30_600 },
            { status: "timedOut", duration: 30_600 },
            { status: "passed", duration: 6_900 },
          ],
        }),
      ],
      "passed",
    );

    expect(text).toContain("Run complete (passed): 1 flaky, 1 passed.");
    expect(text).toContain(
      "tests/e2e/missionary-account-frame.spec.ts:276 [missionary-boneyard] mobile workspace sign-out restores navigation",
    );
    expect(text).toContain(
      "attempt 1 timedOut in 30.6 s; attempt 2 timedOut in 30.6 s; attempt 3 passed in 6.9 s",
    );
    expect(text).not.toContain("anonymous login");
  });

  it("names a permanent failure in the outcome and keeps its rerun command", () => {
    const text = report(
      [
        passing("anonymous login", 128),
        browserTest({
          title: "protected deep links keep their destination",
          line: 251,
          outcome: "unexpected",
          results: [
            { status: "failed" },
            { status: "failed" },
            { status: "failed" },
          ],
        }),
      ],
      "failed",
    );

    expect(text).toContain(
      "Run complete (failed): 1 failed, 0 flaky, 1 passed.",
    );
    expect(text).toContain("Unexpected outcomes:");
    expect(text).toContain(
      "tests/e2e/missionary-account-frame.spec.ts:251 [missionary-boneyard] protected deep links keep their destination",
    );
    expect(text).toContain("### Failed tests");
    expect(text).toContain(
      "--project 'missionary-boneyard' --retries=0 'tests/e2e/missionary-account-frame.spec.ts:251'".replaceAll(
        "/",
        path.sep,
      ),
    );
  });

  it("lists a test declared to fail that passed under unexpected outcomes, with its real attempts", () => {
    const text = report(
      [
        browserTest({
          title: "known defect",
          line: 40,
          outcome: "unexpected",
          expectedStatus: "failed",
          results: [{ status: "passed" }, { status: "passed" }],
        }),
      ],
      "failed",
    );

    expect(text).toMatch(
      /Unexpected outcomes:\n {2}tests\/e2e\/missionary-account-frame\.spec\.ts:40 \[missionary-boneyard\] known defect\n {4}attempt 1 passed in 1\.0 s; attempt 2 passed in 1\.0 s/,
    );
    expect(text).not.toContain("Failed on every attempt");
  });

  it("counts an intentional skip as skipped, not as a test that did not run", () => {
    const text = report(
      [
        passing("one", 10),
        passing("two", 20),
        browserTest({
          title: "only on the production rig",
          line: 40,
          outcome: "skipped",
          expectedStatus: "skipped",
          results: [{ status: "skipped" }],
        }),
      ],
      "passed",
    );

    expect(text).toContain(
      "Run complete (passed): 0 flaky, 2 passed, 1 skipped.",
    );
    expect(text).not.toContain("did not finish");
    expect(text).not.toContain("only on the production rig");
  });

  it.each(["interrupted", "timedout"] as const)(
    "reports an %s run as incomplete, never as zero flaky",
    (status) => {
      const text = report(
        [
          passing("one", 10),
          browserTest({
            title: "stopped mid-run",
            line: 20,
            outcome: "skipped",
            results: [{ status: "interrupted", duration: 4_000 }],
          }),
          browserTest({
            title: "never started",
            line: 30,
            outcome: "skipped",
            results: [],
          }),
        ],
        status,
      );

      expect(text).toContain(
        `Run incomplete (${status}): 2 of 3 tests did not finish, so the flaky count is unknown.`,
      );
      expect(text).toContain("Did not finish:");
      expect(text).toContain("stopped mid-run");
      expect(text).toContain("attempt 1 interrupted in 4.0 s");
      expect(text).toContain("never started");
      expect(text).not.toMatch(/\b0 flaky/);
    },
  );

  it("keeps a native flaky result when its serial retry was interrupted", () => {
    const text = report(
      [
        browserTest({
          title: "interrupted after recovery",
          line: 20,
          outcome: "flaky",
          results: [
            { status: "failed" },
            { status: "passed" },
            { status: "interrupted" },
          ],
        }),
      ],
      "interrupted",
    );

    expect(text).toContain("Finished: 1 flaky.");
  });

  it("counts a test whose retry was interrupted as not finished, with each attempt", () => {
    const text = report(
      [
        passing("one", 10),
        browserTest({
          title: "retry cut short",
          line: 20,
          outcome: "unexpected",
          results: [
            { status: "failed", duration: 2_000 },
            { status: "interrupted", duration: 4_000 },
          ],
        }),
      ],
      "interrupted",
    );

    expect(text).toContain(
      "Run incomplete (interrupted): 1 of 2 tests did not finish, so the flaky count is unknown. Finished: 1 passed.",
    );
    expect(text).toMatch(
      /Did not finish:\n {2}tests\/e2e\/missionary-account-frame\.spec\.ts:20 \[missionary-boneyard\] retry cut short\n {4}attempt 1 failed in 2\.0 s; attempt 2 interrupted in 4\.0 s/,
    );
  });

  it("reports a failed run that stopped before every test ran as incomplete", () => {
    const text = report(
      [
        browserTest({
          title: "first failure",
          line: 10,
          outcome: "unexpected",
          results: [{ status: "failed" }],
        }),
        browserTest({
          title: "left behind",
          line: 20,
          outcome: "skipped",
          results: [{ status: "skipped" }],
        }),
      ],
      "failed",
    );

    expect(text).toContain(
      "Run incomplete (failed): 1 of 2 tests did not finish",
    );
    expect(text).toContain("left behind");
    expect(text).not.toMatch(/\b0 flaky/);
  });

  it("never reads a run that collected no tests as zero flaky", () => {
    const text = report([], "failed");
    expect(text).toContain("No tests ran (failed)");
    expect(text).not.toMatch(/\b0 flaky/);
  });

  it("leaves a run that never reported an outcome marked incomplete", () => {
    const reporter = new PlaywrightFailureSummary();
    reporter.onBegin(config, { allTests: () => [passing("one", 10)] });
    const text = readFileSync(summary, "utf-8");
    expect(text).toContain(
      "Started 1 test. Incomplete unless an outcome line follows.",
    );
    expect(text).not.toMatch(/flaky/);
  });

  it("prints every attempt's phase timings and only those annotations", () => {
    const text = report(
      [
        browserTest({
          title: "sign-in case",
          line: 383,
          outcome: "flaky",
          results: [
            {
              status: "timedOut",
              duration: 30_400,
              annotations: [
                { type: "timing", description: "sign-in: login page 1.2 s" },
                {
                  type: "timing",
                  description:
                    "sign-in: Demo Access click started, not finished",
                },
              ],
            },
            {
              status: "passed",
              duration: 5_400,
              annotations: [
                { type: "issue", description: "unrelated annotation" },
                {
                  type: "timing",
                  description: "sign-in: Demo Access click 0.3 s",
                },
              ],
            },
          ],
        }),
      ],
      "passed",
    );

    expect(text).toContain("Timings (annotation “timing”):");
    expect(text).toContain(
      "attempt 1 timedOut in 30.4 s: sign-in: login page 1.2 s; sign-in: Demo Access click started, not finished",
    );
    expect(text).toContain(
      "attempt 2 passed in 5.4 s: sign-in: Demo Access click 0.3 s",
    );
    expect(text).not.toContain("unrelated annotation");
  });

  it("escapes test titles for the step summary", () => {
    const text = report(
      [
        browserTest({
          title: "renders <b>bold</b> & more",
          line: 10,
          outcome: "flaky",
          results: [{ status: "failed" }, { status: "passed" }],
        }),
      ],
      "passed",
    );

    expect(text).toContain("renders &lt;b&gt;bold&lt;/b&gt; &amp; more");
    expect(text).not.toContain("<b>bold</b>");
  });

  it("prints the outcome to stdout when there is no step summary", () => {
    vi.stubEnv("GITHUB_STEP_SUMMARY", undefined);
    const output: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      output.push(String(chunk));

      return true;
    });
    const reporter = new PlaywrightFailureSummary();
    reporter.onBegin(config, {
      allTests: () => [
        browserTest({
          title: "retried case",
          line: 251,
          outcome: "flaky",
          results: [{ status: "timedOut" }, { status: "passed" }],
        }),
      ],
    });
    reporter.onEnd({ status: "passed" });
    const text = output.join("");
    expect(text).toContain("Run complete (passed): 1 flaky, 0 passed.");
    expect(text).toContain(
      "tests/e2e/missionary-account-frame.spec.ts:251 [missionary-boneyard] retried case",
    );
    expect(existsSync(summary)).toBe(false);
  });
});
