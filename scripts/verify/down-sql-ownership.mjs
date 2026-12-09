import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultMigrationsDir = path.resolve(
  __dirname,
  "..",
  "..",
  "supabase",
  "migrations",
);

const FORWARD_MIGRATION_RE = /^\d{14}_.+\.sql$/;
const ROLLBACK_FILE_RE = /^rollback_.+\.sql$/;
const DOWN_BEGIN_RE = /^--\s*(?:--\s*)?Down\s+begins\b/i;
const DOWN_END_RE = /^--\s*(?:--\s*)?Down\s+ends\b/i;
const DOWN_HEADER_RE = /^--\s*(?:--\s*)?(?:Down|Rollback)\b/i;
const SECTION_BREAK_RE =
  /^--\s*(?:Read-only\s+check|Recovery\b|Post-release\b|Verify\b|Verification\b)/i;

function normalizeIdent(raw) {
  return raw.replace(/"/g, "").replace(/\s+/g, "").toLowerCase();
}

function stripNonCodeFromSql(
  sql,
  { stripLineComments = true, allowMultilineQuotes = true } = {},
) {
  let out = "";
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (stripLineComments && ch === "-" && next === "-") {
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

    if (ch === "'") {
      const prev = i > 0 ? sql[i - 1] : "";
      if (
        !allowMultilineQuotes &&
        /[A-Za-z0-9]/.test(prev) &&
        /[A-Za-z]/.test(next ?? "")
      ) {
        out += ch;
        i += 1;
        continue;
      }
      let j = i + 1;
      let closed = false;
      while (j < n) {
        if (sql[j] === "'" && sql[j + 1] === "'") {
          j += 2;
        } else if (sql[j] === "'") {
          j += 1;
          closed = true;
          break;
        } else if (!allowMultilineQuotes && sql[j] === "\n") {
          break;
        } else {
          j += 1;
        }
      }
      if (closed) {
        for (let k = i; k < j; k += 1) {
          if (sql[k] === "\n") out += "\n";
        }
        out += "''";
        i = j;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "$") {
      const rest = sql.slice(i);
      const tagMatch = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(rest);
      if (tagMatch) {
        const tag = tagMatch[0];
        const end = sql.indexOf(tag, i + tag.length);
        if (end !== -1) {
          const body = sql.slice(i, end + tag.length);
          for (let k = 0; k < body.length; k += 1) {
            if (body[k] === "\n") out += "\n";
          }
          out += " ";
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

function splitStatementsWithLines(text, baseLine = 1) {
  const statements = [];
  let start = 0;
  let line = baseLine;
  let stmtLine = baseLine;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === ";") {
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

function unwrapCommentLine(line) {
  let text = line.replace(/^\s*--\s?/, "");
  if (/^\s*--\s*(?:Note\b|Restore\b)/i.test(text)) {
    return "";
  }
  if (/^\s*--\s+/.test(text)) {
    text = text.replace(/^\s*--\s?/, "");
  }
  if (/^\s*\\lines\b/.test(text)) {
    return ";";
  }
  return text;
}

function extractInlineDownSegments(sql) {
  const lines = sql.split(/\r?\n/);
  const segments = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trimStart();

    if (DOWN_BEGIN_RE.test(trimmed)) {
      const startLine = i + 2;
      const body = [];
      i += 1;
      while (i < lines.length && !DOWN_END_RE.test(lines[i].trimStart())) {
        body.push(unwrapCommentLine(lines[i]));
        i += 1;
      }
      segments.push({ text: body.join("\n"), startLine });
      i += 1;
      continue;
    }

    if (DOWN_HEADER_RE.test(trimmed)) {
      const startLine = i + 1;
      const body = [];
      let sawBlankAfterCommit = false;
      while (i < lines.length) {
        const line = lines[i];
        const t = line.trimStart();
        if (t === "") {
          break;
        }
        if (!t.startsWith("--")) {
          break;
        }
        if (i > startLine - 1 && SECTION_BREAK_RE.test(t)) {
          break;
        }
        if (
          sawBlankAfterCommit &&
          !/^--\s*$/.test(t) &&
          !/^--\s*(?:SELECT\s+(?:pg_catalog\.)?pg_notify|NOTIFY\s+pgrst)/i.test(
            t,
          )
        ) {
          break;
        }
        const unwrapped = unwrapCommentLine(line);
        body.push(unwrapped);
        if (/^\s*COMMIT\s*;\s*$/i.test(unwrapped)) {
          sawBlankAfterCommit = true;
        }
        i += 1;
      }
      segments.push({ text: body.join("\n"), startLine });
      continue;
    }

    i += 1;
  }

  return segments;
}

function extractTenantGuardFunctionsFromList(listText) {
  const results = [];
  const fnRe = /("?tenant_guard"?\s*\.\s*"?[A-Za-z_][A-Za-z0-9_]*"?)/gi;
  for (const match of listText.matchAll(fnRe)) {
    results.push(normalizeIdent(match[1]));
  }
  return results;
}

export function collectPostgresOwnedTenantGuardFunctions(
  migrationsDir = defaultMigrationsDir,
) {
  const files = readdirSync(migrationsDir)
    .filter((file) => FORWARD_MIGRATION_RE.test(file))
    .sort();

  const ownerByFn = new Map();

  for (const file of files) {
    const raw = readFileSync(path.join(migrationsDir, file), "utf8");
    const stripped = stripNonCodeFromSql(raw, { stripLineComments: true });
    let inTenantGuardRole = false;

    for (const { text } of splitStatementsWithLines(stripped, 1)) {
      const trimmed = text.trim();
      if (/^SET\s+(?:LOCAL\s+)?ROLE\s+"?tenant_guard"?$/i.test(trimmed)) {
        inTenantGuardRole = true;
        continue;
      }
      if (
        /^RESET\s+ROLE$/i.test(trimmed) ||
        /^SET\s+(?:LOCAL\s+)?ROLE\s+/i.test(trimmed) ||
        /^COMMIT$/i.test(trimmed)
      ) {
        inTenantGuardRole = false;
        continue;
      }

      const createMatch =
        /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+("?tenant_guard"?\s*\.\s*"?[A-Za-z_][A-Za-z0-9_]*"?)/i.exec(
          trimmed,
        );
      if (createMatch) {
        const fn = normalizeIdent(createMatch[1]);
        ownerByFn.set(fn, inTenantGuardRole ? "tenant_guard" : "postgres");
      }

      const alterOwnerMatch =
        /\bALTER\s+FUNCTION\s+("?tenant_guard"?\s*\.\s*"?[A-Za-z_][A-Za-z0-9_]*"?)[\s\S]*?\bOWNER\s+TO\s+("?[A-Za-z_][A-Za-z0-9_]*"?)/i.exec(
          trimmed,
        );
      if (alterOwnerMatch) {
        const fn = normalizeIdent(alterOwnerMatch[1]);
        const owner = normalizeIdent(alterOwnerMatch[2]);
        ownerByFn.set(fn, owner);
      }
    }
  }

  const postgresOwned = new Set();
  for (const [fn, owner] of ownerByFn.entries()) {
    if (owner === "postgres") {
      postgresOwned.add(fn);
    }
  }
  return postgresOwned;
}

export function findDownOwnershipViolations(
  sql,
  {
    file = "<inline>",
    isRollbackFile = false,
    postgresOwnedFunctions = new Set(),
  } = {},
) {
  const segments = isRollbackFile
    ? [{ text: sql, startLine: 1 }]
    : extractInlineDownSegments(sql);

  const violations = [];

  for (const segment of segments) {
    const cleaned = stripNonCodeFromSql(segment.text, {
      stripLineComments: isRollbackFile,
      allowMultilineQuotes: isRollbackFile,
    });
    const statements = splitStatementsWithLines(cleaned, segment.startLine);

    let inTenantGuardRole = false;
    let roleStartLine = segment.startLine;

    for (const stmt of statements) {
      const trimmed = stmt.text.trim();
      const withoutProsePrefix = trimmed
        .replace(/^(?:Down|Rollback)\b[^:]*:\s*/i, "")
        .replace(/^(?:then|and)\s+/i, "")
        .trim();

      if (
        /^SET\s+(?:LOCAL\s+)?ROLE\s+"?tenant_guard"?$/i.test(withoutProsePrefix)
      ) {
        inTenantGuardRole = true;
        roleStartLine = stmt.line;
        continue;
      }

      if (
        /^RESET\s+ROLE$/i.test(withoutProsePrefix) ||
        /^SET\s+(?:LOCAL\s+)?ROLE\s+(?!"?tenant_guard"?\b)\S+$/i.test(
          withoutProsePrefix,
        )
      ) {
        inTenantGuardRole = false;
        continue;
      }

      if (/^COMMIT$/i.test(withoutProsePrefix)) {
        if (inTenantGuardRole) {
          violations.push({
            file,
            line: roleStartLine,
            kind: "UNBALANCED_ROLE",
            fn: "tenant_guard",
            detail:
              "SET LOCAL ROLE tenant_guard was not closed with RESET ROLE before COMMIT",
          });
          inTenantGuardRole = false;
        }
        continue;
      }

      if (inTenantGuardRole) {
        continue;
      }

      const dropRe =
        /\bDROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?([\s\S]*?)(?=\b(?:CASCADE|RESTRICT)\b|$)/gi;
      for (const match of trimmed.matchAll(dropRe)) {
        const listPart = match[1];
        for (const fn of extractTenantGuardFunctionsFromList(listPart)) {
          if (postgresOwnedFunctions.has(fn)) continue;
          violations.push({
            file,
            line: stmt.line,
            kind: "DROP FUNCTION",
            fn,
            detail: `Unbracketed DROP FUNCTION ${fn} outside SET LOCAL ROLE tenant_guard ... RESET ROLE`,
          });
        }
      }

      const revokeRe =
        /\bREVOKE\b[\s\S]*?\bON\s+FUNCTION\s+([\s\S]*?)\bFROM\b/gi;
      for (const match of trimmed.matchAll(revokeRe)) {
        for (const fn of extractTenantGuardFunctionsFromList(match[1])) {
          if (postgresOwnedFunctions.has(fn)) continue;
          violations.push({
            file,
            line: stmt.line,
            kind: "REVOKE ON FUNCTION",
            fn,
            detail: `Unbracketed REVOKE ON FUNCTION ${fn} outside SET LOCAL ROLE tenant_guard ... RESET ROLE`,
          });
        }
      }

      const grantRe = /\bGRANT\b[\s\S]*?\bON\s+FUNCTION\s+([\s\S]*?)\bTO\b/gi;
      for (const match of trimmed.matchAll(grantRe)) {
        for (const fn of extractTenantGuardFunctionsFromList(match[1])) {
          if (postgresOwnedFunctions.has(fn)) continue;
          violations.push({
            file,
            line: stmt.line,
            kind: "GRANT ON FUNCTION",
            fn,
            detail: `Unbracketed GRANT ON FUNCTION ${fn} outside SET LOCAL ROLE tenant_guard ... RESET ROLE`,
          });
        }
      }

      const alterRe =
        /\bALTER\s+FUNCTION\s+("?tenant_guard"?\s*\.\s*"?[A-Za-z_][A-Za-z0-9_]*"?)/gi;
      for (const match of trimmed.matchAll(alterRe)) {
        const fn = normalizeIdent(match[1]);
        if (postgresOwnedFunctions.has(fn)) continue;
        violations.push({
          file,
          line: stmt.line,
          kind: "ALTER FUNCTION",
          fn,
          detail: `Unbracketed ALTER FUNCTION ${fn} outside SET LOCAL ROLE tenant_guard ... RESET ROLE`,
        });
      }
    }

    if (inTenantGuardRole) {
      violations.push({
        file,
        line: roleStartLine,
        kind: "UNBALANCED_ROLE",
        fn: "tenant_guard",
        detail:
          "SET LOCAL ROLE tenant_guard was not closed with RESET ROLE before end of Down block",
      });
    }
  }

  return violations;
}

export function verifyDownSqlOwnership({
  migrationsDir = defaultMigrationsDir,
  log = console.log,
  error = console.error,
} = {}) {
  const postgresOwnedFunctions =
    collectPostgresOwnedTenantGuardFunctions(migrationsDir);
  const files = readdirSync(migrationsDir)
    .filter(
      (file) => FORWARD_MIGRATION_RE.test(file) || ROLLBACK_FILE_RE.test(file),
    )
    .sort();

  const violations = [];
  for (const file of files) {
    const sql = readFileSync(path.join(migrationsDir, file), "utf8");
    const isRollbackFile = ROLLBACK_FILE_RE.test(file);
    violations.push(
      ...findDownOwnershipViolations(sql, {
        file,
        isRollbackFile,
        postgresOwnedFunctions,
      }),
    );
  }

  if (violations.length > 0) {
    error(
      `down-sql-ownership: found ${violations.length} unbracketed tenant_guard ownership violation(s):`,
    );
    for (const v of violations) {
      error(`  ${v.file}:${v.line} [${v.kind}] ${v.fn}: ${v.detail}`);
    }
    return { ok: false, checkedFiles: files.length, violations };
  }

  log(
    `down-sql-ownership: verified ${files.length} migration/rollback files (${postgresOwnedFunctions.size} postgres-owned tenant_guard helper(s) excluded); 0 violations.`,
  );
  return { ok: true, checkedFiles: files.length, violations: [] };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = verifyDownSqlOwnership();
  if (!result.ok) {
    process.exitCode = 1;
  }
}
