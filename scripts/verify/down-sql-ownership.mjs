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

const MULTI_WORD_SQL_TYPES = new Set([
  "double precision",
  "character varying",
  "bit varying",
  "timestamp with time zone",
  "timestamp without time zone",
  "time with time zone",
  "time without time zone",
]);

const SQL_TYPE_ALIASES = new Map([
  ["int", "integer"],
  ["int4", "integer"],
  ["int2", "smallint"],
  ["int8", "bigint"],
  ["bool", "boolean"],
  ["float4", "real"],
  ["float8", "double precision"],
  ["decimal", "numeric"],
  ["varchar", "character varying"],
  ["char", "character"],
  ["varbit", "bit varying"],
  ["timestamptz", "timestamp with time zone"],
  ["timestamp", "timestamp without time zone"],
  ["timetz", "time with time zone"],
  ["time", "time without time zone"],
  ["serial", "integer"],
  ["serial4", "integer"],
  ["bigserial", "bigint"],
  ["serial8", "bigint"],
  ["smallserial", "smallint"],
  ["serial2", "smallint"],
]);

function normalizeIdent(raw) {
  return raw.replace(/"/g, "").replace(/\s+/g, "").toLowerCase();
}

function extractBalancedParens(text, openIndex) {
  if (text[openIndex] !== "(") return null;
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return { inner: text.slice(openIndex + 1, i), endIndex: i + 1 };
      }
    }
  }
  return null;
}

