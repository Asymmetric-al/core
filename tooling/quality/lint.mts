import { constants } from "node:buffer";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { cpus } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { invokedDirectly } from "../../scripts/lib/invoked-directly.mjs";
import { resolveLintBackend } from "./compiler-identity.mjs";
import { partiallyStaged, partitionTargets } from "./targets.mts";

const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));

const bin = (name: string) =>
  path.join(
    root,
    "node_modules/.bin",
    process.platform === "win32" ? `${name}.exe` : name,
  );

const usage =
  "Run: node tooling/quality/lint.mts [--typed] [--fix] [--format json] [paths...]";

export const smallFileBatchLimit = 4;

export function threadSettings(cpuCount: number, parallel: string | undefined) {
  const count = Math.max(1, Math.floor(cpuCount / (parallel === "1" ? 4 : 1)));

  return { argument: `--threads=${count}`, rayon: String(count) };
}

function isOutside(absolute: string) {
  const relative = path.relative(root, absolute);

  return (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  );
}

export function repoPath(input: string) {
  const absolute = path.resolve(input);
  let ancestor = absolute;

  while (!existsSync(ancestor) && path.dirname(ancestor) !== ancestor) {
    ancestor = path.dirname(ancestor);
  }

  if (isOutside(absolute) || isOutside(realpathSync(ancestor))) {
    throw new Error(`Path outside repository: ${input}`);
  }

  return path.relative(root, absolute).split(path.sep).join("/") || ".";
}

export function checkPathCase(
  name: string,
  list: (directory: string) => string[] = (directory) =>
    readdirSync(path.join(root, directory)),
) {
  if (name === ".") {
    return;
  }

  let directory = "";

  for (const part of name.split("/")) {
    if (!list(directory).includes(part)) {
      throw new Error(`Path case does not match disk: ${name}`);
    }

    directory = path.posix.join(directory, part);
  }
}

function gitFixEntries(scope: string[]) {
  return execFileSync(
    "git",
    [
      "--literal-pathspecs",
      "ls-files",
      "-z",
      "-t",
      "--stage",
      "--others",
      "--directory",
      "--exclude-standard",
      "--",
      ...scope,
    ],
    { cwd: root, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 },
  ).split("\0");
}

function directoryLinkTarget(name: string) {
  const absolute = path.join(root, name);

  if (!lstatSync(absolute, { throwIfNoEntry: false })?.isSymbolicLink()) {
    return null;
  }

  const isDirectory = statSync(absolute, {
    throwIfNoEntry: false,
  })?.isDirectory();

  if (isDirectory === undefined) {
    return null;
  } // A dangling link has nothing for a fix to write through.

  const target = realpathSync(absolute);

  if (isOutside(target)) {
    throw new Error(
      `${isDirectory ? "Directory" : "File"} link outside repository: ${name}`,
    );
  }

  if (!isDirectory) {
    return null;
  }

  return path.relative(root, target).split(path.sep).join("/") || ".";
}

