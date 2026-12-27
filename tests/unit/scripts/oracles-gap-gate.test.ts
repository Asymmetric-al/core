import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  gapRunArguments,
  judgeGapRun,
  ledgerSkeleton,
  main,
  observedOutcome,
  settleCuts,
  settleTimeouts,
  unsettledCuts,
  parseGapArguments,
  planGapRun,
} from "../../../scripts/oracles/gaps.mjs";
import { readWorkspaceLedgers } from "../../../scripts/oracles/lib/ledger.mjs";
import { oracleWorkspaces } from "../../../scripts/oracles/lib/oracle-source.mjs";

const DONE = "oracle-gaps: done completed, 0 gaps, report /tmp/x/summary.md";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }

  vi.restoreAllMocks();
});

type Files = Record<string, string>;

function repository(files: Files) {
  const root = mkdtempSync(path.join(os.tmpdir(), "oracle-gap-gate-"));
  roots.push(root);

  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }

  return root;
}

const oracleText = (
  id: string,
  owns: string,
) => `import { oracleProperty } from "@tanstack/oracles";

oracleProperty({
  id: "${id}",
  law: {
    statement: "For every amount, the units survive a parse.",
    authority: 'docs/adr/0001-units.md :: "exact units"',
    limits: "Listed currencies only.",
  },
  owns: ${owns},
  histories: { enumerated: [] },
  model: () => 1,
  driver: () => {},
  check: () => ({ kind: "pass" }),
});
`;

const workspaceFiles = (
  dir: string,
  oracles: Files,
  { config = true }: { config?: boolean } = {},
) => {
  const files = {
    [`${dir}/package.json`]: '{ "name": "fixture" }\n',

    ...Object.fromEntries(
      Object.entries(oracles).map(([name, text]) => [
        `${dir}/tests/oracles/${name}`,
        text,
      ]),
    ),
  };

  return config
    ? { ...files, [`${dir}/vitest.oracle.config.mjs`]: "export default {};\n" }
    : files;
};

function quietConsole() {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});

  return vi.spyOn(console, "error").mockImplementation(() => {});
}

const expected = {
  oracleFiles: ["tests/oracles/money-units.oracle.ts"],
  sources: ["src/money/index.ts"],
};

