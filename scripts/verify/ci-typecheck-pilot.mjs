import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, stripVTControlCharacters } from "node:util";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ROOT_TYPECHECK = "//#typecheck:programs";

export function compareTypecheckPlans(summary, proposed, command) {
  if (
    summary?.execution?.exitCode !== 0 ||
    !summary.turboVersion ||
    summary.turboVersion !== proposed?.turboVersion ||
    !Array.isArray(summary.tasks) ||
    !Array.isArray(proposed.tasks) ||
    !command
  ) {
    return "unverified";
  }

  const tasks = proposed.tasks.filter(
    (task) => task?.command !== "<NONEXISTENT>",
  );

  const candidates = new Map(tasks.map((task) => [task?.taskId, task]));

  if (
    candidates.size !== tasks.length ||
    candidates.get(ROOT_TYPECHECK)?.command !== command
  ) {
    return "unverified";
  }

  for (const task of summary.tasks) {
    const candidate = candidates.get(task?.taskId);

    if (
      !candidate ||
      !task?.hash ||
      task.execution?.exitCode !== 0 ||
      ![
        "command",
        "hash",
        "inputs",
        "envMode",
        "environmentVariables",
        "cliArguments",
      ].every(
        (key) =>
          task[key] !== undefined &&
          isDeepStrictEqual(task[key], candidate[key]),
      )
    ) {
      return "unverified";
    }

    candidates.delete(task.taskId);
  }

  if (candidates.size > 0) {
    return "unverified";
  }

  const root = summary.tasks.find((task) => task.taskId === ROOT_TYPECHECK);

  if (root.cache?.status === "MISS") {
    return "executed";
  }

  return root.cache?.status === "HIT" ? "cached" : "unverified";
}

function typecheckEvidence(tail, started, filters, affectedBase) {
  try {
    const file = stripVTControlCharacters(tail).match(
      /^Summary:\s+(.+\.json)\s*$/mu,
    )?.[1];

    if (
      !file ||
      path.dirname(file) !== path.join(REPO_ROOT, ".turbo", "runs")
    ) {
      return "unverified";
    }

    const summary = JSON.parse(readFileSync(file, "utf-8"));

    if (
      summary.id !== path.basename(file, ".json") ||
      !(summary.execution?.startTime >= started)
    ) {
      return "unverified";
    }

    const proposed = JSON.parse(
      execFileSync(
        "bun",
        [
          "run",
          "turbo",
          "run",
          "typecheck",
          ROOT_TYPECHECK,
          ...filters,
          "--dry=json",
          "--cache=local:",
        ],
        {
          cwd: REPO_ROOT,
          env: { ...process.env, TURBO_SCM_BASE: affectedBase },
          stdio: ["ignore", "pipe", "ignore"],
          maxBuffer: 64 * 1024 * 1024,
          timeout: 15_000,
          encoding: "utf-8",
        },
      ),
    );

    const manifest = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "package.json"), "utf-8"),
    );

    return compareTypecheckPlans(
      summary,
      proposed,
      manifest.scripts["typecheck:programs"],
    );
  } catch {
    return "unverified";
  }
}

export function reportTypecheckPilot(
  samples,
  filters,
  started,
  only,
  affectedBase,
) {
  const completed = Date.now();
  const [affected, direct] = samples;

  const evidence = typecheckEvidence(
    affected.tail,
    started,
    filters,
    affectedBase,
  );

  console.log(
    "==> TYPECHECK PILOT",
    JSON.stringify({
      graph: "explicit-root",
      evidence,
      scope: only ? "stage" : "fast",
      affectedMs: affected.ms,
      directMs: direct.ms,
      preflightMs: completed - started,
      probeMs: Date.now() - completed,
    }),
  );
}