function splitTopLevelCommas(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function stripTopLevelDefault(rawParam) {
  let depth = 0;
  for (let i = 0; i < rawParam.length; i += 1) {
    const ch = rawParam[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      if (ch === "=") {
        return rawParam.slice(0, i);
      }
      if (
        (ch === "d" || ch === "D") &&
        !/[A-Za-z0-9_$]/.test(rawParam[i - 1] ?? "") &&
        /^DEFAULT\b/i.test(rawParam.slice(i))
      ) {
        return rawParam.slice(0, i);
      }
    }
  }
  return rawParam;
}

function normalizeSqlType(rawType) {
  let cleaned = rawType
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+ARRAY(?:\s*\[\s*\d*\s*\])?/gi, "[]")
    .replace(/\s*\[\s*\d*\s*\]/g, "[]")
    .replace(/"/g, "")
    .replace(/\s*\.\s*/g, ".")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

  let arraySuffix = "";
  while (cleaned.endsWith("[]")) {
    arraySuffix += "[]";
    cleaned = cleaned.slice(0, -2).trim();
  }

  cleaned = cleaned.replace(/^pg_catalog\./, "");
  const canonical = SQL_TYPE_ALIASES.get(cleaned) ?? cleaned;
  return `${canonical}${arraySuffix}`;
}

function normalizeParameterType(rawParam) {
  let text = stripTopLevelDefault(rawParam).trim();
  if (!text) return null;

  const modeMatch = /^(INOUT|IN|OUT|VARIADIC)\b\s*/i.exec(text);
  if (modeMatch) {
    if (modeMatch[1].toUpperCase() === "OUT") {
      return null;
    }
    text = text.slice(modeMatch[0].length).trim();
  }

  let cleaned = text
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+ARRAY(?:\s*\[\s*\d*\s*\])?/gi, "[]")
    .replace(/\s*\[\s*\d*\s*\]/g, "[]")
    .replace(/"/g, "")
    .replace(/\s*\.\s*/g, ".")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

  if (!cleaned) return null;

  let arraySuffix = "";
  while (cleaned.endsWith("[]")) {
    arraySuffix += "[]";
    cleaned = cleaned.slice(0, -2).trim();
  }

  const tokens = cleaned.split(" ");
  let typeText;
  if (
    tokens.length === 1 ||
    MULTI_WORD_SQL_TYPES.has(cleaned) ||
    cleaned.startsWith("interval ")
  ) {
    typeText = cleaned;
  } else if (
    tokens.length >= 3 &&
    (tokens[1] === "in" ||
      tokens[1] === "out" ||
      tokens[1] === "inout" ||
      tokens[1] === "variadic")
  ) {
    if (tokens[1] === "out") {
      return null;
    }
    typeText = tokens.slice(2).join(" ");
  } else {
    typeText = tokens.slice(1).join(" ");
  }

  return normalizeSqlType(`${typeText}${arraySuffix}`);
}

function normalizeArgList(argsText) {
  if (!argsText.trim()) return "";
  const types = [];
  for (const part of splitTopLevelCommas(argsText)) {
    const normalized = normalizeParameterType(part);
    if (normalized) {
      types.push(normalized);
    }
  }
  return types.join(",");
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
      const escapes =
        /[eE]/.test(prev) && !/[A-Za-z0-9_$]/.test(sql[i - 2] ?? "");
      if (
        !allowMultilineQuotes &&
        !escapes &&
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
        if (escapes && sql[j] === "\\") {
          j += 2;
        } else if (sql[j] === "'" && sql[j + 1] === "'") {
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
  const fnRe =
    /^((?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_]*"?)\s*(\()?/i;
  for (const rawPart of splitTopLevelCommas(listText)) {
    const part = rawPart.trim();
    if (!part) continue;
    const match = fnRe.exec(part);
    if (!match) continue;
    const name = normalizeIdent(match[1]);
    if (!name.startsWith("tenant_guard.")) continue;
    if (match[2] === "(") {
      const openParenIndex = match.index + match[0].length - 1;
      const parens = extractBalancedParens(part, openParenIndex);
      if (parens) {
        results.push(`${name}(${normalizeArgList(parens.inner)})`);
        continue;
      }
    }
    results.push(name);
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
        /\bCREATE\s+(?:(OR\s+REPLACE)\s+)?FUNCTION\s+("?tenant_guard"?\s*\.\s*"?[A-Za-z_][A-Za-z0-9_]*"?)\s*\(/i.exec(
          trimmed,
        );
      if (createMatch) {
        const isReplace = Boolean(createMatch[1]);
        const name = normalizeIdent(createMatch[2]);
        const openParenIndex = createMatch.index + createMatch[0].length - 1;
        const parens = extractBalancedParens(trimmed, openParenIndex);
        if (parens) {
          const signature = `${name}(${normalizeArgList(parens.inner)})`;
          if (!isReplace || !ownerByFn.has(signature)) {
            ownerByFn.set(
              signature,
              inTenantGuardRole ? "tenant_guard" : "postgres",
            );
          }
        }
      }

      const alterOwnerMatch =
        /\bALTER\s+FUNCTION\s+("?tenant_guard"?\s*\.\s*"?[A-Za-z_][A-Za-z0-9_]*"?)\s*(\()?/i.exec(
          trimmed,
        );
      if (alterOwnerMatch) {
        const name = normalizeIdent(alterOwnerMatch[1]);
        let restStart = alterOwnerMatch.index + alterOwnerMatch[0].length;
        let signature = name;
        let hasArgs = false;
        if (alterOwnerMatch[2] === "(") {
          const parens = extractBalancedParens(trimmed, restStart - 1);
          if (parens) {
            signature = `${name}(${normalizeArgList(parens.inner)})`;
            restStart = parens.endIndex;
            hasArgs = true;
          }
        }
        const ownerMatch = /\bOWNER\s+TO\s+("?[A-Za-z_][A-Za-z0-9_]*"?)/i.exec(
          trimmed.slice(restStart),
        );
        if (ownerMatch) {
          const owner = normalizeIdent(ownerMatch[1]);
          if (hasArgs) {
            ownerByFn.set(signature, owner);
          } else {
            let matchedAny = false;
            for (const key of ownerByFn.keys()) {
              if (key === name || key.startsWith(`${name}(`)) {
                ownerByFn.set(key, owner);
                matchedAny = true;
              }
            }
            if (!matchedAny) {
              ownerByFn.set(name, owner);
            }
          }
        }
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
        /\bALTER\s+FUNCTION\s+("?tenant_guard"?\s*\.\s*"?[A-Za-z_][A-Za-z0-9_]*"?)\s*(\()?/gi;
      for (const match of trimmed.matchAll(alterRe)) {
        const name = normalizeIdent(match[1]);
        let fn = name;
        if (match[2] === "(") {
          const openParenIndex = (match.index ?? 0) + match[0].length - 1;
          const parens = extractBalancedParens(trimmed, openParenIndex);
          if (parens) {
            fn = `${name}(${normalizeArgList(parens.inner)})`;
          }
        }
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
