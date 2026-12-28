import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { compareReports } from "../../../scripts/agent-eval/compare.mjs";
import {
  loadCases,
  resumeTrials,
  runTrials,
} from "../../../scripts/agent-eval/run.mjs";
import { digest, readRows } from "../../../scripts/agent-eval/reports.mjs";

const task = loadCases().find(({ id }) => id === "selector-help");
const help = { tool: "selector_help", args: {}, tag: "help", error: false };

const base = {
  id: "selector-help",
  round: 1,
  profile: "baseline",
  model: "gpt-6.3-astra",
  version: "0.180.0",
  effort: "medium",
  caseHash: digest(task),
  environmentHash: digest("original"),
  trace: [help],
  answer: "0 tests-naming-changes.mjs -- scripts/parser.mjs",
  outcome: "failed",
};

const candidate = {
  ...base,
  profile: "candidate",
  environmentHash: digest("updated"),
};

function plan(profile: typeof base, rounds = 2) {
  const { id, caseHash, environmentHash, effort } = profile;

  return {
    kind: "plan",
    profile: profile.profile,
    effort,
    rounds,
    cases: [{ id, caseHash, environmentHash }],
  };
}

function score(version = base.version) {
  const { answer, effort, model, trace } = base;

  return {
    answer,
    effort,
    model,
    trace,
    version,
    outcome: "clean",
    issues: [],
  };
}

