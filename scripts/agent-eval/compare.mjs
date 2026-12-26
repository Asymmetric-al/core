import { parseArgs } from "node:util";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { index, ranks, readRows } from "./reports.mjs";
import { loadCases, readPriorChecks, summarize } from "./run.mjs";

function display(label, ...values) {
  return [label, ...values]
    .map((value) => String(value).padEnd(13))
    .join("")
    .trimEnd();
}

function delta(count) {
  return count > 0 ? `+${count}` : String(count);
}

function work(pairs, side) {
  const rows = pairs.map((pair) => pair[side]);

  const counted = pairs.filter(
    (pair) => pair.base.usage && pair.candidate.usage,
  );

  const tokens = (field) =>
    counted.length
      ? counted.reduce((sum, pair) => sum + pair[side].usage[field], 0)
      : null;

  return {
    scored: rows.length,
    completed: rows.filter(
      ({ outcome }) => outcome === "clean" || outcome === "recovered",
    ).length,
    calls: rows.reduce((sum, row) => sum + row.trace.length, 0),
    errors: rows.reduce(
      (sum, row) => sum + row.trace.filter((call) => call.error).length,
      0,
    ),
    tokenPairs: counted.length,
    inputTokens: tokens("inputTokens"),
    cachedInputTokens: tokens("cachedInputTokens"),
    outputTokens: tokens("outputTokens"),
  };
}

function workRow(label, metrics) {
  return display(
    label,
    metrics.completed,
    metrics.calls,
    metrics.errors,
    metrics.inputTokens ?? "n/a",
    metrics.cachedInputTokens ?? "n/a",
    metrics.outputTokens ?? "n/a",
  );
}

export function compareReports(baseRows, candidateRows, prior = []) {
  const tasks = new Map(loadCases("everything").map((task) => [task.id, task]));
  const versions = new Set();
  const base = index(baseRows, tasks, versions, { prior });
  const candidate = index(candidateRows, tasks, versions, { prior });

  if (versions.size > 1) {
    throw new Error("Reports use different Codex CLI versions.");
  }

  if (
    base.size !== candidate.size ||
    [...base.keys()].some((key) => !candidate.has(key))
  ) {
    throw new Error("Reports must cover the same cases and rounds.");
  }

  const changes = [];
  const pairs = [];
  const left = [];
  const right = [];

  for (const [key, { outcome: before }] of base) {
    const after = candidate.get(key).outcome;

    if (before === "unavailable" || after === "unavailable") {
      changes.push(`Unscored ${key}`);

      if (before === "unavailable") {
        left.push(before);
      }

      if (after === "unavailable") {
        right.push(after);
      }

      continue;
    }

    pairs.push({ base: base.get(key), candidate: candidate.get(key) });
    left.push(before);
    right.push(after);

    if (before !== after) {
      const direction =
        ranks.indexOf(after) < ranks.indexOf(before)
          ? "Regression"
          : "Improvement";

      changes.push(`${direction} ${key} ${before} -> ${after}`);
    }
  }

  const original = summarize(left);
  const updated = summarize(right);

  const net = ["clean", "recovered", "failed", "toolFailed", "unavailable"].map(
    (key) => delta(updated[key] - original[key]),
  );

  const metrics = {
    base: work(pairs, "base"),
    candidate: work(pairs, "candidate"),
  };

  const lines = [
    ...(prior.length
      ? [
          "Using current checks for both reports. Prior checks verify case identity only.",
        ]
      : []),
    display(
      "Profile",
      "Clean",
      "Recovered",
      "Failed",
      "Tool failed",
      "Unavailable",
    ),
    display(
      "Base",
      original.clean,
      original.recovered,
      original.failed,
      original.toolFailed,
      original.unavailable,
    ),
    display(
      "Candidate",
      updated.clean,
      updated.recovered,
      updated.failed,
      updated.toolFailed,
      updated.unavailable,
    ),
    display("Net", ...net),
    "",
    `Tokens from ${metrics.base.tokenPairs} of ${metrics.base.scored} matched attempts. Cached input is included in input.`,
    display(
      "Profile",
      "Completed",
      "Calls",
      "Tool errors",
      "Input",
      "Cached",
      "Output",
    ),
    workRow("Base", metrics.base),
    workRow("Candidate", metrics.candidate),
    ...changes,
  ];

  const incomplete = original.unavailable || updated.unavailable;

  const score =
    updated.recovered || updated.failed || updated.toolFailed ? 1 : 0;

  return { metrics, text: lines.join("\n"), exitCode: incomplete ? 2 : score };
}

if (invokedDirectly(import.meta.url)) {
  try {
    const { positionals: args, values } = parseArgs({
      allowPositionals: true,
      options: { "prior-checks": { type: "string", multiple: true } },
    });

    if (args.length !== 2) {
      throw new Error(
        "Run node scripts/agent-eval/compare.mjs [--prior-checks FILE] BASE.jsonl CANDIDATE.jsonl",
      );
    }

    const prior = (values["prior-checks"] ?? []).flatMap(readPriorChecks);

    const response = compareReports(
      readRows(args[0]),
      readRows(args[1]),
      prior,
    );

    process.stdout.write(`${response.text}\n`);
    process.exitCode = response.exitCode;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
