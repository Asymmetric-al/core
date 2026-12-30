import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import {
  IDENTIFIER_SOURCE,
  QUALIFIED_NAME_SOURCE,
  extractBalancedParens,
  normalizeQualifiedName,
  splitTopLevelCommas,
} from "../lib/sql-signature.mjs";
import {
  ALTER_TABLE_RE,
  readSqlComment,
  splitStatementsWithLines,
  stripCommentsAndLiteralsFromSql,
} from "../lib/migration-sql.mjs";

export const RULES_CUTOFF = "20270356010000";
export const MAX_LOCK_TIMEOUT_MS = 5000;

const RUNBOOK =
  'docs/ops/release-job.md, "If the migration committed but its ledger row is missing"';

const FORWARD_MIGRATION_RE = /^(\d{14})_.+\.sql$/;
const TRANSACTION_START_RE = /^(?:BEGIN|START\s+TRANSACTION)\b/i;

const TRANSACTION_END_RE =
  /^(?:COMMIT|END|ROLLBACK|ABORT)(?:\s+(?:WORK|TRANSACTION))?(?:\s+AND\s+(NO\s+)?CHAIN)?$/i;

const SAVEPOINT_IDENT = '(?:[A-Za-z_][\\w$]*|"(?:[^"]|"")+")';

const SAVEPOINT_CREATE_RE = new RegExp(
  `^SAVEPOINT\\s+(${SAVEPOINT_IDENT})$`,
  "i",
);

const SAVEPOINT_ROLLBACK_RE = new RegExp(
  `^ROLLBACK(?:\\s+(?:WORK|TRANSACTION))?\\s+TO(?:\\s+SAVEPOINT)?\\s+(${SAVEPOINT_IDENT})$`,
  "i",
);

const SAVEPOINT_RELEASE_RE = new RegExp(
  `^RELEASE(?:\\s+SAVEPOINT)?\\s+(${SAVEPOINT_IDENT})$`,
  "i",
);

const CONCURRENT_INDEX_RE =
  /^(?:CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY|DROP\s+INDEX\s+CONCURRENTLY|REINDEX\b[\s\S]*\bCONCURRENTLY)\b/i;

const CHECK_BEGINS_RE = /^\s*Check begins\b/m;

const SECOND_RUN_RE =
  /\b(?:second|next)\s+run\b|\bre-?run(?:s|ning)?\b|\brun(?:s|ning)?\s+(?:it\s+)?again\b|\b(?:succeeds|applies)\s+again\b|\btwice\b/i;

const WRITE_RE =
  /\b(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE|ALTER|CREATE|DROP|GRANT|REVOKE|CALL|COPY|LOCK|VACUUM|REINDEX|CLUSTER|REFRESH|NEXTVAL|SETVAL|SET_CONFIG|PG_ADVISORY_(?:XACT_)?LOCK(?:_SHARED)?)\b|\bFOR\s+(?:(?:NO\s+KEY\s+)?UPDATE|(?:KEY\s+)?SHARE)\b|\bSELECT\b[\s\S]*?\bINTO\s+(?:(?:TEMP(?:ORARY)?|UNLOGGED)\s+)?(?:TABLE\s+)?[A-Za-z_"]/i;

const WRITE_START_RE =
  /^(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE|ALTER|CREATE|DROP|GRANT|REVOKE|CALL|COPY|LOCK|VACUUM|REINDEX|CLUSTER|REFRESH)\b/i;

const PROSE_CTE_RE =
  /\bWITH\s+(?:RECURSIVE\s+)?(?:[A-Za-z_][\w$]*|"(?:[^"]|"")+")\s*(?:\([^)]*\)\s*)?AS\s*(?:(?:NOT\s+)?MATERIALIZED\s*)?\(/gi;

