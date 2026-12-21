import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import {
  splitStatementsWithLines,
  stripCommentsAndLiteralsFromSql,
} from "../lib/migration-sql.mjs";

export const RULES_CUTOFF = "20270254010000";
export const MAX_LOCK_TIMEOUT_MS = 5000;

const RUNBOOK =
  'docs/ops/release-job.md, "If the migration committed but its ledger row is missing"';

const FORWARD_MIGRATION_RE = /^(\d{14})_.+\.sql$/;
const TRANSACTION_START_RE = /^(?:BEGIN|START\s+TRANSACTION)\b/i;

const TRANSACTION_END_RE =
  /^(?:COMMIT|END|ROLLBACK|ABORT)(?:\s+(?:WORK|TRANSACTION))?(?:\s+AND\s+(NO\s+)?CHAIN)?$/i;

const SAVEPOINT_RE =
  /^(?:SAVEPOINT|RELEASE|ROLLBACK(?:\s+(?:WORK|TRANSACTION))?\s+TO)\b/i;

const NOTIFY_RE =
  /^(?:NOTIFY\b|SELECT\s+(?:pg_catalog\s*\.\s*)?pg_notify\s*\([^;]*\)$)/i;

const CONCURRENT_INDEX_RE =
  /^(?:CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY|DROP\s+INDEX\s+CONCURRENTLY|REINDEX\b[\s\S]*\bCONCURRENTLY)\b/i;

const SECOND_RUN_RE =
  /\b(?:second|next)\s+run\b|\bre-?run(?:s|ning)?\b|\bruns?\s+(?:it\s+)?again\b|\b(?:succeeds|applies)\s+again\b|\btwice\b/i;

const WRITE_RE =
  /\b(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE|ALTER|CREATE|DROP|GRANT|REVOKE|CALL|COPY|LOCK|VACUUM|REINDEX|CLUSTER|NEXTVAL|SETVAL|SET_CONFIG|PG_ADVISORY_LOCK)\b/i;

function statements(sql) {
  return splitStatementsWithLines(stripCommentsAndLiteralsFromSql(sql)).map(
    ({ text, line }) => ({ text: text.trim(), line }),
  );
}

export function runsOwnTransaction(sql) {
  const texts = statements(sql).map(({ text }) => text);

  return (
    texts.some((text) => TRANSACTION_START_RE.test(text)) &&
    texts.some((text) => TRANSACTION_END_RE.test(text))
  );
}

function headerLines(sql) {
  const lines = [];

  for (const [index, raw] of sql.split(/\r?\n/).entries()) {
    const text = raw.trim();

    if (text === "") {
      continue;
    }

    if (!text.startsWith("--")) {
      break;
    }

    lines.push({ line: index + 1, text });
  }

  return lines;
}

function recoveryParagraph(sql) {
  const header = headerLines(sql);
  const start = header.findIndex(({ text }) => /^--\s*Recovery\b/.test(text));

  if (start === -1) {
    return null;
  }

  const lines = [];
  let inCheck = false;

  for (const entry of header.slice(start)) {
    const body = entry.text.replace(/^--\s?/, "");

    if (!inCheck && lines.length > 0 && body.trim() === "") {
      break;
    }

    if (/^\s*Check begins\b/.test(body)) {
      inCheck = true;
    } else if (/^\s*Check ends\b/.test(body)) {
      inCheck = false;
    }

    lines.push({ line: entry.line, body });
  }

  return {
    line: lines[0].line,
    text: lines.map(({ body }) => body).join("\n"),
  };
}

function committedCheck(text) {
  const block = /^\s*Check begins\b[^\n]*\n([\s\S]*?)^\s*Check ends\b/m.exec(
    text,
  );

  if (block) {
    return /\bSELECT\b/i.test(block[1])
      ? block[1].replaceAll(/'(?:[^']|'')*'/g, "''")
      : null;
  }

  const start = text.search(/\bSELECT\b/i);

  if (start === -1) {
    return null;
  }

  const sql = text.slice(start).replaceAll(/'(?:[^']|'')*'/g, "''");
  let depth = 0;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];

    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (
      depth === 0 &&
      (ch === ";" || (ch === "." && /^(?:\s|$)/.test(sql.slice(i + 1, i + 2))))
    ) {
      return sql.slice(0, i);
    }
  }

  return sql;
}

export function recoveryProblems(sql, version) {
  if (!runsOwnTransaction(sql)) {
    return [];
  }

  const paragraph = recoveryParagraph(sql);

  if (!paragraph) {
    return [
      {
        line: 1,
        detail: `runs its own BEGIN ... COMMIT, but its header has no "Recovery." paragraph. Give where a second run fails, a read-only check that is true only once this file has committed, and its version, ${version} (${RUNBOOK}).`,
      },
    ];
  }

  const problems = [];
  const at = (detail) => problems.push({ line: paragraph.line, detail });

  if (!SECOND_RUN_RE.test(paragraph.text)) {
    at(
      'the "Recovery." paragraph does not say where a second run fails, or that it runs again unchanged.',
    );
  }

  const check = committedCheck(paragraph.text);

  if (check === null) {
    at(
      'the "Recovery." paragraph gives no read-only check: a SELECT that is true only once this file has committed.',
    );
  } else if (WRITE_RE.test(check)) {
    at(
      `the "Recovery." paragraph's read-only check writes or locks (${WRITE_RE.exec(check)[0]}): give a SELECT that only reads.`,
    );
  }

  if (!new RegExp(`\\b${version}\\b`).test(paragraph.text)) {
    at(
      `the "Recovery." paragraph does not give this file's version, ${version}.`,
    );
  }

  return problems;
}