const result = (
  overrides: {
    id?: string;
    key?: string;
    source?: string;
    outcome?: string;
    detectedOutcome?: string;
    class?: string;
    replacement?: string;
    probeGuard?: boolean;
    laws?: string[];
    failedBy?: string[];
    seconds?: number;
  } = {},
) => ({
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

const report = (
  overrides: {
    status?: string;
    provisional?: boolean;
    options?: { only?: string[]; sample?: number; diffBase?: { rev: string } };
    baseline?: {
      file: string;
      ordinary: boolean;
      passed: number;
      failed: number;
      skipped: number;
    }[];
    nondeterministic?: string[];
    results?: unknown[];
    evidence?: Record<string, number>;
  } = {},
) => ({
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

const entry = (
  overrides: { key?: string; outcome?: string; class?: string } = {},
) => ({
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

const judge = (
  overrides: {
    exitCode?: number;
    doneLine?: string;
    report?: unknown;
    expected?: typeof expected;
    ledger?: ReturnType<typeof entry>[];
    exploratory?: boolean;
    spun?: string[];
  } = {},
) =>
  judgeGapRun({
    exitCode: 0,
    doneLine: DONE,
    report: report(),
    expected,
    ledger: [],
    spun: [],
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

  it("fails a run that wrote no results file", () => {
    expect(judge({ report: undefined }).problems).toEqual([
      "the gap check wrote no results",
    ]);
  });

  it("fails a report that carries a status beside its results", () => {
    expect(judge({ report: report({ status: "crashed" }) }).problems).toEqual([
      "the gap check wrote no completed results (crashed)",
    ]);
  });

  it("fails a report with no results list", () => {
    expect(judge({ report: { options: {} } }).problems).toEqual([
      "the gap check wrote no completed results (no results)",
    ]);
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

  it("fails when no oracle reaches any change in an owned source", () => {
    const unreached = report({ results: [result({ outcome: "uncovered" })] });
    expect(judge({ report: unreached }).problems).toEqual([
      "src/money/index.ts: no owned change was judged",
    ]);
  });

  it("keeps a missed change in a helper that owned code calls as an open gap, although the tool only warns about it", () => {
    const helper = report({
      results: [
        result(),
        result({
          id: "money/index.ts:M2",
          key: "src/money/index.ts#helper:binary-swap:if ( a < b )",
          outcome: "uncovered",
          class: "not-judged",
          detectedOutcome: "not-judged",
        }),
        result({
          id: "money/index.ts:M3",
          key: "src/money/index.ts#helper:drop-not:if ( ! c )",
          outcome: "uncovered",
          detectedOutcome: "unreached",
        }),
      ],
    });

    const verdict = judge({ report: helper });
    expect(verdict.problems).toEqual([
      "unlisted gap not-judged at src/money/index.ts:10 (money/index.ts:M2): < -> <=",
      "unlisted gap unreached at src/money/index.ts:10 (money/index.ts:M3): < -> <=",
    ]);
    expect(verdict.judged).toBe(3);
    expect(verdict.unlisted.map(ledgerSkeleton)).toEqual([
      expect.objectContaining({ outcome: "not-judged" }),
      expect.objectContaining({ outcome: "unreached" }),
    ]);
  });

  it("accepts a helper's missed change that the ledger lists with the outcome detected", () => {
    const helper = report({
      results: [result({ outcome: "uncovered", detectedOutcome: "unreached" })],
    });

    const verdict = judge({
      report: helper,
      ledger: [entry({ outcome: "unreached" })],
    });

    expect(verdict.problems).toEqual([]);
    expect(verdict.listed).toBe(1);
  });

  it("counts the changes that ran out of time, which are gaps and never kills", () => {
    const late = report({
      results: [
        result(),
        result({
          id: "money/index.ts:M2",
          key: "src/money/index.ts#parse:drop-not:if ( ! c )",
          outcome: "timeout",
        }),
      ],
    });

    const verdict = judge({ report: late });
    expect(verdict.problems).toEqual([
      "unlisted gap timeout at src/money/index.ts:10 (money/index.ts:M2): < -> <=",
    ]);
    expect(verdict.timeouts).toBe(1);
    expect(verdict.noticed).toBe(1);
  });

  it("counts a helper's change that ran out of time as a timeout, although the tool only warns about it", () => {
    const late = report({
      results: [result({ outcome: "uncovered", detectedOutcome: "timeout" })],
    });

    const verdict = judge({ report: late });
    expect(verdict.problems).toEqual([
      "unlisted gap timeout at src/money/index.ts:10 (money/index.ts:M1): < -> <=",
    ]);
    expect(verdict.timeouts).toBe(1);
    expect(verdict.noticed).toBe(0);
  });

  it("keeps a helper's change that only failing laws reached as an open gap, in a run that fails for those laws too", () => {
    const failing = report({
      provisional: true,
      results: [
        result({
          outcome: "uncovered",
          detectedOutcome: "not-judged",
          failedBy: ["money.oracle.ts > exact units"],
        }),
      ],
    });

    const verdict = judge({ report: failing });
    expect(verdict.problems).toEqual([
      "a law fails on unchanged code (provisional report)",
      "unlisted gap not-judged at src/money/index.ts:10 (money/index.ts:M1): < -> <=",
    ]);
    expect(verdict.noticed).toBe(0);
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

  it.each([
    "crashed",
    "framework-error",
    "setup-error",
    "unreached",
    "agreement-only-kill",
    "random-only-kill",
    "unregistered-kill",
    "blocked",
    "does-not-apply",
  ])("counts %s as a gap, never as a kill", (outcome) => {
    const verdict = judge({
      report: report({ results: [result({ outcome })] }),
    });

    expect(verdict.problems).toEqual([
      `unlisted gap ${outcome} at src/money/index.ts:10 (money/index.ts:M1): < -> <=`,
    ]);
    expect(verdict.noticed).toBe(0);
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
      "stale ledger entry (a law notices it now, the code is gone, or no oracle owns its file): src/money/index.ts#parse:binary-swap:if ( a < b )",
    ]);
  });

  it("fails on a ledger entry whose file no oracle owns any more", () => {
    const other = entry({ key: "src/other.ts#f:drop-not:if ( ! x )" });
    expect(judge({ ledger: [other] }).problems).toEqual([
      "stale ledger entry (a law notices it now, the code is gone, or no oracle owns its file): src/other.ts#f:drop-not:if ( ! x )",
    ]);
  });

  it("leaves the ledger alone in an exploratory run, which judges only the changes it was given", () => {
    const partial = report({ options: { only: ["money/index.ts:M1"] } });
    const other = entry({ key: "src/other.ts#f:drop-not:if ( ! x )" });
    expect(
      judge({ report: partial, ledger: [entry(), other], exploratory: true })
        .problems,
    ).toEqual([]);
  });

  it("fails an exploratory run that names a change the run does not have, by its id or its key", () => {
    const { id, key } = result();

    const verdict = judge({
      report: report({ options: { only: [id, key, "money/index.ts:M9"] } }),
      exploratory: true,
    });

    expect(verdict.problems).toEqual([
      "money/index.ts:M9 names no change of this run, so nothing judged it",
    ]);
  });

  it("does not count probe-only code as a gap", () => {
    const probe = report({
      results: [result(), result({ outcome: "survived", probeGuard: true })],
    });

    expect(judge({ report: probe }).problems).toEqual([]);
  });
});

describe("a change the tool cut for doing too much work was judged by no law", () => {
  const other = result({
    id: "money/index.ts:M2",
    key: "src/money/index.ts#parse:drop-not:if ( ! exact )",
    laws: ["exact units"],
  });

  const cut = (laws: string[]) => result({ laws });

  const overBudget = (results: unknown[], budget = 1) =>
    report({ evidence: { budget, spin: 0 }, results });

  it("counts a work-budget cut as an open gap, never as noticed", () => {
    const verdict = judge({
      report: overBudget([other, cut(["bounded work"])]),
    });

    expect(verdict.problems).toEqual([
      "unlisted gap work-budget at src/money/index.ts:10 (money/index.ts:M1): < -> <=",
    ]);
    expect(verdict.noticed).toBe(1);
    expect(verdict.unlisted.map(ledgerSkeleton)).toEqual([
      expect.objectContaining({ outcome: "work-budget" }),
    ]);
  });

  it("accepts a work-budget cut the ledger lists with that outcome", () => {
    const verdict = judge({
      report: overBudget([other, cut(["bounded work"])]),
      ledger: [entry({ outcome: "work-budget", class: "tool-limitation" })],
    });

    expect(verdict.problems).toEqual([]);
    expect(verdict.listed).toBe(1);
  });

  it("keeps a kill that a law of the oracle shares with the built-in law", () => {
    const verdict = judge({
      report: overBudget([cut(["bounded work", "exact units"])]),
    });

    expect(verdict.problems).toEqual([]);
    expect(verdict.noticed).toBe(1);
  });

  it("keeps a loop the tool stopped when no copy passed the work budget", () => {
    const verdict = judge({
      report: report({
        evidence: { budget: 0, spin: 1 },
        results: [cut(["bounded work"])],
      }),
    });

    expect(verdict.problems).toEqual([]);
    expect(verdict.noticed).toBe(1);
  });

  it("reads a report without the evidence counts as it did before", () => {
    expect(
      judge({ report: report({ results: [cut(["bounded work"])] }) }).problems,
    ).toEqual([]);
  });
});

describe("a run that had both a loop and a budget cut does not say which change was stopped for which", () => {
  const stopped = (id: string) =>
    result({
      id,
      key: `src/money/index.ts#parse:binary-swap:${id}`,
      laws: ["bounded work"],
    });

  const BUDGET_CUT = "money/index.ts:M1";
  const LOOP = "money/index.ts:M3";

  const judgedByALaw = result({
    id: "money/index.ts:M2",
    key: "src/money/index.ts#parse:drop-not:if ( ! exact )",
    laws: ["bounded work", "exact units"],
  });

  const mixed = report({
    evidence: { budget: 1, spin: 1 },
    results: [stopped(BUDGET_CUT), judgedByALaw, stopped(LOOP)],
  });

  const alone = (id: string, evidence: Record<string, number>) => ({
    exitCode: 0,
    doneLine: DONE,
    report: report({
      options: { only: [id] },
      evidence,
      results: [stopped(id)],
    }),
  });

  it("names each change the tool alone stopped", () => {
    expect(unsettledCuts(mixed)).toEqual([BUDGET_CUT, LOOP]);
  });

  it("names none when the run had only budget cuts, only loops, or no counts", () => {
    const only = (evidence: Record<string, number> | undefined) =>
      z
        .array(z.string())
        .parse(unsettledCuts(report({ evidence, results: [stopped(LOOP)] })));

    expect(only({ budget: 2, spin: 0 })).toEqual([]);
    expect(only({ budget: 0, spin: 2 })).toEqual([]);
    expect(only(undefined)).toEqual([]);
  });

  it("runs each one alone and keeps those its own run shows looping", async () => {
    const asked: string[] = [];

    const spun = await settleCuts(mixed, async (id: string) => {
      asked.push(id);

      return alone(
        id,
        id === LOOP ? { budget: 0, spin: 1 } : { budget: 1, spin: 0 },
      );
    });

    expect(asked).toEqual([BUDGET_CUT, LOOP]);
    expect(spun).toEqual([LOOP]);
  });

  it("runs nothing again when the report already tells them apart", async () => {
    const rerun = vi.fn();

    const spun = await settleCuts(
      report({
        evidence: { budget: 0, spin: 1 },
        results: [stopped(LOOP)],
      }),
      rerun,
    );

    expect(spun).toEqual([]);
    expect(rerun).not.toHaveBeenCalled();
  });

  it("keeps reading a change as a budget cut when its own run failed, wrote nothing, or judged it another way", async () => {
    const answers = new Map(
      Object.entries({
        [BUDGET_CUT]: {
          ...alone(BUDGET_CUT, { budget: 0, spin: 1 }),
          exitCode: 1,
        },
        [LOOP]: { exitCode: 0, doneLine: DONE, report: undefined },
      }),
    );

    await expect(
      settleCuts(mixed, async (id: string) => answers.get(id)),
    ).resolves.toEqual([]);

    const survived = {
      ...alone(LOOP, { budget: 0, spin: 1 }),
      report: report({
        evidence: { budget: 0, spin: 1 },
        results: [result({ id: LOOP, outcome: "survived" })],
      }),
    };

    await expect(
      settleCuts(mixed, async (id: string) =>
        id === LOOP ? survived : alone(id, { budget: 1, spin: 0 }),
      ),
    ).resolves.toEqual([]);
  });

  it.each([
    ["is provisional", { provisional: true }],
    [
      "has a test that gives different results on the same input",
      { nondeterministic: ["money.oracle.ts > exact units"] },
    ],
  ])(
    "keeps reading a change as a budget cut when its own run %s",
    async (_label, flaw) => {
      const solo = alone(LOOP, { budget: 0, spin: 1 });

      const spun = await settleCuts(mixed, async (id: string) =>
        id === LOOP
          ? { ...solo, report: { ...solo.report, ...flaw } }
          : alone(id, { budget: 1, spin: 0 }),
      );

      expect(spun).toEqual([]);
    },
  );

  it("keeps the kill of a change its own run showed looping, and counts the other as a budget cut", () => {
    const verdict = judgeGapRun({
      exitCode: 0,
      doneLine: DONE,
      report: mixed,
      expected,
      ledger: [],
      spun: [LOOP],
    });

    expect(verdict.problems).toEqual([
      `unlisted gap work-budget at src/money/index.ts:10 (${BUDGET_CUT}): < -> <=`,
    ]);
    expect(verdict.noticed).toBe(2);
    expect(verdict.budgetCuts).toBe(1);
  });

  it("reads every such change as a budget cut until its own run says otherwise", () => {
    const verdict = judge({ report: mixed });
    expect(verdict.noticed).toBe(1);
    expect(verdict.budgetCuts).toBe(2);
  });
});

describe("a change that ran out of time is run once more, alone, and judged on that run", () => {
  const LATE = "money/index.ts:M1";

  const late = result({ outcome: "uncovered", detectedOutcome: "timeout" });

  const helped = (detectedOutcome: string) =>
    result({ outcome: "uncovered", detectedOutcome, seconds: 1.3 });

  const listed = entry({ outcome: "framework-error" });

  const alone = (
    second: ReturnType<typeof result>,
    flaw: Parameters<typeof report>[0] = {},
  ) => ({
    directory: "/tmp/alone",
    exitCode: 0,
    doneLine: DONE,
    report: report({
      options: { only: [second.id] },
      results: [second],
      ...flaw,
    }),
  });

  const settle = async (
    first: ReturnType<typeof report>,
    ledger: ReturnType<typeof entry>[],
    answer: unknown,
  ) => {
    const asked: string[] = [];

    const settled = await settleTimeouts(first, ledger, async (id: string) => {
      asked.push(id);

      return answer;
    });

    return {
      asked,
      settled,
      verdict: judge({
        report: settled.report,
        ledger,
        spun: settled.spun.map(String),
      }),
    };
  };

  it("passes a listed gap whose own run shows the listed outcome, and says what it did", async () => {
    const first = report({ results: [late] });
    expect(judge({ report: first, ledger: [listed] }).problems).toEqual([
      "listed gap changed (money/index.ts:M1): outcome was framework-error, now timeout",
    ]);

    const { asked, settled, verdict } = await settle(
      first,
      [listed],
      alone(helped("framework-error")),
    );

    expect(asked).toEqual([LATE]);
    expect(settled.notes).toEqual([
      "money/index.ts:M1 ran out of time in the full run; run again alone it was framework-error after 1.3 s, and the gate judges that (/tmp/alone/summary.md)",
    ]);
    expect(verdict.problems).toEqual([]);
    expect(verdict.listed).toBe(1);
    expect(verdict.timeouts).toBe(0);
    expect(first.results).toEqual([late]);
  });

  it("fails a listed gap that runs out of time again, after one more run and no third", async () => {
    const { asked, settled, verdict } = await settle(
      report({ results: [late] }),
      [listed],
      alone(late),
    );

    expect(asked).toEqual([LATE]);
    expect(settled.notes).toEqual([
      "money/index.ts:M1 ran out of time in the full run, and again when run alone",
    ]);
    expect(verdict.problems).toEqual([
      "listed gap changed (money/index.ts:M1): outcome was framework-error, now timeout",
    ]);
    expect(verdict.timeouts).toBe(1);
  });

  it("fails a listed gap whose own run shows another outcome", async () => {
    const { verdict } = await settle(
      report({ results: [late] }),
      [listed],
      alone(helped("not-judged")),
    );

    expect(verdict.problems).toEqual([
      "listed gap changed (money/index.ts:M1): outcome was framework-error, now not-judged",
    ]);
  });

  it("fails the entry of a listed gap that a law notices in its own run", async () => {
    const { verdict } = await settle(
      report({ results: [late] }),
      [listed],
      alone(result({ laws: ["exact units"] })),
    );

    expect(verdict.problems).toEqual([
      expect.stringContaining("stale ledger entry"),
    ]);
  });

  it("keeps an unlisted change that no law notices in its own run as an unlisted gap", async () => {
    const { asked, verdict } = await settle(
      report({ results: [result({ outcome: "timeout" })] }),
      [],
      alone(result({ outcome: "survived", class: "not-observed" })),
    );

    expect(asked).toEqual([LATE]);
    expect(verdict.problems).toEqual([
      "unlisted gap not-observed at src/money/index.ts:10 (money/index.ts:M1): < -> <=",
    ]);
  });

  it("counts an unlisted change as noticed only when a law notices it in its own run", async () => {
    const { verdict } = await settle(
      report({ results: [result({ outcome: "timeout" })] }),
      [],
      alone(result({ laws: ["exact units"] })),
    );

    expect(verdict.problems).toEqual([]);
    expect(verdict.noticed).toBe(1);
  });

  it("reads a change its own run stopped at the work budget as a work-budget gap, never as noticed", async () => {
    const { verdict } = await settle(
      report({ results: [result({ outcome: "timeout" })] }),
      [],
      alone(result({ laws: ["bounded work"] }), {
        evidence: { budget: 1, spin: 0 },
      }),
    );

    expect(verdict.problems).toEqual([
      "unlisted gap work-budget at src/money/index.ts:10 (money/index.ts:M1): < -> <=",
    ]);
    expect(verdict.noticed).toBe(0);
  });

  it("keeps the kill of a change its own run stopped for looping, when the full run also had a budget cut", async () => {
    const cut = result({
      id: "money/index.ts:M2",
      key: "src/money/index.ts#b",
      laws: ["bounded work"],
    });

    const { settled, verdict } = await settle(
      report({
        evidence: { budget: 1, spin: 0 },
        results: [result({ outcome: "timeout" }), cut],
      }),
      [],
      alone(result({ laws: ["bounded work"] }), {
        evidence: { budget: 0, spin: 1 },
      }),
    );

    expect(settled.spun).toEqual([LATE]);
    expect(verdict.budgetCuts).toBe(1);
    expect(verdict.noticed).toBe(1);
    expect(verdict.problems).toEqual([
      "unlisted gap work-budget at src/money/index.ts:10 (money/index.ts:M2): < -> <=",
    ]);
  });

  it.each([
    ["wrote nothing", { exitCode: 0, doneLine: DONE, report: undefined }],
    ["failed", { ...alone(helped("framework-error")), exitCode: 1 }],
    [
      "did not complete",
      {
        ...alone(helped("framework-error")),
        doneLine: "oracle-gaps: done refused",
      },
    ],
    ["is provisional", alone(helped("framework-error"), { provisional: true })],
    [
      "has a test that gives different results on the same input",
      alone(helped("framework-error"), {
        nondeterministic: ["money.oracle.ts > exact units"],
      }),
    ],
    [
      "does not have the change",
      alone(helped("framework-error"), { results: [] }),
    ],
    [
      "has another change under its id",
      alone(
        { ...helped("framework-error"), key: "src/other.ts#f:drop-not:x" },
        {},
      ),
    ],
    ["says no law covers the change", alone(result({ outcome: "uncovered" }))],
  ])("keeps the timeout when its own run %s", async (_label, answer) => {
    const { settled, verdict } = await settle(
      report({ results: [late] }),
      [listed],
      answer,
    );

    expect(settled.notes).toEqual([
      "money/index.ts:M1 ran out of time in the full run, and its own run gave no result to judge",
    ]);
    expect(verdict.problems).toEqual([
      "listed gap changed (money/index.ts:M1): outcome was framework-error, now timeout",
    ]);
  });

  it("runs nothing again for a change that finished, one listed as a timeout, or probe-only code", async () => {
    const asTimeout = entry({ outcome: "timeout", class: "tool-limitation" });

    const { asked, settled, verdict } = await settle(
      report({
        results: [
          late,
          result({ id: "money/index.ts:M2", key: "src/money/index.ts#b" }),
          result({
            id: "money/index.ts:M3",
            key: "src/money/index.ts#c",
            outcome: "timeout",
            probeGuard: true,
          }),
        ],
      }),
      [asTimeout],
      undefined,
    );

    expect(asked).toEqual([]);
    expect(settled.notes).toEqual([]);
    expect(verdict.problems).toEqual([]);
    expect(verdict.listed).toBe(1);
  });

  const manyLate = (count: number) =>
    report({
      results: Array.from({ length: count }, (_unused, index) =>
        result({
          id: `money/index.ts:M${index}`,
          key: `src/money/index.ts#parse:${index}`,
          outcome: "timeout",
        }),
      ),
    });

  it("runs up to ten changes again", async () => {
    const { asked } = await settle(manyLate(10), [], undefined);
    expect(asked).toHaveLength(10);
  });

  it("runs none again when more than ten ran out of time, says so, and fails on each", async () => {
    const { asked, settled, verdict } = await settle(
      manyLate(11),
      [],
      undefined,
    );

    expect(asked).toEqual([]);
    expect(settled.notes).toEqual([
      "11 changes ran out of time, more than the 10 the gate runs again; the machine, the tool or a law is too slow, so none was run again",
    ]);
    expect(verdict.problems).toHaveLength(11);
  });

  it("leaves a run that wrote no results to the gate", async () => {
    await expect(
      settleTimeouts(undefined, [], async () => undefined),
    ).resolves.toEqual({ report: undefined, notes: [], spun: [] });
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
  it("names every owned source, the oracle config, a seed, forks and its own output directory, and reuses no earlier run", () => {
    expect(
      gapRunArguments({
        workspace: "packages/api",
        sources: ["src/a.ts", "src/b.ts"],
        seed: 20_261_204,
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
      "--no-store",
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

describe("the gate's own arguments", () => {
  it("reads the workspaces before -- and the ids after --only", () => {
    expect(
      parseGapArguments(["packages/api", "--", "--only", "a.ts:M3,b.ts:M1"]),
    ).toEqual({
      workspaces: ["packages/api"],
      single: true,
      unread: [],
      only: ["a.ts:M3", "b.ts:M1"],
    });
  });

  it("gates every workspace in full when nothing is named", () => {
    expect(parseGapArguments([])).toEqual({
      workspaces: [],
      single: false,
      unread: [],
      only: [],
    });
  });

  it("drops an empty name that a trailing comma leaves", () => {
    expect(
      parseGapArguments(["packages/api", "--", "--only", "a.ts:M3,"]).only,
    ).toEqual(["a.ts:M3"]);
  });

  it.each([
    [["packages/api", "--", "--only=a.ts:M3"]],
    [["packages/api", "--only", "a.ts:M3"]],
    [["--only", "a.ts:M3", "packages/api"]],
  ])("reads the ids of --only as written in %j", (argv) => {
    expect(parseGapArguments(argv)).toEqual({
      workspaces: ["packages/api"],
      single: true,
      unread: [],
      only: ["a.ts:M3"],
    });
  });
});

describe("the gate's plan for a workspace", () => {
  it("gathers the owned sources of every oracle file, each once, in order", () => {
    const root = repository(
      workspaceFiles("packages/p", {
        "b.oracle.ts": oracleText("b.law", '["src/z.ts#f", "src/a.ts#g"]'),
        "a.oracle.ts": oracleText("a.law", '["src/a.ts#h", "src/m.ts"]'),
      }),
    );

    const [workspace] = oracleWorkspaces(root);
    expect(planGapRun(root, workspace)).toEqual({
      oracleFiles: ["tests/oracles/a.oracle.ts", "tests/oracles/b.oracle.ts"],
      sources: ["src/a.ts", "src/m.ts", "src/z.ts"],
      problems: [],
    });
  });

  it("reports a property it cannot read under the property's file", () => {
    const root = repository(
      workspaceFiles("packages/p", {
        "a.oracle.ts": oracleText("a.law", '["src/a.ts#h"]'),
        "b.oracle.ts": oracleText("b.law", "[]"),
      }),
    );

    const [workspace] = oracleWorkspaces(root);
    expect(planGapRun(root, workspace).problems).toEqual([
      "tests/oracles/b.oracle.ts: line 3: owns must be a non-empty list of string literals",
    ]);
  });
});

describe("the gate reads every ledger of the workspace", () => {
  const ledgerText = (...gaps: unknown[]) =>
    JSON.stringify({ version: 1, gaps });

  const threeOracles = (ledgers: Files) =>
    repository({
      ...workspaceFiles("packages/p", {
        "a.oracle.ts": oracleText("a.law", '["src/a.ts#f"]'),
        "b.oracle.ts": oracleText("b.law", '["src/b.ts#g"]'),
        "c.oracle.ts": oracleText("c.law", '["src/c.ts#h"]'),
      }),
      ...Object.fromEntries(
        Object.entries(ledgers).map(([name, text]) => [
          `packages/p/tests/oracles/${name}`,
          text,
        ]),
      ),
    });

  const read = (root: string) =>
    readWorkspaceLedgers(root, oracleWorkspaces(root)[0]);

  it("joins the entries of each oracle file's ledger and skips a file with none", () => {
    const ledgers = read(
      threeOracles({
        "a.oracle.gaps.json": ledgerText(entry({ key: "src/a.ts#f:one" })),
        "b.oracle.gaps.json": ledgerText(entry({ key: "src/b.ts#g:two" })),
      }),
    );

    expect(ledgers.problems).toEqual([]);
    expect(ledgers.gaps.map((gap: { key: string }) => gap.key)).toEqual([
      "src/a.ts#f:one",
      "src/b.ts#g:two",
    ]);
  });

  it("refuses a gap that two ledgers list", () => {
    const ledgers = read(
      threeOracles({
        "a.oracle.gaps.json": ledgerText(entry({ key: "src/a.ts#f:one" })),
        "b.oracle.gaps.json": ledgerText(entry({ key: "src/a.ts#f:one" })),
      }),
    );

    expect(ledgers.problems).toEqual([
      "tests/oracles/b.oracle.gaps.json: src/a.ts#f:one is already listed in tests/oracles/a.oracle.gaps.json",
    ]);
    expect(ledgers.gaps).toHaveLength(1);
  });

  it("reports a malformed ledger under its file", () => {
    const ledgers = read(
      threeOracles({
        "a.oracle.gaps.json": JSON.stringify({ version: 2, gaps: [] }),
      }),
    );

    expect(ledgers.problems).toEqual([
      "tests/oracles/a.oracle.gaps.json: the ledger version must be 1",
    ]);
  });
});

describe("the gate's exit status", () => {
  const twoWorkspaces = () =>
    repository({
      ...workspaceFiles("packages/a", {
        "a.oracle.ts": oracleText("a.law", '["src/a.ts#f"]'),
      }),
      ...workspaceFiles("packages/b", {
        "b.oracle.ts": oracleText("b.law", '["src/b.ts#g"]'),
      }),
    });

  it("is 0 when every workspace passes, and each one was gated", async () => {
    quietConsole();
    const gated: string[] = [];

    const status = await main([], {
      root: twoWorkspaces(),
      gate: async (_root, workspace: { dir: string }) => {
        gated.push(workspace.dir);

        return { problems: [] };
      },
    });

    expect(status).toBe(0);
    expect(gated).toEqual(["packages/a", "packages/b"]);
  });

  it("is 1 when one workspace has a problem, and the later one is still gated", async () => {
    const errors = quietConsole();
    const gated: string[] = [];

    const status = await main([], {
      root: twoWorkspaces(),
      gate: async (_root, workspace: { dir: string }) => {
        gated.push(workspace.dir);

        return {
          problems: workspace.dir === "packages/a" ? ["unlisted gap x"] : [],
        };
      },
    });

    expect(status).toBe(1);
    expect(gated).toEqual(["packages/a", "packages/b"]);
    expect(errors.mock.calls).toEqual([
      ["oracle gaps packages/a: FAIL unlisted gap x"],
    ]);
  });

  it("gates only the workspace that was named, with the ids after --only", async () => {
    quietConsole();
    const gated: unknown[] = [];

    const status = await main(["packages/b", "--", "--only", "b.ts:M1"], {
      root: twoWorkspaces(),
      gate: async (_root, workspace: { dir: string }, only) => {
        gated.push([workspace.dir, only]);

        return { problems: [] };
      },
    });

    expect(status).toBe(0);
    expect(gated).toEqual([["packages/b", ["b.ts:M1"]]]);
  });

  it("does not gate a workspace that holds only a leftover ledger, which the structure check reports", async () => {
    quietConsole();
    const gated: string[] = [];

    const status = await main([], {
      root: repository({
        ...workspaceFiles("packages/a", {
          "a.oracle.ts": oracleText("a.law", '["src/a.ts#f"]'),
        }),
        "packages/q/package.json": '{ "name": "q" }\n',
        "packages/q/tests/oracles/gone.oracle.gaps.json":
          '{ "version": 1, "gaps": [] }\n',
      }),
      gate: async (_root, workspace: { dir: string }) => {
        gated.push(workspace.dir);

        return { problems: [] };
      },
    });

    expect(status).toBe(0);
    expect(gated).toEqual(["packages/a"]);
  });

  it("is 1 for a path that is no oracle workspace, and gates nothing", async () => {
    const errors = quietConsole();
    const gated: string[] = [];

    const status = await main(["packages/none"], {
      root: twoWorkspaces(),
      gate: async (_root, workspace: { dir: string }) => {
        gated.push(workspace.dir);

        return { problems: [] };
      },
    });

    expect(status).toBe(1);
    expect(gated).toEqual([]);
    expect(errors.mock.calls).toEqual([
      ["oracle gaps: no oracle workspace at packages/none"],
    ]);
  });

  it.each([
    { named: "no workspace", argv: ["--", "--only", "a.ts:M3"] },
    {
      named: "no workspace, after Bun dropped the separator",
      argv: ["--only", "a.ts:M3"],
    },
    {
      named: "two workspaces",
      argv: ["packages/a", "packages/b", "--", "--only", "a.ts:M3"],
    },
    { named: "no id", argv: ["packages/a", "--", "--only"] },
    { named: "an empty id", argv: ["packages/a", "--", "--only="] },
    {
      named: "another flag where the id belongs",
      argv: ["packages/a", "--", "--only", "--verbose"],
    },
  ])("is 1 for --only with $named, and gates nothing", async ({ argv }) => {
    const errors = quietConsole();
    const gated: string[] = [];

    const status = await main(argv, {
      root: twoWorkspaces(),
      gate: async (_root, workspace: { dir: string }) => {
        gated.push(workspace.dir);

        return { problems: [] };
      },
    });

    expect(status).toBe(1);
    expect(gated).toEqual([]);
    expect(errors.mock.calls).toEqual([
      [
        "oracle gaps: --only reruns named changes of one workspace: bun run oracles:gaps <workspace> -- --only <id>",
      ],
    ]);
  });

  it.each([
    {
      argv: ["packages/a", "--", "--only=a.ts:M3", "--only=a.ts:M4"],
      unread: "--only=a.ts:M4",
    },
    {
      argv: ["packages/a", "--", "--only", "a.ts:M3", "--only", "a.ts:M4"],
      unread: "--only a.ts:M4",
    },
    {
      argv: ["packages/a", "--", "--only", "a.ts:M3", "a.ts:M4"],
      unread: "a.ts:M4",
    },
    { argv: ["packages/a", "--verbose"], unread: "--verbose" },
  ])(
    "is 1 for $argv, whose $unread it would not judge, and gates nothing",
    async ({ argv, unread }) => {
      const errors = quietConsole();
      const gated: string[] = [];

      const status = await main(argv, {
        root: twoWorkspaces(),
        gate: async (_root, workspace: { dir: string }) => {
          gated.push(workspace.dir);

          return { problems: [] };
        },
      });

      expect(status).toBe(1);
      expect(gated).toEqual([]);
      expect(errors.mock.calls).toEqual([
        [
          `oracle gaps: cannot read ${unread}; name several changes with commas: bun run oracles:gaps <workspace> -- --only <id>,<id>`,
        ],
      ]);
    },
  );

  it("is 1 when the repository holds no oracle workspace", async () => {
    const errors = quietConsole();
    const root = repository({ "packages/p/package.json": "{}\n" });
    await expect(main([], { root })).resolves.toBe(1);
    expect(errors.mock.calls).toEqual([
      ["oracle gaps: no oracle workspace found"],
    ]);
  });
});

describe("the gate stops before the tool runs when a workspace is not ready", () => {
  const oneOracle = { "a.oracle.ts": oracleText("a.law", '["src/a.ts#f"]') };

  it.each([
    [
      "has no oracle configuration",
      workspaceFiles("packages/p", oneOracle, { config: false }),
      "vitest.oracle.config.mjs is missing",
    ],
    [
      "holds a malformed ledger",
      {
        ...workspaceFiles("packages/p", oneOracle),
        "packages/p/tests/oracles/a.oracle.gaps.json": JSON.stringify({
          version: 2,
          gaps: [],
        }),
      },
      "tests/oracles/a.oracle.gaps.json: the ledger version must be 1",
    ],
    [
      "holds an oracle whose owned code the gate cannot read",
      workspaceFiles("packages/p", {
        "a.oracle.ts": oracleText("a.law", "[]"),
      }),
      "tests/oracles/a.oracle.ts: line 3: owns must be a non-empty list of string literals",
    ],
  ])("fails a workspace that %s", async (_case, files, message) => {
    const errors = quietConsole();
    await expect(main([], { root: repository(files) })).resolves.toBe(1);
    expect(errors.mock.calls.flat()).toContain(
      `oracle gaps packages/p: FAIL ${message}`,
    );
  });
});
