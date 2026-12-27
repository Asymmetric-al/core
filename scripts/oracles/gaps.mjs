#!/usr/bin/env node

import { spawn } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readWorkspaceLedgers } from "./lib/ledger.mjs";
import {
  ORACLE_CONFIG,
  oracleWorkspaces,
  ownedSource,
  readOracleFile,
  runsOracles,
} from "./lib/oracle-source.mjs";
import { REPOSITORY_SEED } from "./lib/seed.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

const GAP_CLI = "node_modules/@tanstack/oracles/oracle-gaps/index.mjs";
const DONE_COMPLETED = /^oracle-gaps: done completed, \d+ gaps?/;
const CLOSING_OUTCOMES = new Set(["killed", "uncovered"]);
const COMPARED_FIELDS = ["operator", "original", "replacement"];
const WORK_LIMIT_LAW = "bounded work";
const WORK_BUDGET_OUTCOME = "work-budget";
const TIMEOUT_OUTCOME = "timeout";
const TIMEOUT_RERUN_LIMIT = 10;

const folded = (text) => String(text).replaceAll(/\s+/g, " ").trim();

export const observedOutcome = (result) => result.class ?? result.outcome;

export const ledgerSkeleton = (result) => ({
  key: result.key,
  operator: result.operator,
  original: result.original,
  replacement: result.replacement,
  outcome: observedOutcome(result),
  law: "",
  class: "",
  reason: "",
  reference: "",
});

const asDetected = (result) =>
  result.outcome === "uncovered" && result.detectedOutcome !== undefined
    ? { ...result, outcome: result.detectedOutcome }
    : result;

const isOpenGap = (result) =>
  !CLOSING_OUTCOMES.has(result.outcome) && result.probeGuard !== true;

const describeGap = (result) =>
  `${observedOutcome(result)} at ${result.source}:${result.line} (${result.id}): ${folded(result.original)} -> ${folded(result.replacement)}`;

const stoppedByToolAlone = (result) =>
  result.outcome === "killed" &&
  Array.isArray(result.laws) &&
  result.laws.length > 0 &&
  result.laws.every((law) => law === WORK_LIMIT_LAW);

const cutsCounted = (report, kind) => report?.evidence?.[kind] ?? 0;

export function unsettledCuts(report) {
  if (!(cutsCounted(report, "budget") > 0 && cutsCounted(report, "spin") > 0)) {
    return [];
  }

  return (report.results ?? [])
    .filter(stoppedByToolAlone)
    .map((result) => result.id);
}

const soundAlone = (run) =>
  run !== undefined &&
  run.exitCode === 0 &&
  DONE_COMPLETED.test(run.doneLine ?? "") &&
  run.report?.provisional !== true &&
  (run.report?.nondeterministic ?? []).length === 0 &&
  Array.isArray(run.report?.results);

const loopedAlone = (run, id) =>
  soundAlone(run) &&
  cutsCounted(run.report, "budget") === 0 &&
  cutsCounted(run.report, "spin") > 0 &&
  run.report.results.some(
    (result) => result.id === id && stoppedByToolAlone(result),
  );

export async function settleCuts(report, runAlone) {
  const spun = [];

  for (const id of unsettledCuts(report)) {
    if (loopedAlone(await runAlone(id), id)) {
      spun.push(id);
    }
  }

  return spun;
}

function resultsWithBudgetCuts(report, spun) {
  if (!(cutsCounted(report, "budget") > 0)) {
    return report.results;
  }

  return report.results.map((result) =>
    stoppedByToolAlone(result) && !spun.includes(result.id)
      ? { ...result, outcome: WORK_BUDGET_OUTCOME }
      : result,
  );
}

const ranOutOfTime = (result) => asDetected(result).outcome === TIMEOUT_OUTCOME;

function secondResult(run, first) {
  const results = soundAlone(run) ? resultsWithBudgetCuts(run.report, []) : [];

  return results.find(
    (result) =>
      result.id === first.id &&
      result.key === first.key &&
      asDetected(result).outcome !== "uncovered",
  );
}

