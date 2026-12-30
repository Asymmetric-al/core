import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
  commentKey,
  inCommentBanScope,
} from "../../tooling/eslint-config/comment-classification.mjs";
import { commentsIn } from "../lib/read-comments.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import {
  DEFAULT_BASE,
  git,
  parseNameStatus,
  resolveQualityBase,
} from "../lib/quality-base.mjs";

export { parseNameStatus } from "../lib/quality-base.mjs";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const SKILL = "docs/ai/skills/delete-comment/SKILL.md";

function commentOnlyLines(text, comments) {
  const starts = [0];

  for (let index = text.indexOf("\n"); index !== -1;) {
    starts.push(index + 1);
    index = text.indexOf("\n", index + 1);
  }

  const covered = new Map();

  for (const comment of comments) {
    const [from, to] = comment.range;

    for (
      let line = comment.loc.start.line;
      line <= comment.loc.end.line;
      line += 1
    ) {
      const lineStart = starts[line - 1] ?? 0;
      const lineEnd = starts[line] ?? text.length;
      const spans = covered.get(line) ?? [];
      spans.push([Math.max(from, lineStart), Math.min(to, lineEnd)]);
      covered.set(line, spans);
    }
  }

  let lines = 0;

  for (const [line, spans] of covered) {
    let residue = "";
    let cursor = starts[line - 1] ?? 0;

    for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
      residue += text.slice(cursor, from);
      cursor = Math.max(cursor, to);
    }

    residue += text.slice(cursor, starts[line] ?? text.length);

    if (/^[\s{}]*$/.test(residue)) {
      lines += 1;
    }
  }

  return lines;
}

function measure(text, comments) {
  return { count: comments.length, lines: commentOnlyLines(text, comments) };
}

export function measureComments(text, file) {
  return measure(text, commentsIn(text, file));
}

function readMeasuredFile(root, file) {
  let text;

  try {
    text = readFileSync(path.join(root, file), "utf-8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }

    throw error;
  }

  const comments = commentsIn(text, file, { root });

  return {
    ...measure(text, comments),
    entries: comments.map((comment) => ({
      key: commentKey(comment),
      line: comment.loc.start.line,
    })),
  };
}

function measureTree(root) {
  const measured = new Map();

  const files = git(root, ["ls-files", "-z"])
    .split("\0")
    .filter((file) => file !== "" && inCommentBanScope(file));

  for (const file of files) {
    const entry = readMeasuredFile(root, file);

    if (entry !== null) {
      measured.set(file, entry);
    }
  }

  return measured;
}

function newCommentLines(entries, previous) {
  const remaining = new Map();

  for (const comment of previous) {
    const key = commentKey(comment);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }

  const lines = [];

  for (const { key, line } of entries) {
    const available = remaining.get(key) ?? 0;

    if (available > 0) {
      remaining.set(key, available - 1);
    } else {
      lines.push(line);
    }
  }

  return lines;
}

function findGrowth(root, base) {
  const grown = [];
  const changes = new Map();

  for (const change of parseNameStatus(
    git(root, ["diff", "--name-status", "-M", "-l0", "-z", base, "--"]),
  )) {
    changes.set(change.file, change);
  }

  for (const file of git(root, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]).split("\0")) {
    if (file !== "" && !changes.has(file)) {
      changes.set(file, { status: "A", file });
    }
  }

  let checked = 0;

  for (const change of changes.values()) {
    if (change.status === "D" || !inCommentBanScope(change.file)) {
      continue;
    }

    const current = readMeasuredFile(root, change.file);

    if (current === null) {
      continue;
    }

    checked += 1;

    if (!current.count) {
      continue;
    }

    const file = change.from ?? change.file;

    const previous =
      change.status === "A" || change.status === "C" || !inCommentBanScope(file)
        ? []
        : commentsIn(git(root, ["show", `${base}:${file}`]), file, {
            root,
            base,
          });

    const lines = newCommentLines(current.entries, previous);

    if (lines.length > 0) {
      grown.push({
        file: change.file,
        count: current.count,
        before: previous.length,
        lines,
      });
    }
  }

  return {
    checked,
    grown: grown.sort((a, b) => (a.file < b.file ? -1 : 1)),
  };
}

function area(file) {
  const parts = file.split("/");

  if (parts.length === 1) {
    return "(root)";
  }

  return parts.length === 2 ? parts[0] : `${parts[0]}/${parts[1]}`;
}

function report(measured, log) {
  const areas = new Map();

  for (const [file, { count, lines }] of measured) {
    const entry = areas.get(area(file)) ?? {
      files: 0,
      commented: 0,
      comments: 0,
      lines: 0,
    };

    entry.files += 1;
    entry.commented += count > 0 ? 1 : 0;
    entry.comments += count;
    entry.lines += lines;
    areas.set(area(file), entry);
  }

  const rows = [...areas].sort(
    (a, b) => b[1].lines - a[1].lines || (a[0] < b[0] ? -1 : 1),
  );

  const total = { files: 0, commented: 0, comments: 0, lines: 0 };

  for (const [, entry] of rows) {
    for (const key of Object.keys(total)) {
      total[key] += entry[key];
    }
  }

  const table = [
    ["area", "files", "with comments", "comments", "comment-only lines"],
    ...rows.map(([name, entry]) => [
      name,
      entry.files,
      entry.commented,
      entry.comments,
      entry.lines,
    ]),
    ["total", total.files, total.commented, total.comments, total.lines],
  ].map((row) => row.map(String));

  const widths = table[0].map((_, column) =>
    Math.max(...table.map((row) => row[column].length)),
  );

  for (const row of table) {
    log(
      row
        .map((cell, column) =>
          column === 0
            ? cell.padEnd(widths[column])
            : cell.padStart(widths[column]),
        )
        .join("  "),
    );
  }
}

export function runCommentRatchet({
  root = repositoryRoot,
  args = process.argv.slice(2),
  env = process.env,
  log = console.log,
  error = console.error,
} = {}) {
  const { values } = parseArgs({
    args,
    options: {
      report: { type: "boolean" },
      base: { type: "string" },
      "require-base": { type: "boolean" },
    },
  });

  if (values.report) {
    report(measureTree(root), log);

    return 0;
  }

  const requested = values.base ?? (env.COMMENT_RATCHET_BASE || undefined);

  const base = resolveQualityBase(root, {
    requested,
    pushedFrom: env.COMMENT_RATCHET_PUSHED_FROM,
    eventSha: env.QUALITY_RATCHET_BASE_SHA,
    requireBase: values["require-base"],
  });

  if (base === null) {
    log(
      `comment ratchet: ${DEFAULT_BASE} is not available, so growth since the base was not checked.`,
    );

    return 0;
  }

  const { checked, grown } = findGrowth(root, base);

  if (grown.length > 0) {
    error(
      `comment ratchet: ${grown.length} file(s) contain new or replaced comments since ${base.slice(0, 12)}.`,
    );

    for (const { file, count, before, lines } of grown) {
      error(`  ${file}: ${before} -> ${count}`);

      for (const line of lines) {
        error(`  ${file}:${line} new or replaced comment`);
      }
    }

    error(`Comments are banned in source. Delete the new comments (${SKILL}).`);

    return 1;
  }

  log(
    `comment ratchet: checked ${checked} changed file(s) against ${base.slice(0, 12)}, none new.`,
  );

  return 0;
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exitCode = runCommentRatchet();
  } catch (error) {
    console.error(`comment ratchet: ${error.message}`);
    process.exitCode = 2;
  }
}
