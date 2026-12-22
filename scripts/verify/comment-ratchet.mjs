import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
  commentBaselineFile,
  inCommentBanScope,
} from "../../tooling/eslint-config/no-comments.mjs";
import {
  bannedIn,
  mayHoldComments,
  parseSource,
} from "../lib/source-comments.mjs";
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
const WRITE_COMMAND = "bun run verify:comments -- --write";

const USAGE =
  "Usage: node scripts/verify/comment-ratchet.mjs [--write | --report] [--base <git ref>] [--require-base]";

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

function commentsIn(text, file) {
  return mayHoldComments(text)
    ? bannedIn(parseSource(text, file), text, file)
    : [];
}

function measure(text, comments) {
  return { count: comments.length, lines: commentOnlyLines(text, comments) };
}

export function measureComments(text, file) {
  return measure(text, commentsIn(text, file));
}

function commentKey(comment) {
  return `${comment.type}:${comment.value.replaceAll("\r\n", "\n")}`;
}

function measureTree(root) {
  const measured = new Map();

  const files = git(root, ["ls-files", "-z"])
    .split("\0")
    .filter((file) => file !== "" && inCommentBanScope(file));

  for (const file of files) {
    let text;

    try {
      text = readFileSync(path.join(root, file), "utf-8");
    } catch (error) {
      if (error.code === "ENOENT") {
        continue;
      }

      throw error;
    }

    const comments = commentsIn(text, file);
    measured.set(file, {
      ...measure(text, comments),
      entries: comments.map((comment) => ({
        key: commentKey(comment),
        line: comment.loc.start.line,
      })),
    });
  }

  return measured;
}

export function compareToBaseline(counts, baseline) {
  const mismatches = [];

  for (const file of new Set([
    ...Object.keys(counts),
    ...Object.keys(baseline),
  ])) {
    const count = counts[file] ?? 0;
    const recorded = baseline[file] ?? 0;

    if (count !== recorded) {
      mismatches.push({ file, count, recorded });
    }
  }

  return mismatches.sort((a, b) => (a.file < b.file ? -1 : 1));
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

function findGrowth(root, base, measured) {
  const grown = [];

  const changes = parseNameStatus(
    git(root, ["diff", "--name-status", "-M", "-l0", "-z", base, "--"]),
  );

  for (const change of changes) {
    const current = measured.get(change.file);

    if (change.status === "D" || !current?.count) {
      continue;
    }

    const file = change.from ?? change.file;

    const previous =
      change.status === "A" || change.status === "C" || !inCommentBanScope(file)
        ? []
        : commentsIn(git(root, ["show", `${base}:${file}`]), file);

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

  return grown.sort((a, b) => (a.file < b.file ? -1 : 1));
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

function readBaseline(root) {
  try {
    return JSON.parse(
      readFileSync(path.join(root, commentBaselineFile), "utf-8"),
    );
  } catch (error) {
    if (error.code === "ENOENT") {
      return {};
    }

    throw new Error(`Cannot read ${commentBaselineFile}: ${error.message}`, {
      cause: error,
    });
  }
}

const total = (counts) =>
  Object.values(counts).reduce((sum, count) => sum + count, 0);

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
      write: { type: "boolean" },
      report: { type: "boolean" },
      base: { type: "string" },
      "require-base": { type: "boolean" },
    },
  });

  if (values.write && values.report) {
    throw new Error(USAGE);
  }

  const measured = measureTree(root);

  if (values.report) {
    report(measured, log);

    return 0;
  }

  const counts = Object.fromEntries(
    [...measured]
      .flatMap(([file, { count }]) => (count > 0 ? [[file, count]] : []))
      .sort((a, b) => (a[0] < b[0] ? -1 : 1)),
  );

  const requested = values.base ?? (env.COMMENT_RATCHET_BASE || undefined);

  const base = resolveQualityBase(root, {
    requested,
    pushedFrom: env.COMMENT_RATCHET_PUSHED_FROM,
    eventSha: env.QUALITY_RATCHET_BASE_SHA,
    requireBase: values["require-base"],
  });

  if (base === null && values.write) {
    error(
      `comment ratchet: cannot write the baseline without a base to compare with. Fetch ${DEFAULT_BASE} or pass --base <git ref>.`,
    );

    return 1;
  }

  const grown = base === null ? [] : findGrowth(root, base, measured);

  if (base === null) {
    log(
      `comment ratchet: ${DEFAULT_BASE} is not available, so growth since the base was not checked.`,
    );
  }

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

  const baseline = readBaseline(root);

  if (values.write) {
    mkdirSync(path.dirname(path.join(root, commentBaselineFile)), {
      recursive: true,
    });
    writeFileSync(
      path.join(root, commentBaselineFile),
      `${JSON.stringify(counts, null, 2)}\n`,
    );
    log(
      `comment ratchet: baseline written: ${Object.keys(counts).length} files, ${total(counts)} comments (was ${Object.keys(baseline).length} files, ${total(baseline)} comments).`,
    );

    return 0;
  }

  const mismatches = compareToBaseline(counts, baseline);

  if (mismatches.length > 0) {
    error(
      `comment ratchet: ${commentBaselineFile} is out of date for ${mismatches.length} file(s).`,
    );

    for (const { file, count, recorded } of mismatches) {
      error(`  ${file}: baseline ${recorded}, now ${count}`);
    }

    error(`Run: ${WRITE_COMMAND}`);

    return 1;
  }

  log(
    `comment ratchet: ${Object.keys(counts).length} files, ${total(counts)} comments, none new.`,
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