function timeoutNote({ id }, second, directory) {
  if (second === undefined) {
    return `${id} ran out of time in the full run, and its own run gave no result to judge`;
  }

  if (ranOutOfTime(second)) {
    return `${id} ran out of time in the full run, and again when run alone`;
  }

  return `${id} ran out of time in the full run; run again alone it was ${observedOutcome(asDetected(second))} after ${(second.seconds ?? 0).toFixed(1)} s, and the gate judges that (${path.join(directory, "summary.md")})`;
}

export async function settleTimeouts(report, ledger, runAlone) {
  const listedTimeouts = new Set(
    ledger
      .filter((entry) => entry.outcome === TIMEOUT_OUTCOME)
      .map((entry) => entry.key),
  );

  const late = (report?.results ?? []).filter(
    (result) =>
      ranOutOfTime(result) &&
      result.probeGuard !== true &&
      !listedTimeouts.has(result.key),
  );

  if (late.length > TIMEOUT_RERUN_LIMIT) {
    return {
      report,
      notes: [
        `${late.length} changes ran out of time, more than the ${TIMEOUT_RERUN_LIMIT} the gate runs again; the machine, the tool or a law is too slow, so none was run again`,
      ],
      spun: [],
    };
  }

  const replacements = new Map();
  const notes = [];
  const spun = [];

  for (const first of late) {
    const run = await runAlone(first.id);
    const second = secondResult(run, first);
    notes.push(timeoutNote(first, second, run?.directory));

    if (second !== undefined) {
      replacements.set(first.id, second);

      if (stoppedByToolAlone(second)) {
        spun.push(second.id);
      }
    }
  }

  return replacements.size === 0
    ? { report, notes, spun }
    : {
        report: {
          ...report,
          results: report.results.map(
            (result) => replacements.get(result.id) ?? result,
          ),
        },
        notes,
        spun,
      };
}

function baselineProblems(report, expected) {
  const oracleRuns = (report.baseline ?? []).filter((run) => !run.ordinary);

  const failures = oracleRuns
    .filter((run) => run.failed > 0)
    .map(
      (run) =>
        `${run.file}: ${run.failed} test${run.failed === 1 ? "" : "s"} failed on unchanged code`,
    );

  const coverage = expected.oracleFiles.flatMap((file) => {
    const run = oracleRuns.find((candidate) => candidate.file === file);

    if (run === undefined || run.passed + run.failed === 0) {
      return [`${file}: not run by the gap check`];
    }

    return run.skipped > 0
      ? [`${file}: ${run.skipped} test${run.skipped === 1 ? "" : "s"} skipped`]
      : [];
  });

  const flaky = (report.nondeterministic ?? []).map(
    (test) => `nondeterministic test: ${test}`,
  );

  return [...failures, ...coverage, ...flaky];
}

function ledgerComparison(results, ledger, judgedInFull) {
  const entries = new Map(ledger.map((entry) => [entry.key, entry]));
  const openKeys = new Set();
  const problems = [];
  const unlisted = [];
  let listed = 0;

  for (const result of results.filter(isOpenGap)) {
    openKeys.add(result.key);
    const entry = entries.get(result.key);

    if (entry === undefined) {
      unlisted.push(result);
      problems.push(`unlisted gap ${describeGap(result)}`);
      continue;
    }

    const observed = { ...result, outcome: observedOutcome(result) };

    const changed = ["outcome", ...COMPARED_FIELDS].find(
      (field) => folded(entry[field]) !== folded(observed[field]),
    );

    if (changed === undefined) {
      listed += 1;
    } else {
      problems.push(
        `listed gap changed (${result.id}): ${changed} was ${folded(entry[changed])}, now ${folded(observed[changed])}`,
      );
    }
  }

  if (judgedInFull) {
    for (const entry of ledger) {
      if (!openKeys.has(entry.key)) {
        problems.push(
          `stale ledger entry (a law notices it now, the code is gone, or no oracle owns its file): ${entry.key}`,
        );
      }
    }
  }

  return { problems, unlisted, listed };
}

