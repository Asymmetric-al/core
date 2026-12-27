// Restores the app source of a frozen checkpoint into the working tree, so an
// earlier candidate can be served and recaptured under the current harness.
// Paths under docs/qa/ (the capture and check scripts) are never touched.
//
// For every task-owned path outside docs/qa/, in the checkpoint's manifest or
// changed now: a manifest file is copied back from snapshots/<name>-checkpoint/,
// a manifest "absent" is deleted, and a path the checkpoint did not change is
// returned to the base commit (deleted when the base lacks it). Then every
// such path is hashed against the manifest (or the base) and any mismatch
// fails the run.
//
// Usage: node docs/qa/admin-workspaces-hillclimb/restore-checkpoint.mjs <name>
//        node docs/qa/admin-workspaces-hillclimb/restore-checkpoint.mjs --check <name>
// Freeze the current state first (freeze-checkpoint.mjs) so it can be restored.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { checkpointChanges } from "./checkpoint-diff.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const snapshots = join(here, "snapshots");

const args = process.argv.slice(2);
const checkOnly = args[0] === "--check";
const name = checkOnly ? args[1] : args[0];
if (!name || !/^[a-z0-9-]+$/.test(name)) {
  throw new Error("usage: restore-checkpoint.mjs [--check] <name>");
}
const manifest = JSON.parse(
  readFileSync(join(snapshots, `${name}-manifest.json`), "utf8"),
);
const base = manifest.base;
const excluded = new Set(
  manifest.excluded.filter((entry) => !entry.endsWith("**")),
);
const excludedPrefixes = manifest.excluded
  .filter((entry) => entry.endsWith("**"))
  .map((entry) => entry.slice(0, -2));

function git(gitArgs) {
  return execFileSync("git", gitArgs, {
    cwd: root,
    maxBuffer: 256 * 1024 * 1024,
  });
}

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

function inScope(path) {
  if (path.startsWith("docs/qa/")) return false;
  if (excluded.has(path)) return false;
  return !excludedPrefixes.some((prefix) => path.startsWith(prefix));
}

const recorded = new Map(
  manifest.files.filter((f) => inScope(f.path)).map((f) => [f.path, f]),
);
const changedNow = checkpointChanges(git)
  .map(({ path }) => path)
  .filter(inScope);
const paths = [...new Set([...recorded.keys(), ...changedNow])].sort();

const basePaths = new Set(
  git(["ls-tree", "-rz", "--name-only", "--end-of-options", `${base}^{tree}`])
    .toString("utf8")
    .split("\0"),
);
const reset = new Map();
for (const path of paths) {
  let target = root;
  for (const part of path.split("/")) {
    target = join(target, part);
    if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`Cannot restore through a symlink: ${path}`);
    }
  }
  if (!recorded.has(path) && basePaths.has(path)) {
    reset.set(path, git(["cat-file", "blob", `${base}:${path}`]));
  }
}

const counts = { copied: 0, deleted: 0, reset: 0 };
if (!checkOnly) {
  const checkpointDir = join(snapshots, `${name}-checkpoint`);
  for (const [path, entry] of recorded) {
    if (entry.sha256 === "absent") continue;
    if (sha256(readFileSync(join(checkpointDir, path))) !== entry.sha256) {
      throw new Error(`Checkpoint file does not match the manifest: ${path}`);
    }
  }

  for (const path of paths) {
    const target = join(root, path);
    const entry = recorded.get(path);
    if (entry && entry.sha256 !== "absent") {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(checkpointDir, path), target);
      counts.copied += 1;
    } else if (reset.has(path)) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, reset.get(path));
      counts.reset += 1;
    } else {
      rmSync(target, { force: true });
      counts.deleted += 1;
    }
  }
}

const mismatches = [];
for (const path of paths) {
  const target = join(root, path);
  const current = existsSync(target) ? sha256(readFileSync(target)) : "absent";
  const expected =
    recorded.get(path)?.sha256 ??
    (reset.has(path) ? sha256(reset.get(path)) : "absent");
  if (current !== expected) mismatches.push(path);
}
console.log(
  JSON.stringify(
    { name, scope: paths.length, ...counts, checkOnly, mismatches },
    null,
    2,
  ),
);
process.exit(mismatches.length ? 1 : 0);
