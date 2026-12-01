#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_BASE = "origin/develop";

export const ROOT_VITEST_INCLUDE = [
  "tests/unit/**/*.test.ts",
  "tests/unit/**/*.test.tsx",
  "packages/api/tests/unit/**/*.test.ts",
  "packages/api/tests/unit/**/*.test.tsx",
  "packages/auth/**/*.test.ts",
  "apps/factory-console/tests/**/*.test.ts",
];

export const MANIFEST_GUARDS = [
  "tests/unit/scripts/bun-lock-drift.test.ts",
  "tests/unit/scripts/ci-build-policy.test.ts",
  "tests/unit/scripts/vercel-ignore-build.test.ts",
];

const MANIFESTS = new Set(["package.json", "bun.lock", "turbo.json"]);
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const CODE_EXTENSION = /\.[cm]?[jt]sx?$/;
const NAME = "A-Za-z0-9_\\-";
const BEFORE = `(?<![${NAME}.])`;
const BEFORE_AT_ROOT = `${BEFORE}(?<![${NAME}\\])]\\/)`;
const AFTER = `(?!\\.?[${NAME}])`;
const CODE_EXTENSION_REQUIRED = "\\.[cm]?[jt]sx?";
const OPTIONAL_CODE_EXTENSION = `(?:${CODE_EXTENSION_REQUIRED})?`;
const PLAIN_WORD = /^[A-Za-z]+$/;
const ONE_WORD_AT_ROOT_NOTE =
  "a root file whose name is one plain word is not searched by that word. Search yourself for what you changed in it.";
const ROOT_MANIFEST_NOTE =
  "a root manifest is named by too many tests to search by its name. Its guards are listed, and for package.json each script you changed is searched by its name. Search yourself for a dependency or a setting you changed.";

const escapeForRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const keyOf = (file) => file.replace(CODE_EXTENSION, "");

const globPattern = (glob) =>
  new RegExp(
    `^${glob
      .split("**/")
      .map((part) => escapeForRegExp(part).replaceAll("\\*", "[^/]*"))
      .join("(?:.*/)?")}$`,
  );

const ROOT_VITEST_PATTERNS = ROOT_VITEST_INCLUDE.map(globPattern);

export function inRootVitest(file) {
  return ROOT_VITEST_PATTERNS.some((pattern) => pattern.test(file));
}

export function vitestCommand(files) {
  const run = files.filter(inRootVitest);
  return run.length > 0 ? ["bunx", ["vitest", "run", ...run]] : null;
}

export function searchFor(file, tracked, keys = tracked.map(keyOf)) {
  const base = path.posix.basename(file);
  const dir = path.posix.dirname(file);
  const atRoot = dir === ".";
  const guards = MANIFESTS.has(base) ? MANIFEST_GUARDS : [];
  if (guards.length > 0 && atRoot) {
    return {
      patterns: [],
      local: null,
      guards,
      note: `${file}: ${ROOT_MANIFEST_NOTE}`,
    };
  }
  const key = keyOf(file);
  const sharedByAnother = (suffix) =>
    keys.some(
      (other, index) =>
        tracked[index] !== file &&
        (other === suffix || other.endsWith(`/${suffix}`)),
    );
  const segments = key.split("/");
  let taken = 1;
  while (
    taken < segments.length &&
    sharedByAnother(segments.slice(-taken).join("/"))
  ) {
    taken += 1;
  }
  const suffix = segments.slice(-taken).join("/");
  const name = segments.at(-1);
  const isCode = key !== file;
  const oneWord = taken === 1 && PLAIN_WORD.test(suffix);
  const named = (text, lead, extension = OPTIONAL_CODE_EXTENSION) =>
    new RegExp(
      `${lead}${escapeForRegExp(text)}${isCode ? extension : ""}${AFTER}`,
    );
  const patterns = [];
  if (!oneWord) {
    const lead = atRoot && sharedByAnother(suffix) ? BEFORE_AT_ROOT : BEFORE;
    patterns.push(named(suffix, lead));
  } else {
    if (isCode) patterns.push(named(name, BEFORE, CODE_EXTENSION_REQUIRED));
    if (!atRoot) patterns.push(named(segments.slice(-2).join("/"), BEFORE));
  }
  return {
    patterns,
    local:
      !atRoot && (taken > 1 || oneWord)
        ? { dir, pattern: named(name, "(?<=\\/)") }
        : null,
    guards,
    note: patterns.length === 0 ? `${file}: ${ONE_WORD_AT_ROOT_NOTE}` : null,
  };
}

function scriptsOf(text) {
  if (typeof text !== "string") return null;
  try {
    const scripts = JSON.parse(text)?.scripts;
    return scripts && typeof scripts === "object" ? scripts : {};
  } catch {
    return null;
  }
}

export function changedScriptNames(baseText, headText) {
  const base = scriptsOf(baseText);
  const head = scriptsOf(headText);
  if (base === null || head === null) return [];
  return [...new Set([...Object.keys(base), ...Object.keys(head)])]
    .filter((name) => base[name] !== head[name])
    .sort();
}

function scriptPattern(name) {
  const escaped = escapeForRegExp(name);
  return /[:-]/.test(name)
    ? new RegExp(`(?<![${NAME}:.])${escaped}(?![${NAME}:])`)
    : new RegExp(`bun run ${escaped}(?![${NAME}:])`);
}

