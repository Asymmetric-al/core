import { QUALIFIED_NAME_SOURCE } from "./sql-signature.mjs";

const DOLLAR_TAG_RE =
  /\$(?:[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF]*)?\$/y;

const WORD_START_RE = /[A-Za-z_\u0080-\uFFFF]/;
const WORD_PART_RE = /[A-Za-z0-9_$\u0080-\uFFFF]/;

const ROUTINE_HEAD_RE =
  /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b/i;

export const ALTER_TABLE_RE = new RegExp(
  `^ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?(${QUALIFIED_NAME_SOURCE})(?:\\s*\\*)?\\s+([\\s\\S]+)$`,
  "i",
);

const ISSUE_KEY_RE = /\bissue=AL-\d+\b/;

export function countNewlines(text, from, to) {
  let count = 0;

  for (let k = from; k < to; k += 1) {
    if (text[k] === "\n") {
      count += 1;
    }
  }

  return count;
}

export function readSqlComment(sql, start) {
  if (sql.startsWith("--", start)) {
    const end = sql.indexOf("\n", start + 2);

    return { end: end === -1 ? sql.length : end, replacement: "" };
  }

  if (!sql.startsWith("/*", start)) {
    return null;
  }

  let depth = 1;
  let replacement = "";
  let i = start + 2;

  while (i < sql.length && depth > 0) {
    if (sql.startsWith("/*", i)) {
      depth += 1;
      i += 2;
    } else if (sql.startsWith("*/", i)) {
      depth -= 1;
      i += 2;
    } else {
      if (sql[i] === "\n") {
        replacement += "\n";
      }

      i += 1;
    }
  }

  return { end: i, replacement: `${replacement} ` };
}

export function stripCommentsAndLiteralsFromSql(sql, dollarBodies) {
  let out = "";
  let i = 0;
  let line = 1;
  let lineCountedTo = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i];
    const comment = readSqlComment(sql, i);

    if (comment) {
      out += comment.replacement;
      i = comment.end;
      continue;
    }

    if (ch === '"') {
      out += ch;
      i += 1;

      while (i < n) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          out += '""';
          i += 2;
        } else if (sql[i] === '"') {
          out += '"';
          i += 1;
          break;
        } else {
          out += sql[i];
          i += 1;
        }
      }

      continue;
    }

    if (ch === "'") {
      const escapes =
        /[eE]/.test(sql[i - 1] ?? "") &&
        !/[A-Za-z0-9_$]/.test(sql[i - 2] ?? "");

      i += 1;

      while (i < n) {
        if (escapes && sql[i] === "\\") {
          if (sql[i + 1] === "\n") {
            out += "\n";
          }

          i += 2;
        } else if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
        } else if (sql[i] === "'") {
          i += 1;
          break;
        } else {
          if (sql[i] === "\n") {
            out += "\n";
          }

          i += 1;
        }
      }

      out += "''";
      continue;
    }

    if (WORD_START_RE.test(ch)) {
      const start = i++;

      while (i < n && WORD_PART_RE.test(sql[i])) {
        i += 1;
      }

      out += sql.slice(start, i);
      continue;
    }

    if (ch === "$") {
      DOLLAR_TAG_RE.lastIndex = i;
      const tagMatch = DOLLAR_TAG_RE.exec(sql);

      if (tagMatch) {
        const tag = tagMatch[0];
        const end = sql.indexOf(tag, i + tag.length);

        if (end !== -1) {
          const newlines = countNewlines(sql, i, end + tag.length);

          if (Array.isArray(dollarBodies)) {
            line += countNewlines(sql, lineCountedTo, i);
            lineCountedTo = i;
            out += `$${dollarBodies.length}$`;
            dollarBodies.push({ text: sql.slice(i + tag.length, end), line });
          }

          out += `${"\n".repeat(newlines)} `;
          i = end + tag.length;
          continue;
        }
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

export function splitStatementsWithLines(text) {
  const statements = [];
  let start = 0;
  let line = 1;
  let stmtLine = 1;
  let atomicStatement = null;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (ch === '"') {
      const close = text.indexOf('"', i + 1);
      const end = close === -1 ? text.length - 1 : close;
      line += countNewlines(text, i, end);
      i = end;
    } else if (
      WORD_START_RE.test(ch) &&
      !WORD_PART_RE.test(text[i - 1] ?? "")
    ) {
      const begin = i;

      while (i + 1 < text.length && WORD_PART_RE.test(text[i + 1])) {
        i += 1;
      }

      const word = text.slice(begin, i + 1).toUpperCase();

      if (
        atomicStatement === null &&
        word === "BEGIN" &&
        ROUTINE_HEAD_RE.test(text.slice(start, begin))
      ) {
        const atomic = /^\s+ATOMIC(?![\w$])/i.exec(text.slice(i + 1));

        if (atomic) {
          atomicStatement = i + 1 + atomic[0].length;
        }
      } else if (
        atomicStatement !== null &&
        word === "END" &&
        !text.slice(atomicStatement, begin).trim()
      ) {
        atomicStatement = null;
      }
    } else if (ch === ";" && atomicStatement !== null) {
      atomicStatement = i + 1;
    } else if (ch === ";") {
      const raw = text.slice(start, i);

      if (raw.trim() !== "") {
        statements.push({ text: raw, line: stmtLine });
      }

      start = i + 1;
      stmtLine = line;
    } else if (ch === "\n") {
      line += 1;

      if (text.slice(start, i + 1).trim() === "") {
        stmtLine = line;
      }
    }
  }

  const tail = text.slice(start);

  if (tail.trim() !== "") {
    statements.push({ text: tail, line: stmtLine });
  }

  return statements;
}

export function leadingCommentLines(sql) {
  const comments = [];

  for (const rawLine of sql.split(/\r?\n/)) {
    const line = rawLine.trim();

    if (line === "") {
      continue;
    }

    if (!line.startsWith("--")) {
      break;
    }

    comments.push(line);
  }

  return comments;
}

export function hasIssueAndReason(body) {
  return (
    ISSUE_KEY_RE.test(body) &&
    /[\p{L}\p{N}]/u.test(body.replaceAll(/\bissue=AL-\d+\b/g, ""))
  );
}

export function hasIssueKey(body) {
  return ISSUE_KEY_RE.test(body);
}
