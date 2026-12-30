#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

export const DEFAULT_BASE = "origin/develop";

export const ROOT_VITEST_INCLUDE = [
  "tests/unit/**/*.test.ts",
  "tests/unit/**/*.test.tsx",
  "packages/api/tests/unit/**/*.test.ts",
  "packages/api/tests/unit/**/*.test.tsx",
  "packages/auth/**/*.test.ts",
];

export const MANIFEST_GUARDS = [
  "tests/unit/scripts/bun-lock-drift.test.ts",
  "tests/unit/scripts/ci-build-policy.test.ts",
  "tests/unit/scripts/vercel-ignore-build.test.ts",
];

const PRINCIPAL_IMPORT_GUARD =
  "tests/unit/acceptance/issue-2258/rpc-contract.acceptance.test.ts";

export const SOURCE_GUARDS = [
  PRINCIPAL_IMPORT_GUARD,
  "tests/unit/acceptance/issue-2279/readers.acceptance.test.ts",
  "tests/unit/acceptance/issue-2303/frozen-tables.acceptance.test.ts",
  "tests/unit/acceptance/issue-2676/money-embeds.realstack.acceptance.test.ts",
  "tests/unit/apps/client-graph-server-only.test.ts",
  "tests/unit/apps/donor/checkout-designations.test.ts",
  "tests/unit/apps/react-doctor-config-contracts.test.ts",
  "tests/unit/apps/read-routes-refuse-strangers.test.ts",
  "tests/unit/apps/staff-handlers-mounted-on-staff-surface.test.ts",
  "tests/unit/auth/no-browser-session-reader.test.ts",
  "tests/unit/auth/staff-activity-senders.test.ts",
  "tests/unit/eve-app-entry-points.test.ts",
  "tests/unit/packages/api/shared/error-response-hygiene.test.ts",
  "tests/unit/packages/database/session-cookie.test.ts",
  "tests/unit/packages/ui/base-ui-menu-item-handlers.test.ts",
  "tests/unit/packages/ui/base-ui-trigger-render-nesting.test.ts",
];

export const BROWSER_SPEC_GUARDS = ["tests/unit/e2e/e2e-flake-guards.test.ts"];

export const REPOSITORY_GUARDS = [
  "tests/unit/scripts/release/hosted-default-privileges.test.ts",
];

export const WEB_STUDIO_GUARDS = [
  "tests/unit/cms/payload-generated-files.test.ts",
];

const PRODUCT_SOURCE = /^(?:apps|packages)\/.+\.[cm]?[jt]sx?$/;
const BROWSER_SPEC_SOURCE = /^tests\/e2e\/.+\.ts$/;
const REPOSITORY_SOURCE = /^(?:\.github|apps|packages|scripts|tests)\//;

const WEB_STUDIO_INPUTS = new Set([
  "apps/admin/payload.config.ts",
  "apps/admin/package.json",
  "apps/admin/tsconfig.json",
  "bun.lock",
  "packages/lib/cms/public-menu.ts",
  "scripts/lib/format-options.mts",
  "scripts/lib/format-source.mts",
  "tooling/typescript-config/base.json",
  "tooling/typescript-config/nextjs.json",
]);

const WEB_STUDIO_SOURCE =
  /^(?:(?:apps\/admin\/(?:app\/\(payload\)|src\/(?:cms|cms-ui|migrations))|scripts\/cms)\/.+\.[cm]?[jt]sx?|apps\/admin\/src\/migrations\/.+\.json)$/;

const PRINCIPAL_SOURCE = /\.(?:tsx?|mts|m?js)$/;
const MANIFESTS = new Set(["package.json", "bun.lock", "turbo.json"]);
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const ORACLE_FILE = /^(.+)\/tests\/oracles\/(?:.+\/)?[^/]+\.oracle\.ts$/;
const CODE_EXTENSION = /\.[cm]?[jt]sx?$/;
const NAME = "A-Za-z0-9_\\-";
const BEFORE = `(?<![${NAME}.])`;
const BEFORE_AT_ROOT = `${BEFORE}(?<![${NAME}\\])]\\/)`;
const AFTER = `(?![/])(?!\\.?[${NAME}])`;
const CODE_EXTENSION_REQUIRED = "\\.[cm]?[jt]sx?";
const OPTIONAL_CODE_EXTENSION = `(?:${CODE_EXTENSION_REQUIRED})?`;
const RELATIVE_LEAD = "(?<=[\"'`](?:\\.{1,2}\\/)+)";
const PLAIN_WORD = /^[A-Za-z]+$/;