export function judgeGapRun({
  exitCode,
  doneLine,
  report,
  expected,
  ledger,
  exploratory = false,
  spun,
}) {
  const empty = {
    unlisted: [],
    listed: 0,
    judged: 0,
    noticed: 0,
    budgetCuts: 0,
    timeouts: 0,
  };

  const problems = [];

  if (exitCode !== 0) {
    problems.push(`the gap check exited with status ${exitCode}`);
  }

  if (!DONE_COMPLETED.test(doneLine ?? "")) {
    problems.push('the gap check did not end with "done completed"');
  }

  if (report === undefined || report === null) {
    return {
      ...empty,
      problems: [...problems, "the gap check wrote no results"],
    };
  }

  if (report.status !== undefined || !Array.isArray(report.results)) {
    return {
      ...empty,
      problems: [
        ...problems,
        `the gap check wrote no completed results (${report.status ?? "no results"})`,
      ],
    };
  }

  if (report.provisional === true) {
    problems.push("a law fails on unchanged code (provisional report)");
  }

  const options = report.options ?? {};

  const partial =
    (Array.isArray(options.only) && options.only.length > 0) ||
    options.sample !== undefined ||
    options.diffBase !== undefined;

  if (partial && !exploratory) {
    problems.push(
      "partial run (--only, --sample or --diff-base): not a gate result",
    );
  }

  problems.push(
    ...baselineProblems(report, exploratory ? { oracleFiles: [] } : expected),
  );
  const results = resultsWithBudgetCuts(report, spun).map(asDetected);

  if (exploratory) {
    for (const name of options.only ?? []) {
      if (!results.some(({ id, key }) => name === id || name === key)) {
        problems.push(
          `${name} names no change of this run, so nothing judged it`,
        );
      }
    }
  }

  const owned = results.filter(
    (result) => result.outcome !== "uncovered" && result.probeGuard !== true,
  );

  if (!exploratory) {
    for (const source of expected.sources) {
      if (!owned.some((result) => result.source === source)) {
        problems.push(`${source}: no owned change was judged`);
      }
    }
  }

  const comparison = ledgerComparison(results, ledger, !exploratory);

  return {
    problems: [...problems, ...comparison.problems],
    unlisted: comparison.unlisted,
    listed: comparison.listed,
    judged: owned.length,
    noticed: owned.filter((result) => result.outcome === "killed").length,
    budgetCuts: owned.filter((result) => result.outcome === WORK_BUDGET_OUTCOME)
      .length,
    timeouts: owned.filter((result) => result.outcome === TIMEOUT_OUTCOME)
      .length,
  };
}

export function gapRunArguments({
  workspace,
  sources,
  seed,
  out,
  contexts,
  only,
}) {
  return [
    "--package",
    workspace,
    "--source",
    sources.join(","),
    "--config",
    ORACLE_CONFIG,
    "--seed",
    String(seed),
    "--pool",
    "forks",
    "--contexts",
    String(contexts),
    "--no-store",
    "--out",
    out,
    ...(only.length > 0 ? ["--only", only.join(",")] : []),
  ];
}

export function planGapRun(root, workspace) {
  const problems = [];
  const sources = new Set();

  for (const file of workspace.oracleFiles) {
    for (const property of readOracleFile(root, workspace.dir, file)) {
      problems.push(
        ...property.problems.map((problem) => `${file}: ${problem}`),
      );

      for (const entry of property.owns ?? []) {
        sources.add(ownedSource(entry));
      }
    }
  }

  return {
    oracleFiles: workspace.oracleFiles,
    sources: [...sources].sort(),
    problems,
  };
}

