import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { invokedDirectly } from "../lib/invoked-directly.mjs";

const MIGRATION_DIR = "supabase/migrations";
const FORWARD_FILE = /^(\d{14})_(.+)\.sql$/;
const ROLLBACK_FILE = /^rollback_(\d{14})_(.+)\.sql$/;
const VERSION_DIGITS = /^\d{14}$/;

function runGit(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function splitNul(output) {
  return output.split("\0").filter(Boolean);
}

function isBinary(buffer) {
  return buffer.includes(0);
}

export function maxMigrationVersion(files) {
  let highest = 0n;

  for (const file of files) {
    const base = path.posix.basename(file);
    const match = FORWARD_FILE.exec(base);

    if (match) {
      const value = BigInt(match[1]);

      if (value > highest) {
        highest = value;
      }
    }
  }

  return highest;
}

function escapeRegExp(value) {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function baseVersionSet(baseFiles) {
  const versions = new Set();

  for (const file of baseFiles) {
    const match = FORWARD_FILE.exec(path.posix.basename(file));

    if (match) {
      versions.add(match[1]);
    }
  }

  return versions;
}

/**
 * @param {{ baseFiles: readonly string[], branchFiles: readonly string[], after?: string }} options - Bump calculation inputs.
 */
export function computeBumpPlan({ baseFiles, branchFiles, after }) {
  if (after !== undefined && !VERSION_DIGITS.test(after)) {
    throw new Error(
      `Invalid --after value ${JSON.stringify(after)}; expected 14 digits`,
    );
  }

  const basePathSet = new Set(baseFiles);
  const baseMax = maxMigrationVersion(baseFiles);
  const existingBaseVersions = baseVersionSet(baseFiles);
  const afterFloor = after === undefined ? 0n : BigInt(after);
  const floor = baseMax > afterFloor ? baseMax : afterFloor;

  const forwards = [];
  const rollbacks = new Map();

  for (const file of [...new Set(branchFiles)].sort()) {
    if (basePathSet.has(file)) {
      continue;
    }

    const name = path.posix.basename(file);
    const forward = FORWARD_FILE.exec(name);

    if (forward) {
      forwards.push({ version: forward[1], slug: forward[2], file });
      continue;
    }

    const rollback = ROLLBACK_FILE.exec(name);

    if (rollback) {
      rollbacks.set(`${rollback[1]}_${rollback[2]}`, file);
    }
  }

  forwards.sort((a, b) =>
    a.version === b.version
      ? a.slug.localeCompare(b.slug)
      : a.version.localeCompare(b.version),
  );

  if (forwards.length === 0) {
    return { floor: floor.toString().padStart(14, "0"), entries: [] };
  }

  let alreadyValid = true;
  let previous = floor;

  for (const entry of forwards) {
    const current = BigInt(entry.version);

    if (current <= previous) {
      alreadyValid = false;
      break;
    }

    previous = current;
  }

  if (alreadyValid) {
    return { floor: floor.toString().padStart(14, "0"), entries: [] };
  }

  const branchVersionCounts = new Map();

  for (const entry of forwards) {
    branchVersionCounts.set(
      entry.version,
      (branchVersionCounts.get(entry.version) ?? 0) + 1,
    );
  }

  const entries = forwards.map((entry, index) => {
    const nextVersion = (floor + BigInt(index + 1))
      .toString()
      .padStart(14, "0");

    const rollbackFrom = rollbacks.get(`${entry.version}_${entry.slug}`);

    return {
      oldVersion: entry.version,
      newVersion: nextVersion,
      slug: entry.slug,
      slugScoped:
        existingBaseVersions.has(entry.version) ||
        (branchVersionCounts.get(entry.version) ?? 0) > 1,
      from: entry.file,
      to: `${MIGRATION_DIR}/${nextVersion}_${entry.slug}.sql`,
      rollbackFrom: rollbackFrom ?? null,
      rollbackTo: rollbackFrom
        ? `${MIGRATION_DIR}/rollback_${nextVersion}_${entry.slug}.sql`
        : null,
    };
  });

  return { floor: floor.toString().padStart(14, "0"), entries };
}

export function replaceVersionsSinglePass(text, entries) {
  if (entries.length === 0) {
    return text;
  }

  const replacements = new Map();
  const patterns = [];

  for (const entry of entries) {
    if (entry.slugScoped) {
      const forwardFrom = `${entry.oldVersion}_${entry.slug}`;
      const forwardTo = `${entry.newVersion}_${entry.slug}`;
      const rollbackFrom = `rollback_${entry.oldVersion}_${entry.slug}`;
      const rollbackTo = `rollback_${entry.newVersion}_${entry.slug}`;
      replacements.set(forwardFrom, forwardTo);
      replacements.set(rollbackFrom, rollbackTo);
      patterns.push(
        `(?<![\\w-])${escapeRegExp(rollbackFrom)}(?![\\w-])`,
        `(?<![\\w-])${escapeRegExp(forwardFrom)}(?![\\w-])`,
      );
    } else {
      replacements.set(entry.oldVersion, entry.newVersion);
      patterns.push(`(?<!\\d)${escapeRegExp(entry.oldVersion)}(?!\\d)`);
    }
  }

  const pattern = new RegExp(patterns.join("|"), "g");

  return text.replaceAll(
    pattern,
    (matched) => replacements.get(matched) ?? matched,
  );
}

function collectBranchMigrations(root, base) {
  const committed = splitNul(
    runGit(root, [
      "diff",
      "--name-only",
      "--diff-filter=A",
      "-z",
      `${base}...HEAD`,
      "--",
      MIGRATION_DIR,
    ]),
  );

  const staged = splitNul(
    runGit(root, [
      "diff",
      "--cached",
      "--name-only",
      "--diff-filter=A",
      "-z",
      "--",
      MIGRATION_DIR,
    ]),
  );

  const untracked = splitNul(
    runGit(root, [
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      MIGRATION_DIR,
    ]),
  );

  return [...new Set([...committed, ...staged, ...untracked])].filter((file) =>
    existsSync(path.join(root, file)),
  );
}

function collectCandidateReferenceFiles(root, base, entries) {
  const changed = new Set([
    ...splitNul(runGit(root, ["diff", "--name-only", "-z", `${base}...HEAD`])),
    ...splitNul(runGit(root, ["diff", "--cached", "--name-only", "-z"])),
    ...splitNul(runGit(root, ["diff", "--name-only", "-z"])),
    ...splitNul(
      runGit(root, ["ls-files", "--others", "--exclude-standard", "-z"]),
    ),
  ]);

  for (const entry of entries) {
    changed.delete(entry.from);
    changed.add(entry.to);

    if (entry.rollbackFrom) {
      changed.delete(entry.rollbackFrom);
    }

    if (entry.rollbackTo) {
      changed.add(entry.rollbackTo);
    }
  }

  for (const entry of entries) {
    const needles = [`${entry.oldVersion}_${entry.slug}.sql`];

    if (entry.rollbackFrom) {
      needles.push(`rollback_${entry.oldVersion}_${entry.slug}.sql`);
    }

    for (const needle of needles) {
      try {
        const matches = splitNul(
          runGit(root, ["grep", "-l", "-z", "--fixed-strings", needle]),
        );

        for (const match of matches) {
          changed.add(match);
        }
      } catch {
        continue;
      }
    }
  }

  return [...changed].sort();
}

export function bumpMigrations({
  root = process.cwd(),
  base = "origin/develop",
  after,
  dryRun = false,
  log = console.log,
} = {}) {
  const conflicts = splitNul(
    runGit(root, [
      "diff",
      "--name-only",
      "--diff-filter=U",
      "-z",
      "--",
      MIGRATION_DIR,
    ]),
  );

  if (conflicts.length > 0) {
    throw new Error(
      `Resolve merge conflicts in ${MIGRATION_DIR} first: ${conflicts.join(", ")}`,
    );
  }

  const baseFiles = splitNul(
    runGit(root, [
      "ls-tree",
      "-r",
      "--name-only",
      "-z",
      base,
      "--",
      MIGRATION_DIR,
    ]),
  );

  const branchFiles = collectBranchMigrations(root, base);
  const plan = computeBumpPlan({ baseFiles, branchFiles, after });

  if (plan.entries.length === 0) {
    log(
      `No migrations need renumbering (base floor ${plan.floor}, ${branchFiles.length} branch migration file(s)).`,
    );

    return { ...plan, updatedFiles: [] };
  }

  const fileRenames = [];

  for (const entry of plan.entries) {
    if (entry.from !== entry.to) {
      fileRenames.push({ from: entry.from, to: entry.to });
    }

    if (
      entry.rollbackFrom &&
      entry.rollbackTo &&
      entry.rollbackFrom !== entry.rollbackTo
    ) {
      fileRenames.push({ from: entry.rollbackFrom, to: entry.rollbackTo });
    }
  }

  const sourceSet = new Set(fileRenames.map((pair) => pair.from));
  const seenTargets = new Set();
  const occupied = [];

  for (const pair of fileRenames) {
    if (seenTargets.has(pair.to)) {
      throw new Error(`Duplicate migration bump destination: ${pair.to}`);
    }

    seenTargets.add(pair.to);

    if (!sourceSet.has(pair.to) && existsSync(path.join(root, pair.to))) {
      occupied.push(pair.to);
    }
  }

  if (occupied.length > 0) {
    throw new Error(
      `Refusing to overwrite existing file(s): ${occupied.join(", ")}`,
    );
  }

  if (dryRun) {
    for (const pair of fileRenames) {
      log(`rename ${pair.from} -> ${pair.to}`);
    }

    return { ...plan, updatedFiles: [] };
  }

  const tempSuffix = `.bump-${process.pid}-${Date.now()}`;
  const stagedMoves = [];

  for (const [index, pair] of fileRenames.entries()) {
    const src = path.join(root, pair.from);
    const tmp = `${src}${tempSuffix}-${index}`;
    renameSync(src, tmp);
    stagedMoves.push({ tmp, dst: path.join(root, pair.to), pair });
  }

  for (const move of stagedMoves) {
    renameSync(move.tmp, move.dst);
    log(`renamed ${move.pair.from} -> ${move.pair.to}`);
  }

  const candidates = collectCandidateReferenceFiles(root, base, plan.entries);
  const updatedFiles = [];

  for (const relativeFile of candidates) {
    const fullPath = path.join(root, relativeFile);

    if (!existsSync(fullPath)) {
      continue;
    }

    const raw = readFileSync(fullPath);

    if (isBinary(raw)) {
      continue;
    }

    const before = raw.toString("utf-8");
    const afterText = replaceVersionsSinglePass(before, plan.entries);

    if (afterText !== before) {
      writeFileSync(fullPath, afterText, "utf-8");
      updatedFiles.push(relativeFile);
      log(`updated references in ${relativeFile}`);
    }
  }

  return { ...plan, updatedFiles };
}

if (invokedDirectly(import.meta.url)) {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        base: { type: "string", default: "origin/develop" },
        after: { type: "string" },
        "dry-run": { type: "boolean", default: false },
      },
    });

    bumpMigrations({
      base: values.base,
      after: values.after,
      dryRun: values["dry-run"],
    });
  } catch (error) {
    console.error(
      `bump-migrations: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
