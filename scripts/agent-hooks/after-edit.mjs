#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  partiallyStaged,
  partitionTargets,
} from "../../tooling/quality/targets.mts";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

export function realPath(file) {
  const missing = [];
  let current = path.resolve(file);

  for (;;) {
    try {
      return path.join(realpathSync(current), ...missing.reverse());
    } catch {
      const parent = path.dirname(current);

      if (parent === current) {
        return path.resolve(file);
      }

      missing.push(path.basename(current));
      current = parent;
    }
  }
}

export const HOOK_ROOT = realPath(
  fileURLToPath(new URL("../../", import.meta.url)),
);

const LINTED =
  /^(?:(?:apps|packages|tooling|scripts|tests)\/.+|[^/]+)\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

const NEVER_SEGMENTS = new Set([".git", ".next", ".turbo", "node_modules"]);

const NEVER_PREFIXES = [
  ".agents/",
  ".agent/",
  ".next-docs/",
  ".claude/skills/",
  ".claude/commands/",
  ".claude/agents/",
  ".cursor/skills/",
  "vendor/",
];

const NEVER_FILES = new Set(["apps/admin/payload-types.ts"]);
const SUMMARY_PROBLEMS = 8;
const UNQUOTABLE = /['\u2018-\u201B\p{Cc}]/u;
export const HOOK_BUDGET_MS = 100_000;
const MIN_TOOL_MS = 5000;

function parseJson(text) {
  try {
    const value = JSON.parse(text);

    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function resolveFrom(base, file) {
  if (typeof file !== "string" || file.trim() === "") {
    return null;
  }

  return path.resolve(typeof base === "string" ? base : process.cwd(), file);
}

const PATCH_HEADER = /^\*\*\* (Add File|Delete File|Update File): (.+)$/;
const MOVE_HEADER = /^\*\*\* Move to: (.+)$/;

function patchedFiles(command) {
  const text = Array.isArray(command) ? command.join("\n") : String(command);
  const files = [];
  let state = "before";
  let movable = null;

  for (const line of text.split(/\r?\n/)) {
    if (state === "before") {
      if (line.trim() === "*** Begin Patch") {
        state = "patch";
      }

      continue;
    }

    if (state === "ended") {
      break;
    }

    const header = state === "update" ? line.trimEnd() : line.trim();

    if (header === "*** End Patch") {
      state = "ended";
      continue;
    }

    const match = PATCH_HEADER.exec(header);

    if (match) {
      const [, kind, file] = match;

      if (kind !== "Delete File") {
        files.push(file);
      }

      movable = kind === "Update File" ? files.length - 1 : null;
      state = kind === "Update File" ? "update" : "patch";
      continue;
    }

    if (state !== "update") {
      continue;
    }

    const move = movable === null ? null : MOVE_HEADER.exec(header);

    if (move) {
      files[movable] = move[1];
    }

    movable = null;
  }

  return files;
}

export function parsePayload(harness, text) {
  const payload = parseJson(text);

  if (!payload) {
    return [];
  }

  let files = [];
  let base = payload.cwd;

  if (harness === "claude") {
    files = [payload.tool_input?.file_path];
  } else if (harness === "codex") {
    if (payload.tool_name !== "apply_patch") {
      return [];
    }

    const command = payload.tool_input?.command;

    if (command === undefined || command === null) {
      return [];
    }

    files = patchedFiles(command);
  } else if (harness === "cursor") {
    files = [payload.file_path];
    base = Array.isArray(payload.workspace_roots)
      ? payload.workspace_roots[0]
      : undefined;
  } else {
    return [];
  }

  return [
    ...new Set(
      files
        .map((file) => resolveFrom(base, file))
        .filter((file) => file !== null),
    ),
  ];
}

function isFile(file) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function relativeName(root, file) {
  return path.relative(root, file).split(path.sep).join("/");
}

function normalizedReportPath(root, filename) {
  if (!filename) {
    return "";
  }

  const cleaned = filename.replace(/^\.\//, "");

  if (path.isAbsolute(cleaned)) {
    return relativeName(root, cleaned);
  }

  return cleaned.split(path.sep).join("/");
}

function outsideCheckout(relative) {
  return (
    relative === "" ||
    relative === ".." ||
    relative.startsWith("../") ||
    path.isAbsolute(relative)
  );
}

export function classifyEdit(root, file, exists = isFile, real = realPath) {
  const checkout = real(root);
  const target = real(file);
  const relative = relativeName(checkout, target);

  if (outsideCheckout(relative)) {
    return { action: "skip", reason: "outside the checkout" };
  }

  if (target !== file) {
    const suffix = path.sep + relative.split("/").join(path.sep);

    if (
      !outsideCheckout(relativeName(checkout, file)) ||
      !file.endsWith(suffix) ||
      real(file.slice(0, -suffix.length)) !== checkout
    ) {
      return { action: "skip", reason: "link inside the checkout" };
    }
  }

  if (
    relative.split("/").some((segment) => NEVER_SEGMENTS.has(segment)) ||
    NEVER_PREFIXES.some((prefix) => relative.startsWith(prefix)) ||
    NEVER_FILES.has(relative)
  ) {
    return { action: "skip", reason: "generated, mirrored or vendored" };
  }

  if (!exists(file)) {
    return { action: "skip", reason: "deleted" };
  }

  return { action: LINTED.test(relative) ? "lint-and-format" : "format" };
}

function lintedFiles(edits, lint) {
  return lint
    ? edits
        .filter((edit) => edit.action === "lint-and-format")
        .map((edit) => edit.file)
    : [];
}

export function unavailableTools({ edits, tools, lint = true }) {
  const linted = lintedFiles(edits, lint);

  return [
    ...(tools.oxfmt
      ? []
      : [{ tool: "oxfmt", files: edits.map((edit) => edit.file) }]),
    ...(tools.oxlint || linted.length === 0
      ? []
      : [{ tool: "oxlint", files: linted }]),
  ];
}

function writableFiles(root, files, lines) {
  const names = files.map((file) => relativeName(root, file));

  try {
    const { included, ignored } = partitionTargets(root, names);
    const blocked = new Set(partiallyStaged(root, included));

    for (const name of ignored) {
      lines.push(`Oxfmt skipped: ${name} (Git-ignored)`);
    }

    for (const name of blocked) {
      lines.push(`Oxfmt skipped: ${name} (partially staged)`);
    }

    return included
      .filter((name) => !blocked.has(name))
      .map((name) => path.join(root, name));
  } catch {
    lines.push(
      `Oxfmt skipped: ${names.join(", ")} (could not verify Git ignore and staging status)`,
    );

    return [];
  }
}

export function buildCommands({
  root,
  edits,
  node,
  tools,
  lint = true,
  formatFiles = edits.map((edit) => edit.file),
}) {
  const commands =
    tools.oxfmt && formatFiles.length
      ? [
          {
            tool: "oxfmt",
            files: formatFiles,
            command: node,
            args: [
              path.join(root, "node_modules", "oxfmt", "bin", "oxfmt"),
              "--no-error-on-unmatched-pattern",
              "--disable-nested-config",
              ...(formatFiles.length <= 4 ? ["--threads=1"] : []),
              "--write",
              ...formatFiles,
            ],
            cwd: root,
          },
        ]
      : [];

  const linted = lintedFiles(edits, lint);

  if (tools.oxlint && linted.length > 0) {
    commands.push({
      tool: "oxlint",
      files: linted,
      command: node,
      args: [
        path.join(root, "tooling", "quality", "lint.mts"),
        "--format",
        "json",
        ...linted,
      ],
      cwd: root,
    });
  }

  return commands;
}

export function oxlintResults(output) {
  try {
    const parsed = JSON.parse(output);

    return parsed &&
      typeof parsed === "object" &&
      Array.isArray(parsed.diagnostics)
      ? parsed.diagnostics
      : null;
  } catch {
    return null;
  }
}

export function summarizeOxlint(output, root) {
  const diagnostics = oxlintResults(output) ?? [];
  const byFile = new Map();

  for (const diagnostic of diagnostics) {
    if (
      !diagnostic ||
      typeof diagnostic !== "object" ||
      (diagnostic.severity !== "error" && diagnostic.severity !== "warning")
    ) {
      continue;
    }

    const file = normalizedReportPath(root, diagnostic.filename ?? "");
    const list = byFile.get(file) ?? [];
    list.push(diagnostic);
    byFile.set(file, list);
  }

  const lines = [];

  for (const [file, problems] of byFile) {
    const count = problems.length;

    const named = file.startsWith("-") ? `./${file}` : file;

    const fix = UNQUOTABLE.test(file)
      ? "before staging"
      : `before using bun run fix -- '${named}'`;

    lines.push(
      `${file}: ${count} Oxlint problem${count === 1 ? "" : "s"} (review manual repairs in docs/ai/rules/code-quality.md ${fix}):`,
    );

    for (const problem of problems.slice(0, SUMMARY_PROBLEMS)) {
      const span = problem.labels?.[0]?.span;
      const line = span?.line ?? 0;
      const column = span?.column ?? 0;
      const code = problem.code ? `${problem.code} ` : "";
      const message = String(problem.message ?? "").split("\n")[0];
      lines.push(`  ${line}:${column} ${code}${message}`);
    }

    if (count > SUMMARY_PROBLEMS) {
      lines.push(`  …and ${count - SUMMARY_PROBLEMS} more`);
    }
  }

  return lines;
}

function outputLines(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function snapshot(files, read, root, lines, unreadable) {
  const contents = new Map();

  for (const file of files) {
    try {
      contents.set(file, read(file));
    } catch {
      unreadable.add(file);
      lines.push(
        `${relativeName(root, file)}: could not read the file. Check it again if it still exists.`,
      );
    }
  }

  return contents;
}

function formatErrors(result) {
  const errors = outputLines(result.stderr).slice(0, 3);

  return [
    `Oxfmt could not format every edited file${errors.length ? ":" : "."}`,
    ...errors.map((line) => `  ${line}`),
  ];
}

function didNot(root, command) {
  const names = command.files.map((file) => relativeName(root, file));
  const verb = command.tool === "oxlint" ? "lint" : "format";

  return `The edit hook did not ${verb} ${names.join(", ")}`;
}

function notChecked(root, command, why) {
  const check = command.tool === "oxlint" ? "lint" : "check formatting";

  return [
    `${didNot(root, command)}: ${why}. Pre-commit and CI still ${check}.`,
  ];
}

function notInstalled(root, command) {
  const name = command.tool === "oxlint" ? "Oxlint" : "Oxfmt";
  const check = command.tool === "oxlint" ? "lints" : "checks formatting";

  return [
    `${didNot(root, command)}: ${name} is not installed in this checkout. Run bun install --frozen-lockfile. CI still ${check}.`,
  ];
}

function oxlintReport(result, command, root) {
  const messages = outputLines(result.stderr);

  const skipped = messages.filter((line) =>
    line.startsWith("Oxlint skipped: "),
  );

  if (result.status === 2) {
    const reason = messages.find(
      (line) => !line.startsWith("Oxlint skipped: "),
    );

    return [
      ...skipped,
      ...notChecked(
        root,
        command,
        `Oxlint failed${reason ? ` (${reason})` : ""}`,
      ),
    ];
  }

  const diagnostics = oxlintResults(result.stdout);

  if (diagnostics === null) {
    return [
      ...skipped,
      ...notChecked(root, command, "Oxlint printed no readable results"),
    ];
  }

  return [...skipped, ...summarizeOxlint(result.stdout, root)];
}

export function hookResponse(harness, lines) {
  if (lines.length === 0) {
    return { exit: 0, stdout: "", stderr: "" };
  }

  const text = lines.join("\n");

  if (harness === "claude" || harness === "codex") {
    return {
      exit: 0,
      stdout: JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PostToolUse",
          additionalContext: text,
        },
      }),
      stderr: "",
    };
  }

  return { exit: 0, stdout: "", stderr: `${text}\n` };
}

function installedTools(root) {
  const oxlintBin = process.platform === "win32" ? "oxlint.exe" : "oxlint";

  return {
    oxlint:
      isFile(path.join(root, "tooling", "quality", "lint.mts")) &&
      isFile(path.join(root, "node_modules", ".bin", oxlintBin)),
    oxfmt: isFile(path.join(root, "node_modules", "oxfmt", "bin", "oxfmt")),
  };
}

function runTool(command, timeout) {
  return spawnSync(command.command, command.args, {
    cwd: command.cwd,
    encoding: "utf-8",
    shell: false,
    timeout,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
}

export function afterEdit({
  harness,
  input,
  env = process.env,
  root = HOOK_ROOT,
  exists = isFile,
  tools = installedTools,
  writable = writableFiles,
  run = runTool,
  read = (file) => readFileSync(file),
  clock = Date.now,
  budgetMs = HOOK_BUDGET_MS,
}) {
  const deadline = clock() + budgetMs;
  const mode = env.ASYM_EDIT_HOOK ?? "";

  if (mode === "off") {
    return hookResponse(harness, []);
  }

  const edits = parsePayload(harness, input)
    .map((file) => ({
      file: realPath(file),
      ...classifyEdit(root, file, exists),
    }))
    .filter((edit) => edit.action !== "skip");

  if (edits.length === 0) {
    return hookResponse(harness, []);
  }

  const lines = [];
  const unreadable = new Set();
  const available = tools(root);
  const lint = mode !== "format";

  for (const command of buildCommands({
    root,
    edits,
    node: process.execPath,
    tools: available,
    formatFiles: available.oxfmt
      ? writable(
          root,
          edits.map((edit) => edit.file),
          lines,
        )
      : [],
    lint,
  })) {
    const before =
      command.tool === "oxfmt"
        ? snapshot(command.files, read, root, lines, unreadable)
        : null;

    if (unreadable.size > 0) {
      command.files = command.files.filter((file) => !unreadable.has(file));

      if (!command.files.length) {
        continue;
      }

      command.args = command.args.filter((arg) => !unreadable.has(arg));
    }

    const left = deadline - clock();

    if (left < MIN_TOOL_MS) {
      lines.push(
        ...notChecked(root, command, `its ${budgetMs / 1000} s budget ran out`),
      );
      continue;
    }

    const result = run(command, left);
    const name = command.tool === "oxlint" ? "Oxlint" : "Oxfmt";

    if (before) {
      const after = snapshot(command.files, read, root, lines, unreadable);

      for (const [file, bytes] of after) {
        if (!bytes.equals(before.get(file))) {
          lines.push(
            `${relativeName(root, file)}: reformatted by Oxfmt; re-read it before the next edit.`,
          );
        }
      }
    }

    if (result.error?.code === "ETIMEDOUT") {
      lines.push(
        ...notChecked(
          root,
          command,
          `${name} did not finish within the hook's ${budgetMs / 1000} s budget`,
        ),
      );
      continue;
    }

    if (result.error || result.signal) {
      lines.push(
        ...notChecked(
          root,
          command,
          result.error
            ? `${name} could not run (${result.error.code ?? result.error.message})`
            : `${name} was stopped by ${result.signal}`,
        ),
      );
      continue;
    }

    if (command.tool === "oxlint") {
      lines.push(...oxlintReport(result, command, root));
    } else if (result.status !== 0) {
      lines.push(...formatErrors(result));
    }
  }

  for (const missing of unavailableTools({ edits, tools: available, lint })) {
    lines.push(...notInstalled(root, missing));
  }

  return hookResponse(harness, lines);
}

function main() {
  let response;

  try {
    response = afterEdit({
      harness: process.argv[2],
      input: readFileSync(0, "utf-8"),
    });
  } catch {
    response = { exit: 0, stdout: "", stderr: "" };
  }

  if (response.stdout) {
    process.stdout.write(response.stdout);
  }

  if (response.stderr) {
    process.stderr.write(response.stderr);
  }

  return response.exit;
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = main();
}
