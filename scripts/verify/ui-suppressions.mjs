import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { validateSuppressions } from "../../tooling/eslint-config/lint.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import {
  git,
  parseNameStatus,
  resolveQualityBase,
} from "../lib/quality-base.mjs";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const ledger = "tooling/eslint-config/suppressions.json";

function readLedger(text) {
  const entries = JSON.parse(text);
  validateSuppressions(entries);

  return entries;
}

function exactRenames(root, base) {
  const renamed = new Map();

  const changes = parseNameStatus(
    git(root, ["diff", "--name-status", "-M100%", "-z", base, "--"]),
  );

  for (const change of changes) {
    if (change.status === "R") {
      renamed.set(change.file, change.from);
    }
  }

  return renamed;
}

function problemsIn(root, base, current) {
  const previous = readLedger(git(root, ["show", `${base}:${ledger}`]));
  const renamed = exactRenames(root, base);
  const tracked = new Set(git(root, ["ls-files", "-z"]).split("\0"));
  const problems = [];

  for (const [file, rules] of Object.entries(current)) {
    if (
      !tracked.has(file) ||
      !statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()
    ) {
      problems.push(`${file} is missing or untracked. Prune its suppressions.`);
      continue;
    }

    if (Object.keys(rules).length === 0) {
      problems.push(`${file} has an empty suppression record. Remove it.`);
    }

    const old = previous[renamed.get(file) ?? file];

    for (const [rule, { count }] of Object.entries(rules)) {
      const allowed = old?.[rule]?.count ?? 0;

      if (count > allowed) {
        problems.push(`${file}: ${rule} ${allowed} -> ${count}`);
      }
    }
  }

  return problems;
}

export function runUiSuppressions({
  root = repositoryRoot,
  args = process.argv.slice(2),
  env = process.env,
  log = console.log,
  error = console.error,
} = {}) {
  const { values } = parseArgs({
    args,
    options: {
      base: { type: "string" },
      "require-base": { type: "boolean" },
    },
  });

  const base = resolveQualityBase(root, {
    requested: values.base,
    eventSha: env.QUALITY_RATCHET_BASE_SHA,
    requireBase: values["require-base"],
  });

  if (!base) {
    throw new Error("Cannot verify UI suppressions. Pass --base <git ref>.");
  }

  const current = readLedger(readFileSync(path.join(root, ledger), "utf-8"));
  const problems = problemsIn(root, base, current);

  if (problems.length > 0) {
    error(
      `${ledger}: UI allowances may only shrink relative to ${base.slice(0, 12)}. Repair new findings with bun run lint:ui --raw.`,
    );

    for (const problem of problems) {
      error(`  ${problem}`);
    }

    return 1;
  }

  log(`UI suppressions: no increase since ${base.slice(0, 12)}.`);

  return 0;
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exitCode = runUiSuppressions();
  } catch (error) {
    console.error(`${ledger}: ${error.message}`);
    process.exitCode = 2;
  }
}