export function checkFixScope(paths: string[]) {
  // A supplied path that is, or passes through, a link is refused outright: the scan below lists
  // entries through Git, which omits ignored files behind such an alias.
  for (const name of paths) {
    for (
      let part = name;
      part && part !== ".";
      part = path.posix.dirname(part)
    ) {
      if (
        lstatSync(path.join(root, part), {
          throwIfNoEntry: false,
        })?.isSymbolicLink()
      ) {
        throw new Error(
          `Refusing to fix through a link (it may lead outside the repository): ${part}`,
        );
      }

      if (path.posix.dirname(part) === part) {
        break;
      }
    }
  }

  const inspected = new Set<string>();
  const expanded = new Set<string>();

  let pending = paths.map((name) => {
    const absolute = path.join(root, name);

    return existsSync(absolute) ? repoPath(realpathSync(absolute)) : name;
  });

  while (pending.length) {
    const entries = gitFixEntries([...new Set(pending)]);
    pending = [];

    for (const entry of entries) {
      if (!entry) {
        continue;
      }

      const untracked = entry.startsWith("? ");

      const name = untracked
        ? entry.slice(2).replace(/\/$/, "")
        : entry.slice(entry.indexOf("\t") + 1);

      // Start at the entry itself: a tracked file replaced by a link keeps its index mode, so only
      // its working-tree type shows the link.
      let candidate = name;

      while (candidate !== "." && !inspected.has(candidate)) {
        inspected.add(candidate);
        const target = directoryLinkTarget(candidate);

        if (target) {
          pending.push(target);
        }

        candidate = path.posix.dirname(candidate);
      }

      if (
        untracked &&
        entry.endsWith("/") &&
        !expanded.has(name) &&
        !lstatSync(path.join(root, name)).isSymbolicLink()
      ) {
        expanded.add(name);

        for (const child of readdirSync(path.join(root, name), {
          withFileTypes: true,
        })) {
          if (
            child.name !== ".git" &&
            (child.isDirectory() || child.isSymbolicLink())
          ) {
            pending.push(`${name}/${child.name}`);
          }
        }
      }
    }
  }

  const [partial] = partiallyStaged(root, paths);

  if (partial) {
    throw new Error(`Refusing to rewrite partially staged file: ${partial}`);
  }
}

export const toolFailure =
  /^[ \t]*(?:[x×!⚠][ \t]+)?(?:Error running (?:JS plugin|type-aware linter)|Failed to (?:parse oxlint configuration file|load config|write file|open file|initialize type-aware linting|(?:find|spawn|write to|read from|parse) type-aware linter|open tsgolint std(?:in|out)|wait for tsgolint process|find tsgolint executable|join stdout processing thread)|typescript\(tsconfig-error\))/im;

const textFooter =
  /^Finished in [\d.]+(?:ns|µs|ms|s) on (\d+) files?(?: with (\d+) rules?)? using \d+ threads?\.$/;

