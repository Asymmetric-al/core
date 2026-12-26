import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  IDENTIFIER_SOURCE,
  QUALIFIED_NAME_SOURCE,
  extractBalancedParens,
  normalizeArgList,
  normalizeQualifiedName,
  splitTopLevelCommas,
} from "../lib/sql-signature.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const __dirname = import.meta.dirname;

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

const TENANT_GUARD_FUNCTION_NAME_SOURCE =
  '(?:"tenant_guard"|tenant_guard)\\s*\\.\\s*(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)';

const ROLE_NAME_SOURCE = IDENTIFIER_SOURCE;

const SAVEPOINT_OPERATION = new RegExp(
  `^(SAVEPOINT|RELEASE(?:\\s+SAVEPOINT)?|ROLLBACK(?:\\s+(?:WORK|TRANSACTION))?\\s+TO(?:\\s+SAVEPOINT)?)\\s+(${IDENTIFIER_SOURCE})$`,
  "i",
);

function isTenantGuardName(name) {
  return name.startsWith("tenant_guard.");
}

function stripNonCodeFromSql(
  sql,
  { stripLineComments = true, allowMultilineQuotes = true, maskLiteral } = {},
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
          if (sql[i] === "\n") {
            out += "\n";
          }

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
          if (sql[k] === "\n") {
            out += "\n";
          }
        }

        out += maskLiteral?.(sql.slice(i + 1, j - 1)) ?? "''";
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

          for (const char of body) {
            if (char === "\n") {
              out += "\n";
            }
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
          body.push("");
          i += 1;
          continue;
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
  const fnRe = new RegExp(`^(${QUALIFIED_NAME_SOURCE})\\s*(\\()?`, "i");

  for (const rawPart of splitTopLevelCommas(listText)) {
    const part = rawPart.trim();

    if (!part) {
      continue;
    }

    const match = fnRe.exec(part);

    if (!match) {
      continue;
    }

    const name = normalizeQualifiedName(match[1]);

    if (!isTenantGuardName(name)) {
      continue;
    }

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

const CREATE_TENANT_GUARD_FUNCTION_RE = new RegExp(
  `\\bCREATE\\s+(?:(OR\\s+REPLACE)\\s+)?FUNCTION\\s+(${TENANT_GUARD_FUNCTION_NAME_SOURCE})\\s*\\(`,
  "i",
);

const ALTER_TENANT_GUARD_FUNCTION_RE = new RegExp(
  `\\bALTER\\s+FUNCTION\\s+(${TENANT_GUARD_FUNCTION_NAME_SOURCE})\\s*(\\()?`,
  "i",
);

const ALTER_TENANT_GUARD_FUNCTION_GLOBAL_RE = new RegExp(
  ALTER_TENANT_GUARD_FUNCTION_RE.source,
  "gi",
);

const OWNER_TO_RE = new RegExp(`\\bOWNER\\s+TO\\s+(${ROLE_NAME_SOURCE})`, "i");

const FORWARD_DROP_FUNCTION_RE =
  /^DROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?([\s\S]*?)(?:\s+(?:CASCADE|RESTRICT))?$/i;

function signaturesNamed(ownerByFn, name) {
  return [...ownerByFn.keys()].filter(
    (key) => key === name || key.startsWith(`${name}(`),
  );
}

function applyForwardStatement(ownerByFn, trimmed, inTenantGuardRole) {
  const dropMatch = FORWARD_DROP_FUNCTION_RE.exec(trimmed);

  if (dropMatch) {
    for (const fn of extractTenantGuardFunctionsFromList(dropMatch[1])) {
      const dropped = fn.includes("(") ? [fn] : signaturesNamed(ownerByFn, fn);

      for (const key of dropped) {
        ownerByFn.delete(key);
      }
    }

    return;
  }

  const createMatch = CREATE_TENANT_GUARD_FUNCTION_RE.exec(trimmed);

  if (createMatch) {
    const isReplace = Boolean(createMatch[1]);
    const name = normalizeQualifiedName(createMatch[2]);
    const openParenIndex = createMatch.index + createMatch[0].length - 1;
    const parens = extractBalancedParens(trimmed, openParenIndex);

    if (parens && isTenantGuardName(name)) {
      const signature = `${name}(${normalizeArgList(parens.inner)})`;

      if (!isReplace || !ownerByFn.has(signature)) {
        ownerByFn.set(
          signature,
          inTenantGuardRole ? "tenant_guard" : "postgres",
        );
      }
    }
  }

  const alterOwnerMatch = ALTER_TENANT_GUARD_FUNCTION_RE.exec(trimmed);

  if (alterOwnerMatch) {
    const name = normalizeQualifiedName(alterOwnerMatch[1]);

    if (!isTenantGuardName(name)) {
      return;
    }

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

    const ownerMatch = OWNER_TO_RE.exec(trimmed.slice(restStart));

    if (ownerMatch) {
      const owner = normalizeQualifiedName(ownerMatch[1]);

      if (hasArgs) {
        ownerByFn.set(signature, owner);
      } else {
        const named = signaturesNamed(ownerByFn, name);

        for (const key of named) {
          ownerByFn.set(key, owner);
        }

        if (named.length === 0) {
          ownerByFn.set(name, owner);
        }
      }
    }
  }
}

function postgresOwnedSet(ownerByFn) {
  const postgresOwned = new Set();

  for (const [fn, owner] of ownerByFn.entries()) {
    if (owner === "postgres") {
      postgresOwned.add(fn);
    }
  }

  return postgresOwned;
}

function snapshotOwnership(ledger) {
  return {
    owners: new Map(ledger.owners),
    inTenantGuardRole: ledger.inTenantGuardRole,
    sessionGuardRole: ledger.sessionGuardRole,
  };
}

function restoreOwnership(ledger, state) {
  ledger.owners = new Map(state.owners);
  ledger.inTenantGuardRole = state.inTenantGuardRole;
  ledger.sessionGuardRole = state.sessionGuardRole;
}

export function collectTenantGuardOwnershipTimeline(
  migrationsDir = defaultMigrationsDir,
) {
  const files = readdirSync(migrationsDir)
    .filter((file) => FORWARD_MIGRATION_RE.test(file))
    .sort();

  const ledger = {
    owners: new Map(),
    inTenantGuardRole: false,
    sessionGuardRole: false,
  };

  const afterFile = new Map();

  for (const file of files) {
    const raw = readFileSync(path.join(migrationsDir, file), "utf-8");
    const stripped = stripNonCodeFromSql(raw, { stripLineComments: true });
    ledger.inTenantGuardRole = false;
    ledger.sessionGuardRole = false;

    let transactionStart = null;
    const savepoints = [];

    for (const { text } of splitStatementsWithLines(stripped, 1)) {
      const trimmed = text.trim();

      if (/^(?:BEGIN|START\s+TRANSACTION)\b/i.test(trimmed)) {
        transactionStart ??= snapshotOwnership(ledger);
        continue;
      }

      const savepoint = SAVEPOINT_OPERATION.exec(trimmed);

      if (savepoint) {
        const name = normalizeQualifiedName(savepoint[2]);

        if (/^SAVEPOINT$/i.test(savepoint[1])) {
          savepoints.push({ name, state: snapshotOwnership(ledger) });
        } else {
          const index = savepoints.findLastIndex(
            (entry) => entry.name === name,
          );

          if (index !== -1 && /^ROLLBACK/i.test(savepoint[1])) {
            restoreOwnership(ledger, savepoints[index].state);
            savepoints.length = index + 1;
          } else if (index !== -1) {
            savepoints.length = index;
          }
        }

        continue;
      }

      if (
        /^(?:COMMIT|END|ROLLBACK|ABORT)(?:\s+(?:WORK|TRANSACTION))?(?:\s+AND\s+(?:NO\s+)?CHAIN)?$/i.test(
          trimmed,
        )
      ) {
        if (transactionStart && /^(?:ROLLBACK|ABORT)/i.test(trimmed)) {
          restoreOwnership(ledger, transactionStart);
        }

        ledger.inTenantGuardRole = ledger.sessionGuardRole;
        transactionStart = /\bAND\s+CHAIN$/i.test(trimmed)
          ? snapshotOwnership(ledger)
          : null;
        savepoints.length = 0;
        continue;
      }

      const setRole = /^SET\s+(?:(LOCAL|SESSION)\s+)?ROLE\s+(.+)$/i.exec(
        trimmed,
      );

      if (setRole || /^RESET\s+ROLE$/i.test(trimmed)) {
        ledger.inTenantGuardRole =
          !!setRole && normalizeQualifiedName(setRole[2]) === "tenant_guard";

        if (setRole?.[1]?.toUpperCase() !== "LOCAL") {
          ledger.sessionGuardRole = ledger.inTenantGuardRole;
        }

        continue;
      }

      applyForwardStatement(ledger.owners, trimmed, ledger.inTenantGuardRole);
    }

    afterFile.set(file, postgresOwnedSet(ledger.owners));
  }

  return { afterFile, final: postgresOwnedSet(ledger.owners) };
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
          if (postgresOwnedFunctions.has(fn)) {
            continue;
          }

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
          if (postgresOwnedFunctions.has(fn)) {
            continue;
          }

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
          if (postgresOwnedFunctions.has(fn)) {
            continue;
          }

          violations.push({
            file,
            line: stmt.line,
            kind: "GRANT ON FUNCTION",
            fn,
            detail: `Unbracketed GRANT ON FUNCTION ${fn} outside SET LOCAL ROLE tenant_guard ... RESET ROLE`,
          });
        }
      }

      for (const match of trimmed.matchAll(
        ALTER_TENANT_GUARD_FUNCTION_GLOBAL_RE,
      )) {
        const name = normalizeQualifiedName(match[1]);

        if (!isTenantGuardName(name)) {
          continue;
        }

        let fn = name;

        if (match[2] === "(") {
          const openParenIndex = (match.index ?? 0) + match[0].length - 1;
          const parens = extractBalancedParens(trimmed, openParenIndex);

          if (parens) {
            fn = `${name}(${normalizeArgList(parens.inner)})`;
          }
        }

        if (postgresOwnedFunctions.has(fn)) {
          continue;
        }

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

const PATCHED_FUNCTION_BLOCK_RE = /\bDO\s+(\$\w*\$)([\s\S]*?)\1/gi;

const MIXED_GUARD_SWITCH_RE =
  /\bIF\s+starts_with\s*\(\s*change\.target\s*,\s*'tenant_guard\.'\s*\)\s+THEN\s+SET\s+LOCAL\s+ROLE\s+tenant_guard\s*;\s*END\s+IF\s*;/gi;

function guardRoleAfter(text, active) {
  const command = text.trim();

  if (/^SET\s+LOCAL\s+ROLE\s+(?:tenant_guard|"tenant_guard")$/i.test(command)) {
    return true;
  }

  if (
    /\b(?:SET\s+(?:(?:LOCAL|SESSION)\s+)?ROLE|RESET\s+(?:ROLE|ALL))\b/i.test(
      command,
    ) ||
    /^(?:COMMIT|ROLLBACK|ABORT|END(?!\s+(?:IF|LOOP|CASE)\b))\b/i.test(command)
  ) {
    return false;
  }

  return active;
}

function unguardedPatchTargets(body, outerSql) {
  const targets = new Set();

  const commands = stripNonCodeFromSql(body, {
    maskLiteral(value) {
      if (value === "tenant_guard.") {
        return "'tenant_guard.'";
      }

      if (/^"?tenant_guard"?\s*\./i.test(value)) {
        for (const fn of extractTenantGuardFunctionsFromList(value)) {
          targets.add(fn);
        }

        return "'guard-target'";
      }

      return "''";
    },
  });

  if (targets.size === 0 || !/\bpg_get_functiondef\s*\(/i.test(commands)) {
    return [];
  }

  let active = false;

  for (const { text } of splitStatementsWithLines(
    stripNonCodeFromSql(outerSql),
  )) {
    active = guardRoleAfter(text, active);
  }

  const guardPath = commands.replaceAll(
    MIXED_GUARD_SWITCH_RE,
    "SET LOCAL ROLE tenant_guard;",
  );

  let guardTargetSeen = false;

  for (const { text } of splitStatementsWithLines(guardPath)) {
    guardTargetSeen ||= text.includes("'guard-target'");

    if (guardTargetSeen && /\bEXECUTE\b/i.test(text) && !active) {
      return targets;
    }

    active = guardRoleAfter(text, active);
  }

  return [];
}

export function findPatchedOwnershipViolations(
  sql,
  { file = "<inline>", postgresOwnedFunctions = new Set() } = {},
) {
  const code = String(sql).replaceAll(/^[ \t]*--.*$/gm, (line) =>
    " ".repeat(line.length),
  );

  const violations = [];

  for (const block of code.matchAll(PATCHED_FUNCTION_BLOCK_RE)) {
    const body = block[2];

    if (!/pg_get_functiondef/i.test(body) || !/\bEXECUTE\b/i.test(body)) {
      continue;
    }

    const outerSql = code.slice(0, block.index);

    for (const fn of unguardedPatchTargets(body, outerSql)) {
      if (!postgresOwnedFunctions.has(fn)) {
        violations.push({
          file,
          line: outerSql.split("\n").length,
          kind: "REPLACE FUNCTION",
          fn,
          detail: `${fn} is replaced from its own text outside SET LOCAL ROLE tenant_guard ... RESET ROLE`,
        });
      }
    }
  }

  return violations;
}

export function verifyDownSqlOwnership({
  migrationsDir = defaultMigrationsDir,
  log = console.log,
  error = console.error,
} = {}) {
  const { afterFile, final: postgresOwnedFunctions } =
    collectTenantGuardOwnershipTimeline(migrationsDir);

  const files = readdirSync(migrationsDir)
    .filter(
      (file) => FORWARD_MIGRATION_RE.test(file) || ROLLBACK_FILE_RE.test(file),
    )
    .sort();

  const violations = [];

  for (const file of files) {
    const sql = readFileSync(path.join(migrationsDir, file), "utf-8");
    const isRollbackFile = ROLLBACK_FILE_RE.test(file);

    const ownedByPostgres = isRollbackFile
      ? postgresOwnedFunctions
      : (afterFile.get(file) ?? postgresOwnedFunctions);

    violations.push(
      ...findDownOwnershipViolations(sql, {
        file,
        isRollbackFile,
        postgresOwnedFunctions: ownedByPostgres,
      }),
      ...findPatchedOwnershipViolations(sql, {
        file,
        postgresOwnedFunctions: ownedByPostgres,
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

if (invokedDirectly(import.meta.url)) {
  const result = verifyDownSqlOwnership();

  if (!result.ok) {
    process.exitCode = 1;
  }
}