export function parseGapArguments(argv) {
  const flag = argv.findIndex((argument) => /^--only(?:=|$)/u.test(argument));
  const single = flag !== -1;
  const [, inline] = single ? /^--only(?:=(.*))?$/su.exec(argv[flag]) : [];
  const next = argv[flag + 1] ?? "";
  const separate = single && inline === undefined && !next.startsWith("-");
  const rest = single ? argv.toSpliced(flag, separate ? 2 : 1) : argv;
  const separator = rest.indexOf("--");
  const own = separator === -1 ? rest : rest.slice(0, separator);

  return {
    workspaces: own.filter((argument) => !argument.startsWith("-")),
    unread: [
      ...own.filter((argument) => argument.startsWith("-")),
      ...(separator === -1 ? [] : rest.slice(separator + 1)),
    ],
    single,
    only: (separate ? next : (inline ?? "")).split(",").filter(Boolean),
  };
}

function runGapCheck(root, args, logFile) {
  return new Promise((resolve) => {
    const log = createWriteStream(logFile);

    const child = spawn(process.execPath, [path.join(root, GAP_CLI), ...args], {
      cwd: root,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let doneLine = "";
    let pending = "";

    const take = (chunk) => {
      log.write(chunk);
      process.stdout.write(chunk);
      pending += chunk.toString();
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";

      for (const line of lines) {
        if (line.startsWith("oracle-gaps: done ")) {
          doneLine = line.trim();
        }
      }
    };

    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("close", (code) => {
      log.end();
      resolve({ exitCode: code ?? 1, doneLine });
    });
  });
}

function readReport(out) {
  const file = path.join(out, "results.json");

  return existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : undefined;
}

const contextCount = () =>
  Number(process.env.ORACLE_GAPS_CONTEXTS) ||
  Math.min(4, Math.max(2, availableParallelism() - 2));

async function gateWorkspace(root, workspace, only) {
  const plan = planGapRun(root, workspace);
  const ledger = readWorkspaceLedgers(root, workspace);

  const setupProblems = [
    ...plan.problems,
    ...ledger.problems,
    ...(workspace.hasConfig ? [] : [`${ORACLE_CONFIG} is missing`]),
    ...(plan.sources.length === 0 ? ["no oracle owns any source"] : []),
  ];

  if (setupProblems.length > 0) {
    return { problems: setupProblems };
  }

  const out = mkdtempSync(path.join(tmpdir(), "core-oracle-gaps-"));
  console.log(`oracle gaps ${workspace.dir}: output ${out}`);

  const gapRun = (directory, chosen) =>
    runGapCheck(
      root,
      gapRunArguments({
        workspace: workspace.dir,
        sources: plan.sources,
        seed: REPOSITORY_SEED,
        out: directory,
        contexts: contextCount(),
        only: chosen,
      }),
      path.join(directory, "gate.log"),
    );

  const run = await gapRun(out, only);
  const report = readReport(out);
  const exploratory = only.length > 0;
  const unsettled = exploratory ? [] : unsettledCuts(report);

  if (unsettled.length > 0) {
    console.log(
      `oracle gaps ${workspace.dir}: the run had both loops and budget cuts, and its report does not say which change was stopped for which; running ${unsettled.length} change${unsettled.length === 1 ? "" : "s"} alone to see`,
    );
  }

  const runAlone = async (id) => {
    const alone = mkdtempSync(path.join(tmpdir(), "core-oracle-gaps-"));

    return {
      ...(await gapRun(alone, [id])),
      report: readReport(alone),
      directory: alone,
    };
  };

  const spun = exploratory ? [] : await settleCuts(report, runAlone);

  const settled = exploratory
    ? { report, notes: [], spun: [] }
    : await settleTimeouts(report, ledger.gaps, runAlone);

  for (const note of settled.notes) {
    console.log(`oracle gaps ${workspace.dir}: ${note}`);
  }

  const verdict = judgeGapRun({
    ...run,
    report: settled.report,
    expected: plan,
    ledger: ledger.gaps,
    exploratory,
    spun: [...spun, ...settled.spun],
  });

  console.log(
    `oracle gaps ${workspace.dir}: ${verdict.judged} owned changes judged, ${verdict.noticed} noticed by a law, ${verdict.listed} open and listed, ${verdict.unlisted.length} open and unlisted`,
  );

  if (verdict.budgetCuts > 0) {
    console.log(
      `oracle gaps ${workspace.dir}: the gap check stopped ${verdict.budgetCuts} change${verdict.budgetCuts === 1 ? "" : "s"} at its work budget, so no law judged ${verdict.budgetCuts === 1 ? "it" : "them"}; lower the oracle file's generated run count until none is stopped, then rerun for each change's own outcome`,
    );
  }

  if (verdict.timeouts > 0) {
    console.log(
      `oracle gaps ${workspace.dir}: ${verdict.timeouts} change${verdict.timeouts === 1 ? "" : "s"} ran out of time before a law noticed; on a busy machine that says nothing about the oracle, so rerun with --only when it is quiet or read the CI run`,
    );
  }

  if (verdict.unlisted.length > 0) {
    const skeletons = path.join(out, "unlisted-gaps.json");
    writeFileSync(
      skeletons,
      `${JSON.stringify(verdict.unlisted.map(ledgerSkeleton), null, 2)}\n`,
    );
    console.log(
      `oracle gaps ${workspace.dir}: each gap's directive is in ${path.join(out, "summary.md")}, except that the tool lists one in a function no owns entry names under "Uncovered (warnings)" and Core still counts it as open; rerun one with: bun run oracles:gaps ${workspace.dir} -- --only <id>`,
    );
    console.log(
      `oracle gaps ${workspace.dir}: close each gap with a history, an observation or a law; an entry for one that cannot be closed starts from ${skeletons} and needs a law, a class, a reason and a reference`,
    );
  }

  if (only.length > 0) {
    console.log(
      `oracle gaps ${workspace.dir}: partial run, not a gate result; run without --only before calling a gap closed`,
    );
  }

  return verdict;
}

export async function main(
  argv,
  { root = repositoryRoot, gate = gateWorkspace } = {},
) {
  const { workspaces: wanted, unread, single, only } = parseGapArguments(argv);

  if (process.platform === "win32") {
    console.warn(
      "oracle gaps: Core runs the gap check on Linux only (CI or WSL); a result from native Windows is not a gate result",
    );
  }

  const all = oracleWorkspaces(root).filter(runsOracles);
  const unknown = wanted.filter((dir) => !all.some((one) => one.dir === dir));

  if (unknown.length > 0) {
    console.error(`oracle gaps: no oracle workspace at ${unknown.join(", ")}`);

    return 1;
  }

  if (single && (only.length === 0 || wanted.length !== 1)) {
    console.error(
      "oracle gaps: --only reruns named changes of one workspace: bun run oracles:gaps <workspace> -- --only <id>",
    );

    return 1;
  }

  if (unread.length > 0) {
    console.error(
      `oracle gaps: cannot read ${unread.join(" ")}; name several changes with commas: bun run oracles:gaps <workspace> -- --only <id>,<id>`,
    );

    return 1;
  }

  const selected =
    wanted.length > 0 ? all.filter((one) => wanted.includes(one.dir)) : all;

  if (selected.length === 0) {
    console.error("oracle gaps: no oracle workspace found");

    return 1;
  }

  let failed = false;

  for (const workspace of selected) {
    const verdict = await gate(root, workspace, only);

    for (const problem of verdict.problems) {
      console.error(`oracle gaps ${workspace.dir}: FAIL ${problem}`);
    }

    if (verdict.problems.length > 0) {
      failed = true;
    } else {
      console.log(`oracle gaps ${workspace.dir}: pass`);
    }
  }

  return failed ? 1 : 0;
}

const isMain = invokedDirectly(import.meta.url);

if (isMain) {
  process.exit(await main(process.argv.slice(2)));
}