export function findTests({
  changed,
  tracked,
  testFiles,
  read,
  changedScripts = [],
}) {
  const keys = tracked.map(keyOf);
  const known = new Set(testFiles);
  const bodies = new Map();
  const bodyOf = (file) => {
    if (!bodies.has(file)) bodies.set(file, read(file) ?? "");
    return bodies.get(file);
  };
  const files = new Set();
  const counts = [];
  const notes = [];
  for (const file of [...new Set(changed)].sort()) {
    const search = searchFor(file, tracked, keys);
    const patterns =
      file === "package.json"
        ? changedScripts.map(scriptPattern)
        : search.patterns;
    const namers = new Set(search.guards);
    if (known.has(file)) namers.add(file);
    for (const test of testFiles) {
      if (test === file) continue;
      const body = bodyOf(test);
      const beside =
        search.local !== null && test.startsWith(`${search.local.dir}/`);
      if (
        patterns.some((pattern) => pattern.test(body)) ||
        (beside && search.local.pattern.test(body))
      ) {
        namers.add(test);
      }
    }
    if (search.note) notes.push(search.note);
    counts.push([file, namers.size]);
    for (const namer of namers) files.add(namer);
  }
  return { files: [...files].sort(), counts, notes };
}

const linesOf = (text) => text.split("\n").filter(Boolean);

export function collectChangedFiles({ base, git }) {
  return [
    ...new Set([
      ...linesOf(
        git(["diff", "--name-only", "--no-renames", `${base}...HEAD`]),
      ),
      ...linesOf(git(["diff", "--name-only", "--no-renames", "HEAD"])),
      ...linesOf(git(["ls-files", "--others", "--exclude-standard"])),
    ]),
  ].sort();
}

function parseArguments(argv) {
  const options = { base: DEFAULT_BASE, run: false, files: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--") {
      options.files = argv
        .slice(index + 1)
        .map((file) => file.replaceAll("\\", "/").replace(/^\.\//, ""));
      break;
    }
    if (argument === "--run") options.run = true;
    else if (argument === "--base" && argv[index + 1]) {
      options.base = argv[index + 1];
      index += 1;
    } else {
      throw new Error(
        `unknown argument ${argument}. Usage: node scripts/verify/tests-naming-changes.mjs [--base <ref>] [--run] [-- <file>...]`,
      );
    }
  }
  return options;
}

function main(argv) {
  const options = parseArguments(argv);
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  });
  if (top.status !== 0) throw new Error("not inside a Git repository");
  const root = top.stdout.trim();
  const tryGit = (args) =>
    spawnSync("git", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
  const git = (args) => {
    const result = tryGit(args);
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
    }
    return result.stdout;
  };
  const baseIsReadable =
    tryGit(["rev-parse", "--verify", "--quiet", `${options.base}^{commit}`])
      .status === 0;
  if (!baseIsReadable && options.files.length === 0) {
    throw new Error(
      `cannot read ${options.base}: fetch it (git fetch origin develop) or pass --base <ref>`,
    );
  }
  const changed =
    options.files.length > 0
      ? options.files
      : collectChangedFiles({ base: options.base, git });
  const tracked = [
    ...new Set([
      ...linesOf(git(["ls-files"])),
      ...linesOf(git(["ls-files", "--others", "--exclude-standard"])),
    ]),
  ];
  const read = (file) => {
    try {
      return readFileSync(path.join(root, file), "utf8");
    } catch {
      return undefined;
    }
  };
  const mergeBase = baseIsReadable
    ? tryGit(["merge-base", options.base, "HEAD"]).stdout.trim()
    : "";
  const basePackage = mergeBase
    ? tryGit(["show", `${mergeBase}:package.json`])
    : null;
  const found = findTests({
    changed,
    tracked,
    testFiles: tracked.filter(
      (file) => TEST_FILE.test(file) && existsSync(path.join(root, file)),
    ),
    read,
    changedScripts: changed.includes("package.json")
      ? changedScriptNames(
          basePackage?.status === 0 ? basePackage.stdout : undefined,
          read("package.json"),
        )
      : [],
  });

  if (found.files.length > 0) {
    process.stdout.write(`${found.files.join("\n")}\n`);
  }
  const named = found.counts.filter(([, count]) => count > 0);
  process.stderr.write(
    `${found.files.length} test files name ${named.length} of ${found.counts.length} changed files (committed since ${options.base}, uncommitted and untracked)\n`,
  );
  for (const [file, count] of named) {
    process.stderr.write(`  ${String(count).padStart(4)}  ${file}\n`);
  }
  for (const note of found.notes) process.stderr.write(`note: ${note}\n`);
  if (!options.run) return 0;

  const elsewhere = found.files.filter((file) => !inRootVitest(file));
  if (elsewhere.length > 0) {
    process.stderr.write(
      `not run here, each has a runner of its own (a browser spec runs by the script its CI step runs):\n${elsewhere.map((file) => `  ${file}\n`).join("")}`,
    );
  }
  const command = vitestCommand(found.files);
  if (command === null) {
    process.stderr.write(
      "nothing to run: no test file of the root Vitest configuration names a change\n",
    );
    return 0;
  }
  const result = spawnSync(command[0], command[1], {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  return result.status ?? 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `tests-naming-changes: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  }
}