function replay(rounds: number, saved: (typeof base)[] = []) {
  const folder = mkdtempSync(path.join(tmpdir(), "replay-fixture-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const header = plan(base, rounds);

  return {
    plan: header,
    inputs: [{ task, environment: "original" }],
    output: path.join(folder, "report.jsonl"),
    previous: resumeTrials(header, [header, ...saved]),
    jobs: 2,
    runTrial: vi.fn().mockResolvedValue(score()),
  };
}

describe("comparing Astra replay evidence", () => {
  it("stops parallel workers before saving a different Codex CLI version on resume", async () => {
    const run = replay(4, [base]);
    run.runTrial.mockResolvedValueOnce(score("0.181.0"));

    await expect(runTrials(run)).rejects.toThrow(
      /Codex CLI.*0\.180\.0.*0\.181\.0.*--resume/u,
    );
    expect(run.runTrial).toHaveBeenCalledTimes(2);
    expect(readRows(run.output)).toEqual([
      run.plan,
      { ...base, outcome: "clean", issues: [] },
    ]);
  });

  it("pins the first new score even after unavailable trials and keeps the report resumable", async () => {
    const run = replay(3);
    run.jobs = 1;
    run.runTrial
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValueOnce(score())
      .mockResolvedValueOnce(score("0.181.0"));

    await expect(runTrials(run)).rejects.toThrow(/Codex CLI/u);
    expect(resumeTrials(run.plan, readRows(run.output))).toMatchObject([
      { round: 2, version: base.version },
    ]);
  });

  it("writes only missing rounds when the CLI version still matches", async () => {
    const run = replay(3, [base]);

    await expect(runTrials(run)).resolves.toMatchObject({
      clean: 3,
      scored: 3,
    });
    expect(run.runTrial).toHaveBeenCalledTimes(2);
    expect(resumeTrials(run.plan, readRows(run.output))).toMatchObject([
      { round: 1 },
      { round: 2 },
      { round: 3 },
    ]);
  });

  it("resumes only missing or unavailable attempts, including after a failed grade", () => {
    const header = plan(base, 3);
    const first = { ...base, answer: "wrong", outcome: "clean" };
    const second = { ...base, round: 2, outcome: "unavailable" };
    const rows = [header, first, second];

    expect(resumeTrials(header, rows)).toMatchObject([
      { id: base.id, round: 1, outcome: "failed" },
    ]);
    expect(resumeTrials(header, [header])).toEqual([]);
    expect(() => {
      resumeTrials(plan(candidate, 3), rows);
    }).toThrow(/plan/iu);
    expect(() => {
      resumeTrials(header, [...rows, first]);
    }).toThrow(/duplicate/iu);
    expect(() => {
      resumeTrials(header, [header, { ...first, model: "other" }]);
    }).toThrow(/trial/iu);
  });

  it("retains optional token counts on resume without treating absent data as zero", () => {
    const usage = { inputTokens: 240, cachedInputTokens: 20, outputTokens: 14 };

    expect(
      resumeTrials(plan(base), [plan(base), { ...base, usage }]),
    ).toMatchObject([{ usage }]);
    expect(resumeTrials(plan(base), [plan(base), base])[0]).not.toHaveProperty(
      "usage",
    );
  });

  it("counts completions and tool work separately from recoveries and pairs token samples", () => {
    const usage = { inputTokens: 240, cachedInputTokens: 20, outputTokens: 14 };
    const miss = { ...help, tag: "missing", error: true };
    const baseline = { ...base, usage, trace: [miss, help] };
    const updated = { ...candidate, usage: { ...usage, inputTokens: 188 } };

    const result = compareReports(
      [plan(base), baseline, { ...baseline, round: 2 }],
      [plan(candidate), updated, { ...candidate, round: 2, answer: "No" }],
    );

    expect(result.metrics).toEqual({
      base: {
        completed: 2,
        calls: 4,
        errors: 2,
        scored: 2,
        tokenPairs: 1,
        ...usage,
      },
      candidate: {
        completed: 1,
        calls: 2,
        errors: 0,
        scored: 2,
        tokenPairs: 1,
        ...updated.usage,
      },
    });
    expect(result.text).toContain("Tokens from 1 of 2 matched attempts");
  });

  it("allows an explicit prior check only if it reconstructs the exact stored task", () => {
    expect.assert(task);
    const prior = { ...task, check: { ...task.check, answer: ["never"] } };
    const stored = { ...base, caseHash: digest(prior) };
    const left = [plan(stored, 1), stored];
    const right = [plan(candidate, 1), candidate];

    expect(() => compareReports(left, right)).toThrow(/case/u);

    const result = compareReports(left, right, [prior]);

    expect(result.text).toContain("Using current checks");
    expect(result.metrics.base.completed).toBe(1);

    for (const changed of [
      { ...prior, prompt: "Different task" },
      { ...prior, tools: [] },
    ]) {
      const row = { ...base, caseHash: digest(changed) };

      expect(() =>
        compareReports([plan(row, 1), row], right, [changed]),
      ).toThrow(/case/u);
    }
  });

  it("refuses matching interrupted reports and missing plans", () => {
    for (const rows of [
      [base],
      [plan(base), base],
      [
        {
          ...plan(base, 1),
          cases: [
            ...plan(base).cases,
            { id: "new", caseHash: "abc", environmentHash: "def" },
          ],
        },
        base,
      ],
      [plan(base, 1), { ...base, effort: "low" }],
    ]) {
      expect(() => compareReports(rows, rows)).toThrow(
        /report|plan|missing|trial/iu,
      );
    }
  });

  it("regrades the actual trace and answer and pairs out-of-order rounds", () => {
    const result = compareReports(
      [plan(base), { ...base, round: 2, trace: [], outcome: "clean" }, base],
      [
        plan(candidate),
        { ...candidate, trace: [{ ...help, error: true }, help] },
        { ...candidate, round: 2 },
      ],
    );

    expect(result.exitCode).toBe(1);
    expect(result.text).toMatch(/Base\s+1\s+0\s+1\s+0/u);
    expect(result.text).toMatch(/Candidate\s+1\s+1\s+0\s+0/u);
    expect(result.text).toMatch(/Net\s+0\s+\+1\s+-1/u);
    expect(result.text).toContain("selector-help #1 clean -> recovered");
    expect(result.text).not.toContain("parser.mjs");
    expect(
      compareReports(
        [plan(base, 1), { ...base, answer: "wrong" }],
        [plan(candidate, 1), candidate],
      ).exitCode,
    ).toBe(0);
  });

  it("compares only complete pairs and counts unavailable trials on their own side", () => {
    const unavailable = {
      id: base.id,
      round: 1,
      profile: base.profile,
      caseHash: base.caseHash,
      environmentHash: base.environmentHash,
      outcome: "unavailable",
    };

    const result = compareReports(
      [plan(base), unavailable, { ...base, round: 2 }],
      [plan(candidate), candidate, { ...candidate, round: 2 }],
    );

    expect(result.exitCode).toBe(2);
    expect(result.text).toMatch(/Base\s+1\s+0\s+0\s+0\s+1/u);
    expect(result.text).toMatch(/Candidate\s+1\s+0\s+0\s+0/u);
    expect(result.text).toContain("Unscored selector-help #1");
    expect(result.metrics.candidate).toMatchObject({
      scored: 1,
      calls: 1,
      tokenPairs: 0,
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
    });
  });

  it("reports tool failures separately from model failures", () => {
    const broken = {
      ...candidate,
      trace: [{ ...help, error: true }],
      answer:
        "Exit 2. node scripts/verify/tests-naming-changes.mjs -- scripts/parser.mjs",
    };

    const result = compareReports(
      [plan(base, 1), base],
      [plan(candidate, 1), broken],
    );

    expect(result.exitCode).toBe(1);
    expect(result.text).toMatch(/Candidate\s+0\s+0\s+0\s+1\s+0/u);
    expect(result.text).toContain("clean -> tool-failed");
  });

  it("rejects missing, duplicate, stale and mixed rows without printing answers", () => {
    const second = { ...candidate, round: 2 };
    const original = [plan(base), base, { ...base, round: 2 }];

    for (const rows of [
      [],
      [candidate],
      [candidate, candidate],
      [candidate, { ...second, round: 3 }],
      [candidate, { ...second, id: "unknown" }],
      [candidate, { ...second, profile: "other" }],
      [candidate, { ...second, environmentHash: digest("other") }],
      [candidate, { ...second, caseHash: digest("older case") }],
      [candidate, { ...second, trace: [{ tag: "help" }] }],
      [candidate, { ...second, version: "99" }],
      [candidate, { ...second, model: "other" }],
    ]) {
      expect(() =>
        compareReports(original, [plan(candidate), ...rows]),
      ).toThrow(/report|trial|case|plan|version/iu);
    }

    expect(() =>
      compareReports(
        [plan(base, 1), base],
        [plan(candidate, 1), { ...candidate, version: "99" }],
      ),
    ).toThrow(/version/iu);
  });

  it("rejects malformed JSONL at the CLI without echoing the input", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "compare-fixture-"));

    try {
      const file = path.join(folder, "run.jsonl");
      writeFileSync(file, "private diagnostic");

      const result = spawnSync(
        process.execPath,
        ["scripts/agent-eval/compare.mjs", file, file],
        { encoding: "utf-8" },
      );

      expect(result.status).toBe(2);
      expect(result.stderr).not.toContain("private diagnostic");
      expect(result.stderr).toMatch(/report/iu);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
