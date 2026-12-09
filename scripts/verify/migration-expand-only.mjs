import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = path.resolve(__dirname, "..", "..");

const FORWARD_MIGRATION_PATH_RE = /^supabase\/migrations\/\d{14}_.+\.sql$/;
const CONTRACT_ANNOTATION_RE = /^--\s*CONTRACT-MIGRATION:\s*(.+)$/;
const EXPAND_EXCEPTION_RE = /^--\s*EXPAND-EXCEPTION:\s*(.+)$/;
const PROTECTED_ROLES = new Set(["authenticated", "service_role"]);

function stripCommentsAndLiteralsFromSql(sql) {
  let out = "";
  let i = 0;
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

function splitStatementsWithLines(text) {
  const statements = [];
  let start = 0;
  let line = 1;
  let stmtLine = 1;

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

function normalizeFnName(raw) {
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

function extractCreateFunctionSignature(trimmed, pattern) {
  const match = pattern.exec(trimmed);
  if (!match) return null;
  const name = normalizeFnName(match[1]);
  const openParenIndex = match.index + match[0].length - 1;
  const parens = extractBalancedParens(trimmed, openParenIndex);
  if (!parens) return null;
  return `${name}(${normalizeArgList(parens.inner)})`;
}

function extractFunctionTargets(listText) {
  const targets = [];
  const fnRe =
    /^((?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_]*"?)\s*(\()?/i;

  for (const part of splitTopLevelCommas(listText)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const match = fnRe.exec(trimmed);
    if (!match) continue;
    const name = normalizeFnName(match[1]);
    if (match[2] === "(") {
      const openParenIndex = match.index + match[0].length - 1;
      const parens = extractBalancedParens(trimmed, openParenIndex);
      if (parens) {
        targets.push({
          name,
          signature: `${name}(${normalizeArgList(parens.inner)})`,
          hasArgs: true,
        });
        continue;
      }
    }
    targets.push({
      name,
      signature: name,
      hasArgs: false,
    });
  }
  return targets;
}

function extractProtectedRoles(roleListText) {
  const roles = [];
  for (const rawRole of roleListText.split(",")) {
    const role = rawRole
      .replace(/\b(?:CASCADE|RESTRICT|WITH\s+GRANT\s+OPTION)\b/gi, "")
      .replace(/"/g, "")
      .trim()
      .toLowerCase();
    if (PROTECTED_ROLES.has(role)) {
      roles.push(role);
    }
  }
  return roles;
}

export function hasExpandOnlyAnnotation(sql) {
  const lines = sql.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === "") continue;
    if (!line.startsWith("--")) {
      return false;
    }

    const contractMatch = CONTRACT_ANNOTATION_RE.exec(line);
    if (contractMatch) {
      const body = contractMatch[1];
      if (
        /\bafter-release=[A-Za-z0-9._-]+\b/.test(body) &&
        /\bissue=AL-\d+\b/.test(body)
      ) {
        return true;
      }
    }

    const exceptionMatch = EXPAND_EXCEPTION_RE.exec(line);
    if (exceptionMatch) {
      const body = exceptionMatch[1];
      const reasonBeforeIssue = body.replace(/\bissue=AL-\d+\b/, "").trim();
      if (reasonBeforeIssue.length > 0 && /\bissue=AL-\d+\b/.test(body)) {
        return true;
      }
    }
  }
  return false;
}

export function extractDefinedFunctionNames(sql) {
  const cleaned = stripCommentsAndLiteralsFromSql(sql);
  const statements = splitStatementsWithLines(cleaned);
  const defined = new Set();
  const createRe =
    /^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+((?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_]*"?)\s*\(/i;
  for (const { text } of statements) {
    const signature = extractCreateFunctionSignature(text.trim(), createRe);
    if (signature) {
      defined.add(signature);
    }
  }
  return defined;
}

function analyzeAlterTableActions(trimmed) {
  const headerMatch =
    /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)(?:\s*\.\s*(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*))?(?:\s*\*)?\s+([\s\S]+)$/i.exec(
      trimmed,
    );
  const actionsText = headerMatch ? headerMatch[1] : trimmed;
  let hasDropColumn = false;
  let hasRename = false;
  let hasAlterColumnType = false;

  for (const rawAction of splitTopLevelCommas(actionsText)) {
    const action = rawAction.trim();
    if (!action) continue;

    if (
      /^DROP\s+COLUMN\b/i.test(action) ||
      (/^DROP\s+(?:IF\s+EXISTS\s+)?(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)/i.test(
        action,
      ) &&
        !/^DROP\s+(?:CONSTRAINT|INDEX|TRIGGER|RULE|POLICY|DEFAULT|NOT\s+NULL|EXPRESSION|IDENTITY)\b/i.test(
          action,
        ))
    ) {
      hasDropColumn = true;
    }

    if (
      /^RENAME\s+(?:COLUMN\b|TO\b|CONSTRAINT\b|(?:(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)\s+TO\b))/i.test(
        action,
      )
    ) {
      hasRename = true;
    }

    if (
      /^ALTER\s+(?:COLUMN\s+)?(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)\s+(?:SET\s+DATA\s+)?TYPE\b/i.test(
        action,
      )
    ) {
      hasAlterColumnType = true;
    }
  }

  return { hasDropColumn, hasRename, hasAlterColumnType };
}

export function findDestructiveStatements(sql, { existingFunctions } = {}) {
  const cleaned = stripCommentsAndLiteralsFromSql(sql);
  const statements = splitStatementsWithLines(cleaned);
  const findings = [];
  const freshlyCreatedFunctions = new Set();
  const pendingRevokes = new Map();

  const flushPendingRevokes = () => {
    for (const revoke of pendingRevokes.values()) {
      findings.push({
        kind: "REVOKE_FUNCTION_EXECUTE",
        line: revoke.line,
        detail: `REVOKE ON FUNCTION ${revoke.signature} FROM ${revoke.role} without matching GRANT EXECUTE`,
      });
    }
    pendingRevokes.clear();
  };

  const createFreshRe =
    /^CREATE\s+FUNCTION\s+((?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_]*"?)\s*\(/i;
  const createOrReplaceRe =
    /^CREATE\s+OR\s+REPLACE\s+FUNCTION\s+((?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_]*"?)\s*\(/i;

  for (const { text, line } of statements) {
    const trimmed = text.trim();

    if (
      /^(?:COMMIT|END)(?:\s+(?:WORK|TRANSACTION))?(?:\s+AND\s+(?:NO\s+)?CHAIN)?$/i.test(
        trimmed,
      )
    ) {
      flushPendingRevokes();
      continue;
    }

    const createFreshSignature = extractCreateFunctionSignature(
      trimmed,
      createFreshRe,
    );
    if (createFreshSignature) {
      freshlyCreatedFunctions.add(createFreshSignature);
      continue;
    }

    const createOrReplaceSignature = extractCreateFunctionSignature(
      trimmed,
      createOrReplaceRe,
    );
    if (createOrReplaceSignature) {
      if (
        existingFunctions &&
        !existingFunctions.has(createOrReplaceSignature)
      ) {
        freshlyCreatedFunctions.add(createOrReplaceSignature);
      }
      continue;
    }

    if (/\bDROP\s+FUNCTION\b/i.test(trimmed)) {
      findings.push({
        kind: "DROP_FUNCTION",
        line,
        detail: trimmed.replace(/\s+/g, " ").slice(0, 140),
      });
      continue;
    }

    if (/\bDROP\s+TABLE\b/i.test(trimmed)) {
      findings.push({
        kind: "DROP_TABLE",
        line,
        detail: trimmed.replace(/\s+/g, " ").slice(0, 140),
      });
      continue;
    }

    if (/^ALTER\s+TABLE\b/i.test(trimmed)) {
      const { hasDropColumn, hasRename, hasAlterColumnType } =
        analyzeAlterTableActions(trimmed);
      if (hasDropColumn) {
        findings.push({
          kind: "DROP_COLUMN",
          line,
          detail: trimmed.replace(/\s+/g, " ").slice(0, 140),
        });
      }
      if (hasRename) {
        findings.push({
          kind: "ALTER_TABLE_RENAME",
          line,
          detail: trimmed.replace(/\s+/g, " ").slice(0, 140),
        });
      }
      if (hasAlterColumnType) {
        findings.push({
          kind: "ALTER_COLUMN_TYPE",
          line,
          detail: trimmed.replace(/\s+/g, " ").slice(0, 140),
        });
      }
      continue;
    }

    const revokeMatch =
      /^REVOKE\s+(?:GRANT\s+OPTION\s+FOR\s+)?([\s\S]*?)\s+ON\s+FUNCTION\s+([\s\S]*?)\s+FROM\s+([\s\S]+)$/i.exec(
        trimmed,
      );
    if (revokeMatch) {
      const privileges = revokeMatch[1];
      if (/\b(?:ALL|EXECUTE)\b/i.test(privileges)) {
        const targets = extractFunctionTargets(revokeMatch[2]);
        const roles = extractProtectedRoles(revokeMatch[3]);
        for (const target of targets) {
          if (target.hasArgs && freshlyCreatedFunctions.has(target.signature)) {
            continue;
          }
          for (const role of roles) {
            const key = `${target.signature}|${role}`;
            if (!pendingRevokes.has(key)) {
              pendingRevokes.set(key, {
                line,
                signature: target.signature,
                role,
              });
            }
          }
        }
      }
      continue;
    }

    const grantMatch =
      /^GRANT\s+([\s\S]*?)\s+ON\s+FUNCTION\s+([\s\S]*?)\s+TO\s+([\s\S]+)$/i.exec(
        trimmed,
      );
    if (grantMatch) {
      const privileges = grantMatch[1];
      if (/\b(?:ALL|EXECUTE)\b/i.test(privileges)) {
        const targets = extractFunctionTargets(grantMatch[2]);
        const roles = extractProtectedRoles(grantMatch[3]);
        for (const target of targets) {
          for (const role of roles) {
            pendingRevokes.delete(`${target.signature}|${role}`);
          }
        }
      }
    }
  }

  flushPendingRevokes();

  return findings.sort((a, b) => a.line - b.line);
}

function gitRefExists(repoRoot, ref) {
  try {
    execFileSync(
      "git",
      ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
      {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
      },
    );
    return true;
  } catch {
    return false;
  }
}

function resolveBaseRef(repoRoot, explicitBase, againstProduction, env) {
  if (explicitBase) {
    return { ref: explicitBase, explicit: true };
  }
  if (againstProduction) {
    return { ref: "origin/production", explicit: true };
  }
  const envBase = env.MIGRATION_EXPAND_ONLY_BASE?.trim();
  if (envBase) {
    return { ref: envBase, explicit: true };
  }
  return { ref: "origin/develop", explicit: false };
}

function collectAddedMigrationFiles(repoRoot, baseRef) {
  const mergeBase = execFileSync("git", ["merge-base", baseRef, "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

  const addedTracked = execFileSync(
    "git",
    [
      "diff",
      "--name-only",
      "--diff-filter=A",
      mergeBase,
      "--",
      "supabase/migrations",
    ],
    {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((file) => FORWARD_MIGRATION_PATH_RE.test(file));

  const addedUntracked = execFileSync(
    "git",
    ["ls-files", "--others", "--exclude-standard", "--", "supabase/migrations"],
    {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((file) => FORWARD_MIGRATION_PATH_RE.test(file));

  return [...new Set([...addedTracked, ...addedUntracked])].sort();
}

export function verifyMigrationExpandOnly({
  base,
  againstProduction = false,
  files,
  requireBase = false,
  repoRoot = defaultRepoRoot,
  env = process.env,
  log = console.log,
  error = console.error,
} = {}) {
  let targetFiles;

  if (Array.isArray(files)) {
    targetFiles = files;
  } else {
    const resolved = resolveBaseRef(repoRoot, base, againstProduction, env);
    if (!gitRefExists(repoRoot, resolved.ref)) {
      if (requireBase) {
        error(
          `migration-expand-only: base ref ${resolved.ref} is unavailable and --require-base was set.`,
        );
        return {
          ok: false,
          skippedBase: false,
          checkedFiles: 0,
          violations: [],
        };
      }
      log(
        `migration-expand-only: base ref ${resolved.ref} is unavailable locally; skipping expand-only diff check.`,
      );
      return {
        ok: true,
        skippedBase: true,
        checkedFiles: 0,
        violations: [],
      };
    }

    targetFiles = collectAddedMigrationFiles(repoRoot, resolved.ref);
  }

  const migrationsDir = path.join(repoRoot, "supabase", "migrations");
  const priorFunctions = new Set();
  const targetBasenames = new Set(
    targetFiles.map((file) => path.basename(file)),
  );
  if (existsSync(migrationsDir)) {
    const allMigrations = readdirSync(migrationsDir)
      .filter((name) => /^\d{14}_.+\.sql$/.test(name))
      .sort();
    for (const name of allMigrations) {
      if (targetBasenames.has(name)) continue;
      const priorSql = readFileSync(path.join(migrationsDir, name), "utf8");
      for (const fnName of extractDefinedFunctionNames(priorSql)) {
        priorFunctions.add(fnName);
      }
    }
  }

  const violations = [];
  for (const file of targetFiles) {
    const fullPath = path.isAbsolute(file) ? file : path.join(repoRoot, file);
    const sql = readFileSync(fullPath, "utf8");
    if (!hasExpandOnlyAnnotation(sql)) {
      const findings = findDestructiveStatements(sql, {
        existingFunctions: priorFunctions,
      });
      for (const finding of findings) {
        violations.push({
          file,
          line: finding.line,
          kind: finding.kind,
          detail: finding.detail,
        });
      }
    }
    for (const fnName of extractDefinedFunctionNames(sql)) {
      priorFunctions.add(fnName);
    }
  }

  if (violations.length > 0) {
    error(
      `migration-expand-only: found ${violations.length} unannotated destructive DDL statement(s) in new migration(s):`,
    );
    for (const v of violations) {
      error(`  ${v.file}:${v.line} [${v.kind}] ${v.detail}`);
    }
    error(
      "New migrations must be expand-only while the previous release is running. Add a header '-- CONTRACT-MIGRATION: after-release=<N> issue=AL-####' or '-- EXPAND-EXCEPTION: <reason> issue=AL-####' if intentionally contracting.",
    );
    return {
      ok: false,
      skippedBase: false,
      checkedFiles: targetFiles.length,
      violations,
    };
  }

  log(
    `migration-expand-only: checked ${targetFiles.length} new forward migration(s); 0 violations.`,
  );
  return {
    ok: true,
    skippedBase: false,
    checkedFiles: targetFiles.length,
    violations: [],
  };
}

function parseCliArgs(argv) {
  let base;
  let againstProduction = false;
  let requireBase = false;
  let files;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--against-production") {
      againstProduction = true;
    } else if (arg === "--require-base") {
      requireBase = true;
    } else if (arg === "--base") {
      base = argv[i + 1];
      if (!base) {
        throw new Error("--base requires a git ref argument.");
      }
      i += 1;
    } else if (arg === "--files") {
      files = argv.slice(i + 1);
      break;
    } else {
      throw new Error(
        `Unknown argument ${arg}. Supported flags: --base <ref>, --against-production, --require-base, --files <paths...>.`,
      );
    }
  }

  return { base, againstProduction, requireBase, files };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const options = parseCliArgs(process.argv.slice(2));
    const result = verifyMigrationExpandOnly(options);
    if (!result.ok) {
      process.exitCode = 1;
    }
  } catch (failure) {
    console.error(`migration-expand-only: ${failure.message}`);
    process.exitCode = 1;
  }
}