function record(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function natural(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function sourceLabel(value: unknown) {
  if (!record(value) || !("span" in value) || !record(value.span)) {
    return false;
  }

  if (!(
    "offset" in value.span &&
    "length" in value.span &&
    "line" in value.span &&
    "column" in value.span
  )) {
    return false;
  }

  const { offset, length, line, column } = value.span;

  return (
    natural(offset) &&
    natural(length) &&
    natural(line) &&
    line > 0 &&
    natural(column) &&
    column > 0
  );
}

type SourceDiagnostic = {
  message: string;
  filename: string;
  severity: "warning" | "error";
  code?: string;
};

const automaticRepairs = new Set([
  "anti-slop(require-readable-spacing)",
  "eslint(prefer-const)",
  "import(newline-after-import)",
  "import(no-mutable-exports)",
  "vitest(padding-around-test-blocks)",
]);

function repairTargets(targets: string[], diagnostics: SourceDiagnostic[]) {
  const candidates = new Set<string>();
  const manual = new Set<string>();

  for (const { filename, code, message } of diagnostics) {
    const file = path.normalize(filename).split(path.sep).join("/");

    if (!targets.some((name) => file === name || file.startsWith(`${name}/`))) {
      throw new Error(`Cannot match diagnostic to a fix target: ${file}`);
    }

    if (
      (code && automaticRepairs.has(code)) ||
      (code === "eslint(object-shorthand)" &&
        message === "Expected property shorthand.")
    ) {
      candidates.add(file);
    } else {
      manual.add(file);
    }
  }

  return [...candidates].filter((file) => !manual.has(file));
}

function sourceDiagnostic(value: unknown): value is SourceDiagnostic {
  if (
    !record(value) ||
    !(
      "message" in value &&
      "severity" in value &&
      "filename" in value &&
      "labels" in value
    )
  ) {
    return false;
  }

  const code = "code" in value ? value.code : undefined;

  if (
    typeof value.message !== "string" ||
    !value.message ||
    toolFailure.test(value.message) ||
    code === "typescript(tsconfig-error)" ||
    (value.severity !== "error" && value.severity !== "warning") ||
    typeof value.filename !== "string" ||
    !value.filename ||
    !Array.isArray(value.labels) ||
    value.labels.length === 0 ||
    !value.labels.every(sourceLabel)
  ) {
    return false;
  }

  if (code === undefined) {
    return true;
  }

  return typeof code === "string" && /^[\w@/-]+\([\w-]+\)$/.test(code);
}

function elapsedTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function classifyText(stdout: string) {
  const plain = stripVTControlCharacters(stdout).trimEnd();

  if (toolFailure.test(plain)) {
    return 2;
  }

  const lines = plain.split(/\r?\n/);

  const finished = textFooter.exec(lines.pop() ?? "");

  if (!finished) {
    return 2;
  }

  if (finished[1] === "0" && lines.every((line) => !line.trim())) {
    return 0;
  }

  if (finished[2] === undefined) {
    return 2;
  }

  const summary = /^Found (\d+) warnings? and (\d+) errors?\.$/.exec(
    lines.pop() ?? "",
  );

  if (!summary) {
    return 2;
  }

  let errors = 0;
  let warnings = 0;
  let elided = 0;

  let section:
    | "between"
    | "message"
    | "source"
    | "after-source"
    | "help"
    | "elided"
    | "after-elided" = "between";

  for (const line of lines) {
    if (!line.trim()) {
      if (section === "elided") {
        return 2;
      }

      if (
        section === "after-source" ||
        section === "help" ||
        section === "after-elided"
      ) {
        section = "between";
      }

      continue;
    }

    if (section === "elided") {
      if (!/^\s*help: \S.* seems like a minified file$/.test(line)) {
        return 2;
      }

      section = "after-elided";
      continue;
    }

    if (section === "after-elided") {
      return 2;
    }

    if (/^\s*[!⚠] File is too long to fit on the screen$/.test(line)) {
      if (section === "message" || section === "source") {
        return 2;
      }

      elided += 1;
      section = "elided";
      continue;
    }

    const header = /^\s*([x×!⚠])\s+(.+)$/.exec(line);

    if (header) {
      if (section === "message" || section === "source") {
        return 2;
      }

      section = "message";

      if (header[1] === "!" || header[1] === "⚠") {
        warnings += 1;
      } else {
        errors += 1;
      }

      continue;
    }

    if (section === "message" && /^\s*[|│] /.test(line)) {
      continue;
    }

    if (
      (section === "message" || section === "after-source") &&
      /^\s*[,╭]?[─-]+\[.+:\d+:\d+\]\s*$/.test(line)
    ) {
      section = "source";
      continue;
    }

    if (section === "source" && /^\s*\.\.\. : \| *$/.test(line)) {
      continue;
    }

    if (section === "source" && /^\s*(?:\d+\s*[|│]|[|│:·])/.test(line)) {
      continue;
    }

    if (section === "source" && /^\s*[`╰][─-]+\s*$/.test(line)) {
      section = "after-source";
      continue;
    }

    if (
      (section === "after-source" || section === "help") &&
      /^\s*(?:help|note):/.test(line)
    ) {
      section = "help";
      continue;
    }

    if (section === "help" && /^ {8,}\S/.test(line)) {
      continue;
    }

    return 2;
  }

  const reportedWarnings = Number(summary[1]);
  const reportedErrors = Number(summary[2]);
  const reported = reportedWarnings + reportedErrors;
  const hidden = reported - warnings - errors;

  if (
    section === "message" ||
    section === "source" ||
    section === "elided" ||
    reportedWarnings < warnings ||
    reportedErrors < errors ||
    (elided === 0 ? hidden !== 0 : hidden < elided) ||
    (finished[1] === "0" && reported > 0)
  ) {
    return 2;
  }

  return reported > 0 ? 1 : 0;
}

function classifyOutput(stdout: string, json: boolean) {
  if (json) {
    const report: unknown = JSON.parse(stdout);

    if (
      !record(report) ||
      !(
        "number_of_files" in report &&
        "number_of_rules" in report &&
        "threads_count" in report &&
        "start_time" in report &&
        "diagnostics" in report
      )
    ) {
      return { status: 2, diagnostics: [] };
    }

    if (
      !natural(report.number_of_files) ||
      (!natural(report.number_of_rules) &&
        !(report.number_of_files === 0 && report.number_of_rules === null)) ||
      !natural(report.threads_count) ||
      report.threads_count === 0 ||
      !elapsedTime(report.start_time) ||
      !Array.isArray(report.diagnostics) ||
      !report.diagnostics.every(sourceDiagnostic) ||
      (report.number_of_files === 0 && report.diagnostics.length > 0)
    ) {
      return { status: 2, diagnostics: [] };
    }

    return {
      status: report.diagnostics.length ? 1 : 0,
      diagnostics: report.diagnostics,
      files: report.number_of_files,
    };
  }

  const footer = textFooter.exec(
    stripVTControlCharacters(stdout).trimEnd().split(/\r?\n/).at(-1) ?? "",
  );

  return {
    status: classifyText(stdout),
    diagnostics: [],
    files: footer ? Number(footer[1]) : undefined,
  };
}

function runOxlint(args: string[], env: NodeJS.ProcessEnv, json: boolean) {
  const result = spawnSync(bin("oxlint"), args, {
    cwd: root,
    env,
    shell: false,
    maxBuffer: constants.MAX_STRING_LENGTH,
  });

  const print = () => {
    if (Buffer.isBuffer(result.stdout) && result.stdout.length > 0) {
      process.stdout.write(result.stdout);
    }

    if (Buffer.isBuffer(result.stderr) && result.stderr.length > 0) {
      process.stderr.write(result.stderr);
    }
  };

  try {
    if (result.error) {
      throw result.error;
    }

    if (result.signal) {
      throw new Error(`Oxlint terminated by ${result.signal}`);
    }

    const { status, diagnostics, files } = classifyOutput(
      result.stdout.toString(),
      json,
    );

    if (status === 2 || result.stderr.length > 0) {
      throw new Error(
        "Oxlint returned an unclassified diagnostic or invalid report",
      );
    }

    if (result.status !== status) {
      throw new Error(`Oxlint failed (exit ${result.status})`);
    }

    return { status, diagnostics, files, print };
  } catch (error) {
    print();
    throw error;
  }
}

function reportSelection(
  targets: string[],
  output: NodeJS.WriteStream,
  count: number | undefined,
  args: string[],
  env: NodeJS.ProcessEnv,
) {
  const requested = [...new Set(targets)].filter((name) => name !== ".");

  if (
    requested.length === 0 ||
    (requested.length === count &&
      requested.every((name) => statSync(path.join(root, name)).isFile()))
  ) {
    return;
  }

  const listing = spawnSync(
    bin("oxlint"),
    [
      ...args,
      "--debug=files",
      "--no-error-on-unmatched-pattern",
      "--",
      ...targets,
    ],
    {
      cwd: root,
      env,
      encoding: "utf-8",
      shell: false,
      maxBuffer: constants.MAX_STRING_LENGTH,
    },
  );

  if (listing.error || listing.status !== 0 || listing.stderr) {
    throw (
      listing.error ??
      new Error(listing.stderr || "Cannot verify the selected lint paths")
    );
  }

  const files = listing.stdout
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((file) => file.split(path.sep).join("/"));

  if (files.length !== count) {
    throw new Error(`Oxlint listed ${files.length} files but checked ${count}`);
  }

  for (const target of requested) {
    if (
      !files.some((file) => file === target || file.startsWith(`${target}/`))
    ) {
      output.write(`Oxlint skipped: ${target}\n`);
    }
  }
}

export function run(
  argv: string[],
  { backendPath }: { backendPath?: string } = {},
) {
  try {
    const paths: string[] = [];
    let typed = false;
    let fix = false;
    let json = false;
    const input = argv.values();

    for (const arg of input) {
      if (arg === "--typed") {
        typed = true;
      } else if (arg === "--fix") {
        fix = true;
      } else if (arg === "--format") {
        const format = input.next().value;

        if (format !== "json") {
          throw new Error(
            `Refused --format ${format ?? "without a value"}. ${usage}`,
          );
        }

        json = true;
      } else if (arg.startsWith("-")) {
        throw new Error(`Refused ${arg}. ${usage}`);
      } else {
        const name = repoPath(arg);

        if (!existsSync(path.join(root, name))) {
          throw new Error(`No file or directory matches ${arg}`);
        }

        checkPathCase(name);
        paths.push(name);
      }
    }

    const suppressions = path.join(root, "oxlint-suppressions.json");

    if (existsSync(suppressions)) {
      throw new Error(`Refusing implicit suppressions: ${suppressions}`);
    }

    const smallBatch =
      paths.length > 0 &&
      paths.length <= smallFileBatchLimit &&
      paths.every((name) => statSync(path.join(root, name)).isFile());

    const threads = threadSettings(
      smallBatch ? 1 : cpus().length,
      process.env.CORE_LINT_PARALLEL,
    );

    const env: NodeJS.ProcessEnv = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !typed || !/^(?:OXLINT_TSGOLINT_|TSRS_)/i.test(key),
        ),
      ),
      RAYON_NUM_THREADS: threads.rayon,
    };

    if (typed) {
      const backend = backendPath ?? resolveLintBackend(root);

      if (!existsSync(backend)) {
        throw new Error(`Missing TSRS lint backend: ${backend}`);
      }

      env.OXLINT_TSGOLINT_PATH = backend;
      env.TSRS_FAST = "0";
    }

    const args = [
      "--config",
      path.join(root, "oxlint.config.mts"),
      "--disable-nested-config",
      "--deny-warnings",
      threads.argument,
    ];

    if (typed) {
      args.push(
        "--type-aware",
        "--report-unused-disable-directives-severity=error",
      );
    }

    let targets = paths.length ? paths : ["."];
    const feedback = fix && !json ? process.stdout : process.stderr;

    // Always name the format: under GitHub Actions Oxlint otherwise switches to its `github`
    // reporter, which drops the tool-failure text classified below.
    const lint = (files: string[], format: "json" | "default", write = false) =>
      runOxlint(
        [
          ...args,
          ...(write ? ["--fix"] : []),
          "--format",
          format,
          "--no-error-on-unmatched-pattern",
          "--",
          ...files,
        ],
        env,
        format === "json",
      );

    // --fix is a manual command for a trusted checkout. Its scope checks guard against mistakes, not a
    // hostile tree: a path swapped for a link after the check still reaches Oxlint. Hooks and CI never pass --fix.
    if (fix) {
      checkFixScope(targets);

      if (targets.includes(".")) {
        throw new Error("Name specific files or subdirectories to fix");
      }

      const { included, ignored } = partitionTargets(root, targets);

      if (!included.length) {
        throw new Error(
          `All fix targets are ignored by Git: ${ignored.join(", ")}`,
        );
      }

      for (const file of ignored) {
        feedback.write(`Oxlint skipped: ${file}\n`);
      }

      targets = included;
      const preview = lint(targets, "json");
      const safe = repairTargets(targets, preview.diagnostics);

      if (safe.length) {
        checkFixScope(safe);
        lint(safe, "json", true);
      } else if (json || preview.status === 0) {
        reportSelection(targets, feedback, preview.files, args, env);

        if (json) {
          preview.print();
        } else {
          feedback.write(
            `Oxlint checked ${preview.files} file(s), no fixes needed.\n`,
          );
        }

        return preview.status;
      }
    }

    const result = lint(targets, json ? "json" : "default");
    result.print();

    if ((paths.length === 0 || paths.includes(".")) && result.files === 0) {
      throw new Error("The root lint run matched no file");
    }

    reportSelection(targets, feedback, result.files, args, env);

    return result.status;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));

    return 2;
  }
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = run(process.argv.slice(2));
}
