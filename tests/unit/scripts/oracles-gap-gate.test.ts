import { describe, expect, it } from "vitest";

import {
  gapRunArguments,
  judgeGapRun,
  ledgerSkeleton,
  observedOutcome,
} from "../../../scripts/oracles/gaps.mjs";

const DONE = "oracle-gaps: done completed, 0 gaps, report /tmp/x/summary.md";

const expected = {
  oracleFiles: ["tests/oracles/money-units.oracle.ts"],
  sources: ["src/money/index.ts"],
};

const result = (overrides: Record<string, unknown> = {}) => ({
  id: "money/index.ts:M1",
  key: "src/money/index.ts#parse:binary-swap:if ( a < b )",
  source: "src/money/index.ts",
  line: 10,
  operator: "binary-swap",
  original: "<",
  replacement: "<=",
  outcome: "killed",
  ...overrides,
});

const report = (overrides: Record<string, unknown> = {}) => ({
  run: { id: "abc", inputs: "1 source files, 1 oracle files" },
  options: {},
  provisional: false,
  baseline: [
    {
      file: "tests/oracles/money-units.oracle.ts",
      ordinary: false,
      passed: 9,
      failed: 0,
      skipped: 0,
    },
  ],
  nondeterministic: [],
  results: [result()],
  ...overrides,
});

const entry = (overrides: Record<string, unknown> = {}) => ({
  key: "src/money/index.ts#parse:binary-swap:if ( a < b )",
  operator: "binary-swap",
  original: "<",
  replacement: "<=",
  outcome: "not-infected",
  law: "money.parse.exact",
  class: "allowed-alternative",
  reason: "Both comparisons agree on every amount the law covers.",
  reference: "docs/adr/0208-currency-aware-minor-units.md",
  ...overrides,
});

const judge = (overrides: Record<string, unknown> = {}) =>
  judgeGapRun({
    exitCode: 0,
    doneLine: DONE,
    report: report(),
    expected,
    ledger: [],
    ...overrides,
  });

