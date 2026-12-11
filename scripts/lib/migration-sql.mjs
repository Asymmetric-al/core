import { QUALIFIED_NAME_SOURCE } from "./sql-signature.mjs";

const DOLLAR_TAG_RE = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;
const WORD_START_RE = /[A-Za-z_]/;
const WORD_PART_RE = /[A-Za-z0-9_$]/;
const ROUTINE_HEAD_RE =
  /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b/i;

export const ALTER_TABLE_RE = new RegExp(
  `^ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?(${QUALIFIED_NAME_SOURCE})(?:\\s*\\*)?\\s+([\\s\\S]+)$`,
  "i",
);

const ISSUE_KEY_RE = /\bissue=AL-\d+\b/;

function countNewlines(text, from, to) {
  let count = 0;
  for (let k = from; k < to; k += 1) if (text[k] === "\n") count += 1;
  return count;
}

export function stripCommentsAndLiteralsFromSql(sql, dollarBodies) {
  let out = "";
  let i = 0;
  let line = 1;
  let lineCountedTo = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === "-" && next === "-") {
      while (i < n && sql[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          if (sql[i] === "\n") out += "\n";
          i += 1;
        }
      }
      out += " ";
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
          if (sql[i + 1] === "\n") out += "\n";
          i += 2;
        } else if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
        } else if (sql[i] === "'") {
          i += 1;
          break;
        } else {
          if (sql[i] === "\n") out += "\n";
          i += 1;
        }
      }
      out += "''";
      continue;
    }

    if (ch === "$") {
      const tagMatch = DOLLAR_TAG_RE.exec(sql.slice(i, i + 80));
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
          out += "\n".repeat(newlines) + " ";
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

function atomicBodyDepthChange(text, start, index, depth) {
  const word = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(text.slice(index, index + 64));
  const upper = word[0].toUpperCase();
  if (depth === 0) {
    if (
      upper === "BEGIN" &&
      /^BEGIN\s+ATOMIC\b/i.test(text.slice(index, index + 64)) &&
      ROUTINE_HEAD_RE.test(text.slice(start, index))
    )
      return { depth: 1, length: word[0].length };
    return { depth, length: word[0].length };
  }
  if (upper === "CASE") return { depth: depth + 1, length: word[0].length };
  if (upper === "END") return { depth: depth - 1, length: word[0].length };
  return { depth, length: word[0].length };
}

export function splitStatementsWithLines(text) {
  const statements = [];
  let start = 0;
  let line = 1;
  let stmtLine = 1;
  let atomicDepth = 0;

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
      const change = atomicBodyDepthChange(text, start, i, atomicDepth);
      atomicDepth = change.depth;
      i += change.length - 1;
    } else if (ch === ";" && atomicDepth === 0) {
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
    if (line === "") continue;
    if (!line.startsWith("--")) break;
    comments.push(line);
  }
  return comments;
}

export function hasIssueAndReason(body) {
  return (
    ISSUE_KEY_RE.test(body) && body.replace(ISSUE_KEY_RE, "").trim().length > 0
  );
}

export function hasIssueKey(body) {
  return ISSUE_KEY_RE.test(body);
}
