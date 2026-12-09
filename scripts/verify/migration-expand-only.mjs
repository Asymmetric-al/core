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

    if (ch === "'") {
      i += 1;
      while (i < n) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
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

function normalizeFnName(raw) {
  return raw.replace(/"/g, "").replace(/\s+/g, "").toLowerCase();
}

function extractFunctionTargets(listText) {
  const targets = [];
  const fnRe =
    /((?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_]*"?)\s*(?:\(([^)]*)\))?/g;
  let depth = 0;
  let start = 0;
  const parts = [];

  for (let i = 0; i < listText.length; i += 1) {
    const ch = listText[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(listText.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(listText.slice(start));

  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    fnRe.lastIndex = 0;
    const match = fnRe.exec(trimmed);
    if (!match) continue;
    const name = normalizeFnName(match[1]);
    const args = (match[2] ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    targets.push({
      name,
      signature: match[2] !== undefined ? `${name}(${args})` : name,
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
  for (const { text } of statements) {
    const match =
      /^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+((?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_]*"?)/i.exec(
        text.trim(),
      );
    if (match) {
      defined.add(normalizeFnName(match[1]));
    }
  }
  return defined;
}

export function findDestructiveStatements(sql, { existingFunctions } = {}) {
  const cleaned = stripCommentsAndLiteralsFromSql(sql);
  const statements = splitStatementsWithLines(cleaned);
  const findings = [];
  const freshlyCreatedFunctions = new Set();
  const pendingRevokes = new Map();

  for (const { text, line } of statements) {
    const trimmed = text.trim();

    const createFreshMatch =
      /^CREATE\s+FUNCTION\s+((?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_]*"?)/i.exec(
        trimmed,
      );
    if (createFreshMatch) {
      freshlyCreatedFunctions.add(normalizeFnName(createFreshMatch[1]));
      continue;
    }

    const createOrReplaceMatch =
      /^CREATE\s+OR\s+REPLACE\s+FUNCTION\s+((?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_]*"?)/i.exec(
        trimmed,
      );
    if (createOrReplaceMatch) {
      const fnName = normalizeFnName(createOrReplaceMatch[1]);
      if (existingFunctions && !existingFunctions.has(fnName)) {
        freshlyCreatedFunctions.add(fnName);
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
      if (/\bDROP\s+COLUMN\b/i.test(trimmed)) {
        findings.push({
          kind: "DROP_COLUMN",
          line,
          detail: trimmed.replace(/\s+/g, " ").slice(0, 140),
        });
      }
      if (/\bRENAME\s+(?:COLUMN|TO|CONSTRAINT)\b/i.test(trimmed)) {
        findings.push({
          kind: "ALTER_TABLE_RENAME",
          line,
          detail: trimmed.replace(/\s+/g, " ").slice(0, 140),
        });
      }
      if (
        /\bALTER\s+(?:COLUMN\s+)?(?:"?[A-Za-z_][A-Za-z0-9_]*"?)\s+(?:SET\s+DATA\s+)?TYPE\b/i.test(
          trimmed,
        )
      ) {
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
          if (freshlyCreatedFunctions.has(target.name)) continue;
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
            pendingRevokes.delete(`${target.name}|${role}`);
          }
        }
      }
    }
  }

  for (const revoke of pendingRevokes.values()) {
    findings.push({
      kind: "REVOKE_FUNCTION_EXECUTE",
      line: revoke.line,
      detail: `REVOKE ON FUNCTION ${revoke.signature} FROM ${revoke.role} without matching GRANT EXECUTE`,
    });
  }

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