describe("the gap gate decides from the recorded results, never from the exit status", () => {
  it("passes a completed run in which a law notices every owned change", () => {
    expect(judge().problems).toEqual([]);
  });

  it("fails a run the tool ended with a non-zero status", () => {
    expect(judge({ exitCode: 3 }).problems).toContain(
      "the gap check exited with status 3",
    );
  });

  it("fails a run with no completed done line", () => {
    expect(judge({ doneLine: "oracle-gaps: done refused" }).problems).toContain(
      'the gap check did not end with "done completed"',
    );
  });

  it("fails a refused or crashed report although results exist on disk", () => {
    expect(
      judge({ report: { status: "refused", cause: "no oracle file" } })
        .problems,
    ).toContain("the gap check wrote no completed results (refused)");
  });

  it("fails a provisional report: a law fails on unchanged code and the tool still exits 0", () => {
    expect(judge({ report: report({ provisional: true }) }).problems).toContain(
      "a law fails on unchanged code (provisional report)",
    );
  });

  it("fails when a baseline oracle file has a failing test", () => {
    const failing = report({
      baseline: [
        {
          file: "tests/oracles/money-units.oracle.ts",
          ordinary: false,
          passed: 8,
          failed: 1,
          skipped: 0,
        },
      ],
    });
    expect(judge({ report: failing }).problems).toContain(
      "tests/oracles/money-units.oracle.ts: 1 test failed on unchanged code",
    );
  });

  it.each([
    ["--only", { only: ["money/index.ts:M1"] }],
    ["--sample", { sample: 5 }],
    ["--diff-base", { diffBase: { rev: "origin/develop" } }],
  ])("fails a partial run made with %s", (_flag, options) => {
    expect(judge({ report: report({ options }) }).problems).toContain(
      "partial run (--only, --sample or --diff-base): not a gate result",
    );
  });

  it("fails when an expected oracle file is missing from the baseline", () => {
    expect(judge({ report: report({ baseline: [] }) }).problems).toContain(
      "tests/oracles/money-units.oracle.ts: not run by the gap check",
    );
  });

  it("fails when an oracle file ran with a skipped test", () => {
    const skipped = report({
      baseline: [
        {
          file: "tests/oracles/money-units.oracle.ts",
          ordinary: false,
          passed: 8,
          failed: 0,
          skipped: 1,
        },
      ],
    });
    expect(judge({ report: skipped }).problems).toContain(
      "tests/oracles/money-units.oracle.ts: 1 test skipped",
    );
  });

  it("fails when a test gives different results on the same input", () => {
    const flaky = report({
      nondeterministic: ["/x/tests/oracles/money-units.oracle.ts > a > b"],
    });
    expect(judge({ report: flaky }).problems).toContain(
      "nondeterministic test: /x/tests/oracles/money-units.oracle.ts > a > b",
    );
  });

  it("fails when an owned source was left out of the run", () => {
    const twoSources = {
      ...expected,
      sources: ["src/money/index.ts", "src/money/metadata.ts"],
    };
    expect(judge({ expected: twoSources }).problems).toContain(
      "src/money/metadata.ts: no owned change was judged",
    );
  });

  it("fails when every change in an owned source is unowned", () => {
    const unowned = report({ results: [result({ outcome: "unowned" })] });
    expect(judge({ report: unowned }).problems).toContain(
      "src/money/index.ts: no owned change was judged",
    );
  });

  it("fails on a change no law notices that the ledger does not list", () => {
    const open = report({
      results: [result({ outcome: "survived", class: "not-infected" })],
    });
    const verdict = judge({ report: open });
    expect(verdict.problems).toEqual([
      "unlisted gap not-infected at src/money/index.ts:10 (money/index.ts:M1): < -> <=",
    ]);
    expect(verdict.unlisted).toHaveLength(1);
  });

  it("counts a crash as a gap, never as a kill", () => {
    const crashed = report({ results: [result({ outcome: "crashed" })] });
    expect(judge({ report: crashed }).problems).toEqual([
      "unlisted gap crashed at src/money/index.ts:10 (money/index.ts:M1): < -> <=",
    ]);
  });

  it("passes when every open gap is listed with the outcome observed", () => {
    const open = report({
      results: [result({ outcome: "survived", class: "not-infected" })],
    });
    const verdict = judge({ report: open, ledger: [entry()] });
    expect(verdict.problems).toEqual([]);
    expect(verdict.listed).toBe(1);
  });

  it("fails when a listed survivor became a crash", () => {
    const crashed = report({ results: [result({ outcome: "crashed" })] });
    expect(judge({ report: crashed, ledger: [entry()] }).problems).toEqual([
      "listed gap changed (money/index.ts:M1): outcome was not-infected, now crashed",
    ]);
  });

  it("fails when a listed gap's change text no longer matches", () => {
    const open = report({
      results: [
        result({
          outcome: "survived",
          class: "not-infected",
          replacement: ">",
        }),
      ],
    });
    expect(judge({ report: open, ledger: [entry()] }).problems).toEqual([
      "listed gap changed (money/index.ts:M1): replacement was <=, now >",
    ]);
  });

  it("fails on a stale ledger entry that a law now notices", () => {
    expect(judge({ ledger: [entry()] }).problems).toEqual([
      "stale ledger entry (a law notices it now, or the code is gone): src/money/index.ts#parse:binary-swap:if ( a < b )",
    ]);
  });

  it("leaves ledger entries of sources outside the run alone", () => {
    const other = entry({ key: "src/other.ts#f:drop-not:if ( ! x )" });
    expect(judge({ ledger: [other] }).problems).toEqual([]);
  });

  it("does not count probe-only code as a gap", () => {
    const probe = report({
      results: [result(), result({ outcome: "survived", probeGuard: true })],
    });
    expect(judge({ report: probe }).problems).toEqual([]);
  });
});

describe("the observed outcome of a result", () => {
  it("is the survivor's class when it has one, otherwise its outcome", () => {
    expect(
      observedOutcome({ outcome: "survived", class: "not-observed" }),
    ).toBe("not-observed");
    expect(observedOutcome({ outcome: "crashed" })).toBe("crashed");
  });
});

describe("the entry the gate drafts for an unlisted gap", () => {
  it("carries the change and its observed outcome and leaves the judgement blank", () => {
    expect(
      ledgerSkeleton(result({ outcome: "survived", class: "not-observed" })),
    ).toEqual({
      key: "src/money/index.ts#parse:binary-swap:if ( a < b )",
      operator: "binary-swap",
      original: "<",
      replacement: "<=",
      outcome: "not-observed",
      law: "",
      class: "",
      reason: "",
      reference: "",
    });
  });
});

describe("the gap check invocation", () => {
  it("names every owned source, the oracle config, a seed, forks and its own output directory", () => {
    expect(
      gapRunArguments({
        workspace: "packages/api",
        sources: ["src/a.ts", "src/b.ts"],
        seed: 20261204,
        out: "/tmp/run-1",
        contexts: 2,
        only: [],
      }),
    ).toEqual([
      "--package",
      "packages/api",
      "--source",
      "src/a.ts,src/b.ts",
      "--config",
      "vitest.oracle.config.mjs",
      "--seed",
      "20261204",
      "--pool",
      "forks",
      "--contexts",
      "2",
      "--out",
      "/tmp/run-1",
    ]);
  });

  it("passes --only through for an exploratory rerun", () => {
    expect(
      gapRunArguments({
        workspace: "packages/api",
        sources: ["src/a.ts"],
        seed: 1,
        out: "/tmp/run-2",
        contexts: 2,
        only: ["a.ts:M3"],
      }).slice(-2),
    ).toEqual(["--only", "a.ts:M3"]);
  });
});