const PROSE_SELECT_QUERY_RE =
  /^SELECT\s+(?:NOT\s+|DISTINCT\s+|\(\s*)*(?:EXISTS\s*\(\s*SELECT\b|(?:[\w$"]+\s*\.\s*)*[\w$"]+\()|^SELECT\s+''\s*::\s*(?:pg_catalog\s*\.\s*)?reg\w+\b/i;

const PROSE_SELECT_FROM_RE =
  /^SELECT\s+(?!(?:ON|TO)\b)[\s\S]*?\bFROM\s+(?:ONLY\s+)?(?:pg_\w+|"?\w+"?\s*\.\s*"?\w+"?)/;

const DO_LOCK_TIMEOUT_RE =
  /\block_timeout\b|\bRESET\s+ALL\b|\bDISCARD\s+ALL\b/i;

const DOLLAR_TAG_RE =
  /\$(?:[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF]*)?\$/y;

function normalizeIdentifier(raw) {
  return raw.startsWith('"') && raw.endsWith('"')
    ? raw.slice(1, -1).replaceAll('""', '"')
    : raw.toLowerCase();
}

function stripCommentsAndCaptureLiterals(sql) {
  let out = "";
  const literals = [];
  const bodies = [];
  let i = 0;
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

      let value = "";
      let newlines = 0;
      i += 1;

      while (i < n) {
        if (escapes && sql[i] === "\\" && i + 1 < n) {
          if (sql[i + 1] === "\n") {
            newlines += 1;
          }

          value += sql[i + 1];
          i += 2;
        } else if (sql[i] === "'" && sql[i + 1] === "'") {
          value += "'";
          i += 2;
        } else if (sql[i] === "'") {
          i += 1;
          break;
        } else {
          if (sql[i] === "\n") {
            newlines += 1;
          }

          value += sql[i];
          i += 1;
        }
      }

      const index = literals.length;
      literals.push(value);
      out += `'${index}'${"\n".repeat(newlines)}`;
      continue;
    }

    if (/[A-Za-z_\u0080-\uFFFF]/.test(ch)) {
      const start = i;
      i += 1;

      while (i < n && /[A-Za-z0-9_$\u0080-\uFFFF]/.test(sql[i])) {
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
          let newlines = 0;

          for (let k = i; k < end + tag.length; k += 1) {
            if (sql[k] === "\n") {
              newlines += 1;
            }
          }

          const index = bodies.length;
          bodies.push(sql.slice(i + tag.length, end));
          out += `$${index}$${"\n".repeat(newlines)} `;
          i = end + tag.length;
          continue;
        }
      }
    }

    out += ch;
    i += 1;
  }

  return { text: out, literals, bodies };
}

function withoutSqlComments(sql) {
  let out = "";
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i];
    const comment = readSqlComment(sql, i);

    if (comment) {
      out += comment.replacement;
      i = comment.end;
      continue;
    }

    if (ch === "'") {
      const escapes =
        /[eE]/.test(sql[i - 1] ?? "") &&
        !/[A-Za-z0-9_$]/.test(sql[i - 2] ?? "");

      out += ch;
      i += 1;

      while (i < n) {
        if (escapes && sql[i] === "\\" && i + 1 < n) {
          out += sql.slice(i, i + 2);
          i += 2;
        } else if (sql[i] === "'" && sql[i + 1] === "'") {
          out += "''";
          i += 2;
        } else if (sql[i] === "'") {
          out += "'";
          i += 1;
          break;
        } else {
          out += sql[i];
          i += 1;
        }
      }

      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function statements(sql) {
  return splitStatementsWithLines(stripCommentsAndLiteralsFromSql(sql)).map(
    ({ text, line }) => ({ text: text.trim(), line }),
  );
}

function statementsWithLiterals(sql) {
  const { text, literals, bodies } = stripCommentsAndCaptureLiterals(sql);

  return {
    items: splitStatementsWithLines(text).map(({ text: body, line }) => ({
      text: body.trim(),
      line,
    })),
    literals,
    bodies,
  };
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

function recoveryParagraph(header) {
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

function extractProseSql(text, start) {
  let out = "";
  let depth = 0;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];

    if (ch === "'") {
      i += 1;

      while (i < text.length) {
        if (text[i] === "'" && text[i + 1] === "'") {
          i += 2;
        } else if (text[i] === "'") {
          break;
        } else {
          i += 1;
        }
      }

      out += "''";
      continue;
    }

    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && ch === ";") {
      const rest = text.slice(i + 1).trimStart();

      if (WRITE_START_RE.test(rest)) {
        out += "; ";
        continue;
      }

      return { sql: out, end: i + 1 };
    } else if (
      depth === 0 &&
      ch === "." &&
      /^(?:\s|$)/.test(text.slice(i + 1, i + 2))
    ) {
      return { sql: out, end: i + 1 };
    }

    out += ch;
  }

  return { sql: out, end: text.length };
}

function isProseSelectQuery(sql) {
  return PROSE_SELECT_QUERY_RE.test(sql) || PROSE_SELECT_FROM_RE.test(sql);
}

function committedCheck(text) {
  if (CHECK_BEGINS_RE.test(text)) {
    const block = /^\s*Check begins\b[^\n]*\n([\s\S]*?)^\s*Check ends\b/m.exec(
      text,
    );

    if (!block) {
      return { unclosed: true };
    }

    const sql = block[1].replaceAll(/'(?:[^']|'')*'/g, "''");

    return /\bSELECT\b/i.test(sql) ? { checks: [sql] } : null;
  }

  const starts = [];

  for (const match of text.matchAll(PROSE_CTE_RE)) {
    starts.push({ index: match.index, kind: "cte" });
  }

  for (const match of text.matchAll(/\bSELECT\b/gi)) {
    starts.push({ index: match.index, kind: "select" });
  }

  starts.sort((a, b) => a.index - b.index || (a.kind === "cte" ? -1 : 1));

  const checks = [];
  let lastEnd = -1;

  for (const { index, kind } of starts) {
    if (index < lastEnd) {
      continue;
    }

    const { sql, end } = extractProseSql(text, index);

    if (kind === "cte") {
      if (/\bSELECT\b/i.test(sql) || WRITE_RE.test(sql)) {
        checks.push(sql);
        lastEnd = end;
      }

      continue;
    }

    if (isProseSelectQuery(sql)) {
      checks.push(sql);
      lastEnd = end;
    }
  }

  return checks.length > 0 ? { checks } : null;
}