const DURATION_UNITS = {
  us: 0.001,
  ms: 1,
  s: 1000,
  min: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

const SET_LOCK_TIMEOUT_RE =
  /\bSET\s+(?:(?:LOCAL|SESSION)\s+)?lock_timeout\s*(?:=|\bTO\b)\s*(?:'([^']*)'|([0-9.]+)|(\w+))/i;

function lockTimeoutMs(textFromLine) {
  const value = SET_LOCK_TIMEOUT_RE.exec(textFromLine);

  if (!value || value[3]) {
    return null;
  }

  const literal = /^\s*([0-9.]+)\s*([a-z]*)\s*$/i.exec(value[1] ?? value[2]);

  if (!literal) {
    return null;
  }

  const unit = literal[2].toLowerCase() || "ms";

  return unit in DURATION_UNITS
    ? Number(literal[1]) * DURATION_UNITS[unit]
    : null;
}

function bounded(ms) {
  return ms !== null && ms > 0 && ms <= MAX_LOCK_TIMEOUT_MS;
}

export function lockTimeoutProblems(sql) {
  const lines = sql.split(/\r?\n/);
  let inTransaction = false;
  let session = false;
  let local = null;

  for (const { text, line } of statements(sql)) {
    if (TRANSACTION_START_RE.test(text)) {
      inTransaction = true;
      local = null;
      continue;
    }

    if (SAVEPOINT_RE.test(text)) {
      continue;
    }

    const end = TRANSACTION_END_RE.exec(text);

    if (end) {
      inTransaction = /\bCHAIN$/i.test(text) && !end[1];
      local = null;
      continue;
    }

    if (/^SET\s+(?:(?:LOCAL|SESSION)\s+)?lock_timeout\b/i.test(text)) {
      const ms = lockTimeoutMs(lines.slice(line - 1).join("\n"));

      if (/^SET\s+LOCAL\b/i.test(text)) {
        if (inTransaction) {
          local = bounded(ms);
        }
      } else {
        session = bounded(ms);
        local = null;
      }

      continue;
    }

    if (/^RESET\s+(?:lock_timeout|ALL)\b/i.test(text)) {
      session = false;
      local = inTransaction ? false : null;
      continue;
    }

    if (
      /^(?:SET|RESET)\b/i.test(text) ||
      CONCURRENT_INDEX_RE.test(text) ||
      NOTIFY_RE.test(text)
    ) {
      continue;
    }

    if (!(local ?? session)) {
      return [
        {
          line,
          detail: `runs with no lock_timeout of at most ${MAX_LOCK_TIMEOUT_MS / 1000}s in force, and the release job sets none: a lock this statement waits for holds up every reader and writer queued behind it for as long as it waits. Start each transaction with SET LOCAL lock_timeout = '5s', or set lock_timeout for the session before a statement outside one.`,
        },
      ];
    }
  }

  return [];
}

export function checkMigrationFileRules({
  repoRoot = path.resolve(import.meta.dirname, "..", ".."),
  cutoff = RULES_CUTOFF,
  log = console.log,
  error = console.error,
} = {}) {
  const dir = path.join(repoRoot, "supabase", "migrations");

  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => FORWARD_MIGRATION_RE.test(name))
        .filter((name) => name.slice(0, 14) > cutoff)
        .toSorted()
    : [];

  const problems = files.flatMap((name) => {
    const sql = readFileSync(path.join(dir, name), "utf-8");
    const file = `supabase/migrations/${name}`;

    return [
      ...recoveryProblems(sql, name.slice(0, 14)),
      ...lockTimeoutProblems(sql),
    ]
      .toSorted((a, b) => a.line - b.line)
      .map((problem) => ({ file, ...problem }));
  });

  if (problems.length > 0) {
    error(
      `migration-file-rules: found ${problems.length} problem(s) in migration(s) newer than ${cutoff}:`,
    );

    for (const { file, line, detail } of problems) {
      error(`  ${file}:${line} ${detail}`);
    }

    error(
      `The rules: ${RUNBOOK} for the "Recovery." paragraph, and supabase/AGENTS.md, "Locks on large tables", for lock_timeout.`,
    );
  } else {
    log(
      `migration-file-rules: checked ${files.length} migration(s) newer than ${cutoff}; each that runs its own transaction names its recovery, and each bounds its lock waits.`,
    );
  }

  return { ok: problems.length === 0, checkedFiles: files.length, problems };
}

if (invokedDirectly(import.meta.url) && !checkMigrationFileRules().ok) {
  process.exitCode = 1;
}