const ONE_WORD_AT_ROOT_NOTE =
  "a root file whose name is one plain word is not searched by that word. Search yourself for what you changed in it.";

const ROOT_MANIFEST_NOTE =
  "a root manifest is named by too many tests to search by its name. Its guards are listed, and for package.json each script you changed is searched by its name. Search yourself for a dependency or a setting you changed.";

const escapeForRegExp = (text) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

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

export function vitestCommand(files, root) {
  const run = files.filter(inRootVitest);

  return run.length > 0
    ? {
        command: process.execPath,
        args: [
          path.join(root, "node_modules", "vitest", "vitest.mjs"),
          "run",
          ...run,
        ],
        shell: false,
      }
    : null;
}

export function isOracleFile(file) {
  return ORACLE_FILE.test(file);
}

export function isTestFile(file) {
  return TEST_FILE.test(file) || isOracleFile(file);
}

function scansPrincipalImports(file) {
  return (
    PRINCIPAL_SOURCE.test(file) &&
    !file.startsWith("tests/") &&
    !/\.test\.[^/]*$/.test(file)
  );
}

export function oracleWorkspaces(files) {
  return [
    ...new Set(
      files.flatMap((file) => {
        const workspace = ORACLE_FILE.exec(file)?.[1];

        return workspace ? [workspace] : [];
      }),
    ),
  ].sort();
}

export function oracleCommand(files, root) {
  const workspaces = oracleWorkspaces(files);

  return workspaces.length > 0
    ? {
        command: process.execPath,
        args: [path.join(root, "scripts", "oracles", "run.mjs"), ...workspaces],
        shell: false,
      }
    : null;
}

function withLocalBin(env, root) {
  const key =
    Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";

  return {
    ...env,
    [key]: [path.join(root, "node_modules", ".bin"), env[key]]
      .filter(Boolean)
      .join(path.delimiter),
  };
}