export function recoveryProblems(sql, version) {
  if (!runsOwnTransaction(sql)) {
    return [];
  }

  const header = headerLines(sql);
  const paragraph = recoveryParagraph(header);

  if (!paragraph) {
    return [
      {
        line: 1,
        detail: `runs its own BEGIN ... COMMIT, but its header has no "Recovery." paragraph. Give where a second run fails, and a read-only check that is true only once this file has committed (${RUNBOOK}).`,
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

  const headerText = header
    .map(({ text }) => text.replace(/^--\s?/, ""))
    .join("\n");

  const check =
    committedCheck(paragraph.text) ??
    (/\bchecks?\b/i.test(paragraph.text) && CHECK_BEGINS_RE.test(headerText)
      ? committedCheck(headerText)
      : null);

  if (check === null) {
    at(
      'the "Recovery." paragraph gives no read-only check: a SELECT that is true only once this file has committed, in prose with SELECT and FROM in capitals or between the lines "Check begins" and "Check ends".',
    );
  } else if (check.unclosed) {
    at(
      'the "Recovery." paragraph opens "Check begins" without a matching "Check ends" around its read-only check.',
    );
  } else {
    const writing = check.checks
      .map((candidate) => WRITE_RE.exec(candidate))
      .find(Boolean);

    if (writing) {
      at(
        `the "Recovery." paragraph's read-only check writes or locks (${writing[0]}): give a SELECT that only reads.`,
      );
    } else if (
      !check.checks.some((candidate) => /\bSELECT\b/i.test(candidate))
    ) {
      at(
        'the "Recovery." paragraph gives no read-only check: a SELECT that is true only once this file has committed.',
      );
    }
  }

  const versions = paragraph.text.match(/(?<!\d)\d{14}(?!\d)/g) ?? [];

  if (versions.length > 0 && !versions.includes(version)) {
    at(
      `the "Recovery." paragraph names version ${versions[0]}, not this file's, ${version}.`,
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
  /^SET\s+(?:(?:LOCAL|SESSION)\s+)?(?:lock_timeout|"lock_timeout")\s*(?:=|\bTO\b)\s*(?:'(\d+)'|([0-9.]+)|(\w+))$/i;

function lockTimeoutMs(statementText, literals) {
  const value = SET_LOCK_TIMEOUT_RE.exec(statementText);

  if (!value || value[3]) {
    return null;
  }

  const raw = value[1] === undefined ? value[2] : literals[Number(value[1])];
  const literal = /^\s*([0-9.]+)\s*([a-z]*)\s*$/i.exec(raw ?? "");

  if (!literal) {
    return null;
  }

  const unit = literal[2].toLowerCase() || "ms";

  return unit in DURATION_UNITS
    ? Number(literal[1]) * DURATION_UNITS[unit]
    : null;
}

function bounded(ms) {
  return ms !== null && ms >= 1 && ms <= MAX_LOCK_TIMEOUT_MS;
}

function findSavepoint(savepoints, name) {
  for (let i = savepoints.length - 1; i >= 0; i -= 1) {
    if (savepoints[i].name === name) {
      return i;
    }
  }

  return -1;
}

function findMatchingParen(text, openIndex) {
  let depth = 0;

  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === "(") {
      depth += 1;
    } else if (text[i] === ")") {
      depth -= 1;

      if (depth === 0) {
        return i;
      }
    }
  }

  return -1;
}

function splitTopLevelArgs(inner) {
  const args = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] === "(") {
      depth += 1;
    } else if (inner[i] === ")") {
      depth = Math.max(0, depth - 1);
    } else if (inner[i] === "," && depth === 0) {
      args.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }

  args.push(inner.slice(start).trim());

  return args;
}

function isNotifyOnly(statementText) {
  if (/^NOTIFY\b/i.test(statementText)) {
    return true;
  }

  const match = /^SELECT\s+(?:pg_catalog\s*\.\s*)?pg_notify\s*\(/i.exec(
    statementText,
  );

  if (!match) {
    return false;
  }

  const openIndex = match[0].length - 1;
  const closeIndex = findMatchingParen(statementText, openIndex);

  if (closeIndex !== statementText.length - 1) {
    return false;
  }

  const inner = statementText.slice(openIndex + 1, closeIndex);

  return !/[\w$"]\s*\(|\bSELECT\b/i.test(inner);
}

function setConfigLockTimeoutEffect(statementText, literals) {
  let effect = null;

  for (const match of statementText.matchAll(
    /(?:^|[^\w$"])(?:set_config|"set_config")\s*\(/gi,
  )) {
    const openIndex = match.index + match[0].length - 1;
    const closeIndex = findMatchingParen(statementText, openIndex);

    const inner =
      closeIndex === -1
        ? statementText.slice(openIndex + 1)
        : statementText.slice(openIndex + 1, closeIndex);

    const args = splitTopLevelArgs(inner);
    const nameMatch = /^'(\d+)'$/.exec(args[0] ?? "");

    if (
      nameMatch &&
      literals[Number(nameMatch[1])]?.trim().toLowerCase() !== "lock_timeout"
    ) {
      continue;
    }

    const isLocal = (args[2] ?? "").toLowerCase() === "true";

    if (!isLocal) {
      return "session";
    }

    effect = "local";
  }

  return effect;
}

function doBlockLockTimeoutEffect(statementText, bodies, literals) {
  if (!/^DO\b/i.test(statementText)) {
    return null;
  }

  let effect = null;

  const rawBodies = [
    ...Array.from(
      statementText.matchAll(/\$(\d+)\$/g),
      (match) => bodies[Number(match[1])],
    ),
    ...Array.from(
      statementText.matchAll(/'(\d+)'/g),
      (match) => literals[Number(match[1])],
    ),
  ];

  for (const rawBody of rawBodies) {
    if (rawBody === undefined) {
      continue;
    }

    const stripped = withoutSqlComments(rawBody);
    const hit = DO_LOCK_TIMEOUT_RE.exec(stripped);

    if (!hit) {
      continue;
    }

    const semi = stripped.indexOf(";", hit.index);
    const tail = semi === -1 ? "" : stripped.slice(semi + 1).trim();

    if (tail && !/^(?:END(?:\s+(?:IF|LOOP|CASE))?\s*;?\s*)*$/i.test(tail)) {
      return "inside";
    }

    effect = "after";
  }

  return effect;
}

function lockTimeoutProblem(line) {
  return {
    line,
    detail: `runs with no lock_timeout of at most ${MAX_LOCK_TIMEOUT_MS / 1000}s in force, and the release job sets none: a lock this statement waits for holds up every reader and writer queued behind it for as long as it waits. Start each transaction with SET LOCAL lock_timeout = '5s', or set lock_timeout for the session before a statement outside one.`,
  };
}

export function lockTimeoutProblems(sql) {
  const { items, literals, bodies } = statementsWithLiterals(sql);
  let inTransaction = false;
  let session = false;
  let txStartSession = false;
  let local = null;
  const savepoints = [];

  for (const { text, line } of items) {
    if (TRANSACTION_START_RE.test(text)) {
      if (!inTransaction) {
        inTransaction = true;
        txStartSession = session;
        local = null;
        savepoints.length = 0;
      }

      continue;
    }

    const createSavepoint = SAVEPOINT_CREATE_RE.exec(text);

    if (createSavepoint) {
      if (inTransaction) {
        savepoints.push({
          name: normalizeIdentifier(createSavepoint[1]),
          session,
          local,
        });
      }

      continue;
    }

    const rollbackSavepoint = SAVEPOINT_ROLLBACK_RE.exec(text);

    if (rollbackSavepoint) {
      if (inTransaction) {
        const index = findSavepoint(
          savepoints,
          normalizeIdentifier(rollbackSavepoint[1]),
        );

        if (index !== -1) {
          ({ session, local } = savepoints[index]);
          savepoints.length = index + 1;
        }
      }

      continue;
    }

    const releaseSavepoint = SAVEPOINT_RELEASE_RE.exec(text);

    if (releaseSavepoint) {
      if (inTransaction) {
        const index = findSavepoint(
          savepoints,
          normalizeIdentifier(releaseSavepoint[1]),
        );

        if (index !== -1) {
          savepoints.length = index;
        }
      }

      continue;
    }

    const end = TRANSACTION_END_RE.exec(text);

    if (end) {
      if (inTransaction && /^(?:ROLLBACK|ABORT)\b/i.test(text)) {
        session = txStartSession;
      }

      const chain = /\bCHAIN$/i.test(text) && !end[1];
      inTransaction = chain;

      if (chain) {
        txStartSession = session;
      }

      local = null;
      savepoints.length = 0;
      continue;
    }

    if (
      /^SET\s+(?:(?:LOCAL|SESSION)\s+)?(?:lock_timeout\b|"lock_timeout"(?=\s|=|$))/i.test(
        text,
      )
    ) {
      const ms = lockTimeoutMs(text, literals);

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

    if (
      /^RESET\s+(?:lock_timeout\b|"lock_timeout"(?=\s|$)|ALL\b)/i.test(text) ||
      /^DISCARD\s+ALL\b/i.test(text)
    ) {
      session = false;
      local = inTransaction ? false : null;
      continue;
    }

    if (
      /^(?:SET|RESET)\b/i.test(text) ||
      CONCURRENT_INDEX_RE.test(text) ||
      isNotifyOnly(text)
    ) {
      continue;
    }

    if (!(local ?? session)) {
      return [lockTimeoutProblem(line)];
    }

    const setConfigEffect = setConfigLockTimeoutEffect(text, literals);

    if (setConfigEffect === "session") {
      session = false;
      local = inTransaction ? false : null;
    } else if (setConfigEffect === "local" && inTransaction) {
      local = false;
    }

    const doEffect = doBlockLockTimeoutEffect(text, bodies, literals);

    if (doEffect === "inside") {
      return [lockTimeoutProblem(line)];
    }

    if (doEffect === "after") {
      session = false;
      local = inTransaction ? false : null;
    }
  }

  return [];
}

const CONTACT_CUTOFF = "20270357474060";

const PARTY_TABLES = new Set([
  "parties",
  "households",
  "household_members",
  "org_profiles",
  "org_contacts",
  "donors",
  "missionaries",
]);

const CREATE_PARTY_TABLE = new RegExp(
  `^CREATE\\s+(?:(?:GLOBAL\\s+|LOCAL\\s+)?TEMP(?:ORARY)?\\s+|UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${QUALIFIED_NAME_SOURCE})\\s*\\(`,
  "i",
);

const COLUMN_NAME = new RegExp(`^(${IDENTIFIER_SOURCE})`);

const COLUMN_RENAME = new RegExp(
  `^\\s*RENAME\\s+(?:COLUMN\\s+)?${IDENTIFIER_SOURCE}\\s+TO\\s+(${IDENTIFIER_SOURCE})\\s*$`,
  "i",
);

const CONTACT_WORDS =
  /(?:^|_)(?:e_?mails?|emailaddress|phones?|phonenumber|telephone|tel|cell(?:_?phone)?|mobile|sms|fax|addresses|address|addr|street(?:address)?|city|town|province|district|county|country|postal|postcode|zip(?:code)?|post_code|p_?o_?box|unit_number|suite|apartment|apt|web_?site|web_?page|home_?page|(?:web|site|work|personal|company)_url)(?:_|$)/;

function holdsContact(raw) {
  const words = normalizeIdentifier(
    raw
      .replaceAll(/([A-Z])([A-Z][a-z])/g, "$1_$2")
      .replaceAll(/([a-z])([A-Z])/g, "$1_$2"),
  )
    .toLowerCase()
    .replaceAll(/[^a-z]+/g, "_");

  if (/^do_not_[a-z]+$|_(?:frequency|at|id|opt_in|status|type)$/.test(words)) {
    return false;
  }

  return (
    CONTACT_WORDS.test(words) ||
    words === "url" ||
    words === "state" ||
    /(?:^|_)(?:(?:mailing|billing|home|work)_state|state_code)(?:_|$)/.test(
      words,
    ) ||
    /(?:^|_)(?:address)?line_?[12]$/i.test(normalizeIdentifier(raw))
  );
}

function contactColumns(text, line) {
  const alter = ALTER_TABLE_RE.exec(text);
  const create = CREATE_PARTY_TABLE.exec(text);
  const name = alter?.[1] ?? create?.[1];

  if (!name) {
    return [];
  }

  const table = normalizeQualifiedName(name).split(".").at(-1);

  if (!PARTY_TABLES.has(table)) {
    return [];
  }

  const fields =
    alter?.[2] ??
    extractBalancedParens(text, create[0].length - 1)?.inner ??
    "";

  const problems = [];

  for (const clause of splitTopLevelCommas(fields)) {
    if (!alter && /^\s*LIKE\s+/i.test(clause)) {
      problems.push({
        line,
        detail: `Phase 9 requirements, section D, "No new inline contact columns, ever". List the columns of ${table} explicitly instead of copying them with LIKE.`,
      });
      continue;
    }

    const field = alter
      ? /^\s*ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([\s\S]+)$/i.exec(
          clause,
        )?.[1]
      : clause.trim();

    const column =
      (alter && COLUMN_RENAME.exec(clause)?.[1]) ||
      COLUMN_NAME.exec(field ?? "")?.[1];

    if (column && holdsContact(column)) {
      problems.push({
        line,
        detail: `Phase 9 requirements, section D, "No new inline contact columns, ever". ${table}.${normalizeIdentifier(column)} would store contact data. Use existing contact fields or a separate contact record.`,
      });
    }
  }

  return problems;
}

export function inlineContactProblems(sql) {
  const { items, literals, bodies } = statementsWithLiterals(sql);

  return items.flatMap(({ text, line }) => {
    const body =
      /^DO\b(?:\s+LANGUAGE\s+\w+)?\s+(?:\$(\d+)\$|[eE]?'(\d+)')/i.exec(text);

    if (!body) {
      return contactColumns(text, line);
    }

    const block =
      body[1] === undefined
        ? literals[Number(body[2])]
        : bodies[Number(body[1])];

    return statements(block).flatMap((part) =>
      contactColumns(
        part.text.replace(
          /^[\s\S]*?\b(?:BEGIN|THEN|ELSE|LOOP)\s+(?=(?:ALTER|CREATE)\s+)/i,
          "",
        ),
        line + part.line - 1,
      ),
    );
  });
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
      ...(name.slice(0, 14) > CONTACT_CUTOFF ? inlineContactProblems(sql) : []),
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