function parseJson(text) {
  if (typeof text !== "string") {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function readWorkspaces(tracked, read) {
  return tracked
    .filter(
      (file) =>
        path.posix.basename(file) === "package.json" &&
        path.posix.dirname(file) !== ".",
    )
    .map((file) => {
      const dir = path.posix.dirname(file);
      const manifest = parseJson(read(file));

      return {
        dir,
        name: manifest?.name,
        exports: manifest?.exports,
      };
    })
    .filter((workspace) => typeof workspace.name === "string" && workspace.name)
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

function targetsOf(value) {
  if (typeof value === "string") {
    return [value];
  }

  if (value === null || typeof value !== "object") {
    return [];
  }

  return Object.values(value).flatMap(targetsOf);
}

function capturedBy(target, inside) {
  const pattern = target.startsWith("./") ? target : `./${target}`;
  const star = pattern.indexOf("*");

  if (star === -1) {
    return pattern === inside ? "" : null;
  }

  const head = pattern.slice(0, star);
  const tail = pattern.slice(star + 1);

  return inside.length >= head.length + tail.length &&
    inside.startsWith(head) &&
    inside.endsWith(tail)
    ? inside.slice(head.length, inside.length - tail.length)
    : null;
}

function withFolderOfIndex(specifiers) {
  return [
    ...new Set(
      specifiers.flatMap((specifier) =>
        specifier.endsWith("/index")
          ? [specifier, specifier.slice(0, -"/index".length)]
          : [specifier],
      ),
    ),
  ].filter((specifier) => specifier && !PLAIN_WORD.test(specifier));
}

function aliasesOf(file, workspaces) {
  const workspace = workspaces
    .filter((candidate) => file.startsWith(`${candidate.dir}/`))
    .sort((a, b) => b.dir.length - a.dir.length)[0];

  if (!workspace) {
    return [];
  }

  const inside = `./${file.slice(workspace.dir.length + 1)}`;
  const aliases = [`${workspace.name}/${keyOf(inside.slice(2))}`];

  const exported =
    typeof workspace.exports === "string"
      ? { ".": workspace.exports }
      : (workspace.exports ?? {});

  for (const [key, value] of Object.entries(exported)) {
    if (key !== "." && !key.startsWith("./")) {
      continue;
    }

    for (const target of targetsOf(value)) {
      const captured = capturedBy(target, inside);

      if (captured !== null) {
        aliases.push(`${workspace.name}${key.slice(1).replace("*", captured)}`);
      }
    }
  }

  return withFolderOfIndex(aliases);
}

function leadsToTheFile(before, above) {
  const lead = /[^\s"'`]*$/.exec(before)[0];

  if (!lead.endsWith("/")) {
    return true;
  }

  const folders = lead.slice(0, -1).split("/").reverse();

  for (const [index, folder] of folders.entries()) {
    if (index >= above.length) {
      return true;
    }

    if (folder === "") {
      return false;
    }

    if (
      folder === "." ||
      folder === ".." ||
      folder.startsWith("@") ||
      /[^A-Za-z0-9_.\-()[\]]/.test(folder)
    ) {
      return true;
    }

    if (folder !== above[index]) {
      return false;
    }
  }

  return true;
}

function reference(pattern, above, literal) {
  if (above.length === 0) {
    return pattern;
  }

  const everywhere = new RegExp(pattern.source, "g");

  return {
    source: pattern.source,
    toString: () => String(pattern),
    test(text) {
      if (!text.includes(literal)) {
        return false;
      }

      for (const match of text.matchAll(everywhere)) {
        const before = text.slice(Math.max(0, match.index - 300), match.index);

        if (leadsToTheFile(before, above)) {
          return true;
        }
      }

      return false;
    },
  };
}

export function searchFor(
  file,
  tracked,
  keys = tracked.map(keyOf),
  workspaces = [],
) {
  const base = path.posix.basename(file);
  const dir = path.posix.dirname(file);
  const atRoot = dir === ".";
  const guards = MANIFESTS.has(base) ? MANIFEST_GUARDS : [];

  if (guards.length > 0 && atRoot) {
    return {
      patterns: [],
      locals: [],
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

  const above = (count) => segments.slice(0, -count).reverse();

  const occurrence = (
    text,
    parents,
    lead = BEFORE,
    extension = OPTIONAL_CODE_EXTENSION,
  ) => reference(named(text, lead, extension), parents, text);

  const patterns = [];
  const locals = [];

  if (oneWord) {
    if (isCode) {
      patterns.push(
        occurrence(name, above(1), BEFORE, CODE_EXTENSION_REQUIRED),
      );
    }

    if (!atRoot) {
      patterns.push(occurrence(segments.slice(-2).join("/"), above(2)));
    }
  } else {
    const lead = atRoot && sharedByAnother(suffix) ? BEFORE_AT_ROOT : BEFORE;
    patterns.push(occurrence(suffix, above(taken), lead));
  }

  if (!atRoot && (taken > 1 || oneWord)) {
    locals.push({ dir, pattern: named(name, "(?<=\\/)") });
  }

  for (let depth = 2; depth < taken; depth += 1) {
    locals.push({
      dir: segments.slice(0, -depth).join("/"),
      pattern: named(segments.slice(-depth).join("/"), RELATIVE_LEAD),
    });
  }

  if (isCode && name === "index" && !atRoot) {
    const folders = dir.split("/");

    const folderIsShared = (folder) =>
      sharedByAnother(folder) || sharedByAnother(`${folder}/index`);

    let held = 1;

    while (
      held < folders.length &&
      folderIsShared(folders.slice(-held).join("/"))
    ) {
      held += 1;
    }

    if (held === 1 && folders.length > 1 && PLAIN_WORD.test(folders.at(-1))) {
      held = 2;
    }

    const folder = folders.slice(-held).join("/");

    if (!PLAIN_WORD.test(folder)) {
      patterns.push(
        occurrence(folder, folders.slice(0, -held).reverse(), BEFORE, ""),
      );
    }

    const parentDir = path.posix.dirname(dir);

    if (parentDir !== ".") {
      locals.push({
        dir: parentDir,
        pattern: named(folders.at(-1), "(?<=\\/)", ""),
      });
    }
  }

  for (const specifier of aliasesOf(file, workspaces)) {
    patterns.push(named(specifier, BEFORE));
  }

  return {
    patterns,
    locals,
    guards,
    note: patterns.length === 0 ? `${file}: ${ONE_WORD_AT_ROOT_NOTE}` : null,
  };
}

function scriptsOf(text) {
  if (typeof text !== "string") {
    return null;
  }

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

  if (base === null || head === null) {
    return [];
  }

  return [...new Set([...Object.keys(base), ...Object.keys(head)])]
    .filter((name) => base[name] !== head[name])
    .sort();
}

const QUOTE = "[\"'`]";

function scriptPattern(name) {
  const escaped = escapeForRegExp(name);

  if (/[:-]/.test(name)) {
    return new RegExp(`(?<![${NAME}:.])${escaped}(?![${NAME}:])`);
  }

  const byDot = `\\??\\.${escaped}(?![${NAME}:$])`;
  const byBrackets = `(?:\\?\\.)?\\[\\s*${QUOTE}${escaped}${QUOTE}\\s*\\]`;

  return new RegExp(
    `bun run ${escaped}(?![${NAME}:])|(?<![${NAME}$])scripts(?:${byDot}|${byBrackets})`,
  );
}

export function findTests({
  changed,
  tracked,
  testFiles,
  read,
  changedScripts = /** @type {readonly string[]} */ ([]),
  workspaces = readWorkspaces(tracked, read),
}) {
  const keys = tracked.map(keyOf);
  const known = new Set(testFiles);
  const notes = [];

  const searches = [...new Set(changed)].sort().map((file) => {
    const search = searchFor(file, tracked, keys, workspaces);

    const patterns =
      file === "package.json"
        ? changedScripts.map(scriptPattern)
        : search.patterns;

    const namers = new Set(search.guards);

    if (known.has(file)) {
      namers.add(file);
    }

    if (search.note) {
      notes.push(search.note);
    }

    return { file, namers, patterns, locals: search.locals };
  });

  const active = searches.filter(
    ({ patterns, locals }) => patterns.length > 0 || locals.length > 0,
  );

  for (const test of known) {
    if (active.every(({ namers }) => namers.has(test))) {
      continue;
    }

    const body = read(test) ?? "";

    for (const { patterns, locals, namers } of active) {
      if (
        patterns.some((pattern) => pattern.test(body)) ||
        locals.some(
          (local) =>
            test.startsWith(`${local.dir}/`) && local.pattern.test(body),
        )
      ) {
        namers.add(test);
      }
    }
  }

  const files = new Set();
  const counts = [];

  for (const { file, namers } of searches) {
    counts.push([file, namers.size]);

    for (const namer of namers) {
      files.add(namer);
    }
  }

  const scans = [
    ...(changed.some((file) => PRODUCT_SOURCE.test(file) && !isTestFile(file))
      ? SOURCE_GUARDS
      : []),
    ...(changed.some((file) => BROWSER_SPEC_SOURCE.test(file))
      ? BROWSER_SPEC_GUARDS
      : []),
    ...(changed.some((file) => REPOSITORY_SOURCE.test(file))
      ? REPOSITORY_GUARDS
      : []),
    ...(changed.some(
      (file) =>
        WEB_STUDIO_INPUTS.has(file) ||
        (WEB_STUDIO_SOURCE.test(file) && !isTestFile(file)),
    )
      ? WEB_STUDIO_GUARDS
      : []),
    ...(changed.some(scansPrincipalImports) ? [PRINCIPAL_IMPORT_GUARD] : []),
  ];

  for (const guard of scans) {
    if (known.has(guard)) {
      files.add(guard);
    }
  }

  return { files: [...files].sort(), counts, notes };
}

const recordsOf = (text) => text.split("\0").filter(Boolean);

export function collectChangedFiles({ base, git }) {
  return [
    ...new Set([
      ...recordsOf(
        git(["diff", "--name-only", "--no-renames", "-z", `${base}...HEAD`]),
      ),
      ...recordsOf(git(["diff", "--name-only", "--no-renames", "-z", "HEAD"])),
      ...recordsOf(git(["ls-files", "--others", "--exclude-standard", "-z"])),
    ]),
  ].sort();
}

const USAGE =
  "Usage: node scripts/verify/tests-naming-changes.mjs [--base <ref>] [--run] [-- <file>...]";

function parseArguments(argv) {
  const options = { base: DEFAULT_BASE, run: false, help: false, files: [] };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (argument === "--") {
      options.files = argv
        .slice(index + 1)
        .map((file) => file.replaceAll("\\", "/").replace(/^\.\//, ""));
      break;
    }

    if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else if (argument === "--run") {
      options.run = true;
    } else if (argument === "--base" && argv[index + 1]) {
      options.base = argv[index + 1];
      index += 1;
    } else {
      throw new Error(`unknown argument ${argument}. ${USAGE}`);
    }
  }

  return options;
}

function main(argv) {
  const options = parseArguments(argv);

  if (options.help) {
    process.stdout.write(`${USAGE}

List changed tests and tests that name changed files. By default no tests run.

  --base <ref>  Compare against this Git ref (default ${DEFAULT_BASE}).
  --run         Also run the selected root Vitest tests and oracles.
  -- <file>...  Use these repository-relative paths instead of detecting changes.
  -h, --help    Show this help and exit.
`);

    return 0;
  }

  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf-8",
  });

  if (top.status !== 0) {
    throw new Error("not inside a Git repository");
  }

  const root = top.stdout.trim();

  const tryGit = (args) =>
    spawnSync("git", args, {
      cwd: root,
      encoding: "utf-8",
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

  const baseTellsTheScripts = options.files.includes("package.json");

  if (!baseIsReadable && (options.files.length === 0 || baseTellsTheScripts)) {
    throw new Error(
      `cannot read ${options.base}${baseTellsTheScripts ? ", which tells the scripts of package.json you changed" : ""}: fetch it (git fetch origin develop) or pass --base <ref>`,
    );
  }

  const changed =
    options.files.length > 0
      ? options.files
      : collectChangedFiles({ base: options.base, git });

  const tracked = [
    ...new Set([
      ...recordsOf(git(["ls-files", "-z"])),
      ...recordsOf(git(["ls-files", "--others", "--exclude-standard", "-z"])),
    ]),
  ];

  const read = (file) => {
    try {
      return readFileSync(path.join(root, file), "utf-8");
    } catch {
      return null;
    }
  };

  const mergeBase = baseIsReadable
    ? tryGit(["merge-base", options.base, "HEAD"]).stdout.trim()
    : "";

  const basePackage = mergeBase
    ? tryGit(["show", `${mergeBase}:package.json`])
    : null;

  if (changed.includes("package.json") && !mergeBase) {
    throw new Error(
      `cannot compare package.json: no common ancestor of ${options.base} and HEAD; fetch the missing history or supply --base <ref>`,
    );
  }

  if (changed.includes("package.json") && basePackage?.status !== 0) {
    throw new Error(`cannot read package.json at common ancestor ${mergeBase}`);
  }

  const found = findTests({
    changed,
    tracked,
    testFiles: tracked.filter(
      (file) => isTestFile(file) && existsSync(path.join(root, file)),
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

  for (const note of found.notes) {
    process.stderr.write(`note: ${note}\n`);
  }

  const oracles = oracleCommand(found.files, root);

  if (oracles !== null) {
    process.stderr.write(
      `oracle files run with: bun run test:oracles ${oracleWorkspaces(found.files).join(" ")}\n`,
    );
  }

  if (!options.run) {
    return 0;
  }

  const elsewhere = found.files.filter(
    (file) => !inRootVitest(file) && !isOracleFile(file),
  );

  if (elsewhere.length > 0) {
    process.stderr.write(
      `not run here. Run each with its own runner: the script its CI step runs, or for a test no CI job runs, the command in tooling/quality/manual-tests.json:\n${elsewhere.map((file) => `  ${file}\n`).join("")}`,
    );
  }

  const commands = [vitestCommand(found.files, root), oracles].filter(
    (command) => command !== null,
  );

  if (commands.length === 0) {
    process.stderr.write(
      "nothing to run: no test file of the root Vitest configuration and no oracle file names a change\n",
    );

    return 0;
  }

  let status = 0;

  for (const command of commands) {
    const result = spawnSync(command.command, command.args, {
      cwd: root,
      env: withLocalBin(process.env, root),
      stdio: "inherit",
      shell: command.shell,
    });

    if (status === 0) {
      status = result.status ?? 1;
    }
  }

  return status;
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `tests-naming-changes: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  }
}
