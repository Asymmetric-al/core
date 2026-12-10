import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

export const LEGACY_COLUMNS = Object.freeze({
  donors: ["profile_id"],
  missionaries: ["profile_id"],
  profiles: ["role", "tenant_id"],
});

const TABLES = Object.keys(LEGACY_COLUMNS).join("|");
const SCANNED_ROOTS = ["apps/", "packages/", "scripts/", "supabase/"];
const SCANNED_EXTENSIONS = new Set([
  ".cjs",
  ".js",
  ".mjs",
  ".mts",
  ".sql",
  ".ts",
  ".tsx",
]);
const EXCLUDED_PATHS = [
  /^supabase\/migrations\//,
  /^supabase\/schema\.sql$/,
  /(^|\/)node_modules\//,
  /(^|\/)tests?\//,
  /\.test\.[cm]?[jt]sx?$/,
  /^scripts\/verify\/wp5-column-references\.mjs$/,
];

export const RELEASE_12_RETIREMENT_LIST = Object.freeze([
  {
    path: "packages/api/src/auth/cleanup-demo-users.ts",
    kinds: ["chain"],
    reason:
      "Wave 2A's giving-history check keeps its legacy-column fallback so no login is deleted while any row still names it; the contract drop removes the columns and this fallback together.",
  },
  {
    path: "supabase/seed.sql",
    kinds: ["sql-write"],
    reason:
      "The local seed still fills the legacy columns beside the account links it seeds; it runs after the full migration chain, so the contract release removes these writes in the same change as the drop.",
  },
  {
    path: "scripts/cms/verify-local.mjs",
    kinds: ["sql-column"],
    reason:
      "The local CMS check's seed query selects profiles.role in its profile CTE and then reads only the email; once a bare column resolved across statements that name other tables, the scan found it (AL-2671 T-A4). The contract release drops role from that select in the same change as the column, or cms:local:verify fails with 42703.",
  },
  {
    path: "packages/graphql/handler.ts",
    kinds: ["chain", "fk-hint"],
    reason:
      "The GraphQL handler still finds the worker by missionaries.profile_id in mySupporters and updateMissionary, which no application calls; the contract release removes or repoints both operations, and until then they answer empty or not found for a worker invited after WP5-Expand.",
  },
]);

const FK_HINT =
  /\b(donors_profile_id_fkey|missionaries_profile_id_fkey|profiles_tenant_id_fkey)\b/g;
const FK_COLUMN_HINT =
  /\b(profiles|donors|missionaries)!(profile_id|tenant_id)\b/g;
const ANY_FROM = /\.from\(\s*["'`]([A-Za-z_]\w*)["'`]\s*\)/g;
const ROW_COLUMN = /\b(new|old)\.(profile_id|role|tenant_id)\b/gi;
const IDENT = "[a-z_][a-z0-9_]*";
const NOT_ALIAS =
  "(?!(?:on|where|join|left|right|inner|outer|full|cross|natural|using|group|order|limit|offset|having|window|union|intersect|except|set|values|select|returning|for|lateral|and|or|when|then|into|from|loop)\\b)";
const ALIAS = `(?:\\s+(?:as\\s+)?${NOT_ALIAS}${IDENT})?`;
const NAMED_ITEM = new RegExp(
  `\\b(from|join|update|into|using)\\s+(?:only\\s+)?(?:${IDENT}\\.)?(${IDENT})\\b(\\s*\\()?${ALIAS}((?:\\s*,\\s*${NOT_ALIAS}(?:${IDENT}\\.)?${IDENT}${ALIAS})*)`,
  "gi",
);
const LISTED_ITEM = new RegExp(`,\\s*(?:${IDENT}\\.)?(${IDENT})`, "gi");
const NOT_A_RELATION = new Set([
  "cascade",
  "column",
  "constraint",
  "datatype",
  "detail",
  "errcode",
  "hint",
  "lateral",
  "message",
  "nowait",
  "of",
  "restrict",
  "schema",
  "set",
  "skip",
  "table",
]);
const QUERY_OPEN = /\(\s*(?:select|with|values)\b/iy;
const ROOT_SCOPE = Object.freeze({ start: -1, end: Number.POSITIVE_INFINITY });
const LIVE_ON_LEGACY_TABLE = Object.freeze({
  tenant_id: ["donors", "missionaries"],
});
const BARE_COLUMNS = [...new Set(Object.values(LEGACY_COLUMNS).flat())];
const BARE_COLUMN = new RegExp(
  `(?<![\\w.$"])(?<!\\bas\\s+)(${BARE_COLUMNS.join("|")})(?![\\w$"])(?!\\s*(?:=>|:=))`,
  "gi",
);
const TYPE_REFERENCE = new RegExp(
  `\\b(?:${IDENT}\\.)?(${TABLES})\\.(${BARE_COLUMNS.join("|")})%type\\b`,
  "gi",
);
const ROUTINE_HEAD =
  /\bcreate\s+(?:or\s+replace\s+)?(?:function|procedure)\s+(?:"?[a-z_][a-z0-9_]*"?\.)?"?[a-z_][a-z0-9_]*"?\s*\(/gi;
const ROUTINE_BODY_START =
  /\bas\s+(?:\$[a-z0-9_]*\$|')|\bbegin\s+atomic\b|\breturn\b/i;
const DECLARE_SECTION = /\bdeclare\b([\s\S]*?)\bbegin\b/gi;
const DECLARED_ROW = new RegExp(
  `\\b(${IDENT})\\s+(?:constant\\s+)?(?:${IDENT}\\.)?(${TABLES})(?:%rowtype)?\\s*(?=;|:=|=|\\bdefault\\b|\\bnot\\s+null\\b)`,
  "gi",
);
const RECORD_TARGET = new RegExp(
  `\\binto\\s+(?:strict\\s+)?(${IDENT})\\b(?!\\s*[.,])|\\bfor\\s+(${IDENT})\\s+in\\b`,
  "gi",
);
const WHOLE_ROW = /\b(?:select\s+(?:distinct\s+)?|returning\s+)\*/i;
const ROW_STAR = new RegExp(`\\b(${IDENT})\\.\\*`, "gi");
const DYNAMIC_SQL = /\bexecute\b(?!\s+(?:function|procedure)\b)/gi;
const STRING_LITERAL = /'((?:[^']|'')*)'/g;
const FROM_TABLE = new RegExp(
  `\\.from\\(\\s*["'\`](${TABLES})["'\`]\\s*\\)`,
  "g",
);
const SQL_WRITE = new RegExp(
  `\\b(insert\\s+into|update)\\s+(?:public\\.)?(${TABLES})\\b`,
  "gi",
);
const SQL_ALIAS = new RegExp(
  `\\b(?:from|join|update|into)\\s+(?:public\\.)?(${TABLES})\\b(?:\\s+(?:as\\s+)?(?!on\\b|where\\b|set\\b|using\\b|join\\b|left\\b|inner\\b|group\\b|order\\b|limit\\b|values\\b|select\\b)([a-z_][a-z0-9_]*))?`,
  "gi",
);

function columnPattern(table) {
  return new RegExp(`\\b(${LEGACY_COLUMNS[table].join("|")})\\b`);
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (text[i] === "\n") line += 1;
  return line;
}

function blank(segment) {
  return segment.replace(/[^\n]/g, " ");
}

export function blankComments(text, sql) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const two = text.slice(i, i + 2);
    const char = text[i];
    if ((sql && two === "--") || (!sql && two === "//")) {
      const end = text.indexOf("\n", i);
      const stop = end === -1 ? text.length : end;
      out += blank(text.slice(i, stop));
      i = stop;
    } else if (two === "/*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += blank(text.slice(i, stop));
      i = stop;
    } else if (char === "'" || char === '"' || (!sql && char === "`")) {
      let j = i + 1;
      while (j < text.length && text[j] !== char) {
        if (!sql && text[j] === "\\") j += 1;
        j += 1;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
    } else {
      out += char;
      i += 1;
    }
  }
  return out;
}

function chainFrom(text, start) {
  let depth = 0;
  let i = start;
  while (i < text.length) {
    const char = text[i];
    if (char === "'" || char === '"' || char === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== char) {
        if (text[j] === "\\") j += 1;
        j += 1;
      }
      i = j + 1;
      continue;
    }
    if ("([{".includes(char)) depth += 1;
    if (")]}".includes(char)) {
      depth -= 1;
      if (depth < 0) break;
    }
    if (depth === 0 && (char === ";" || char === ",")) break;
    i += 1;
  }
  return text.slice(start, i);
}

function legacyInChain(chain, table) {
  const column = columnPattern(table);
  const literals =
    chain.match(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`/g) ?? [];
  const keyed = new RegExp(
    `[{,]\\s*["']?(${LEGACY_COLUMNS[table].join("|")})["']?\\s*:`,
  );
  return literals.some((literal) => column.test(literal)) || keyed.test(chain);
}

function helperRoots(text) {
  const roots = [];
  const helper = new RegExp(
    `(?:const|let)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*\\([^)]*\\)\\s*=>\\s*[\\w$.\\s]*\\.from\\(\\s*["'\`](${TABLES})["'\`]\\s*\\)|function\\s+([A-Za-z_$][\\w$]*)\\s*\\([^)]*\\)[^{]*\\{\\s*return\\s+[\\w$.\\s]*\\.from\\(\\s*["'\`](${TABLES})["'\`]\\s*\\)`,
    "g",
  );
  for (const match of text.matchAll(helper)) {
    roots.push({ name: match[1] ?? match[3], table: match[2] ?? match[4] });
  }
  return roots;
}

function chainFindings(text) {
  const findings = [];
  for (const match of text.matchAll(FROM_TABLE)) {
    const chain = chainFrom(text, match.index + match[0].length);
    if (legacyInChain(chain, match[1])) {
      findings.push({ index: match.index, kind: "chain", table: match[1] });
    }
  }
  for (const root of helperRoots(text)) {
    const call = new RegExp(
      `\\b${root.name.replace(/\$/g, "\\$")}\\(\\s*\\)`,
      "g",
    );
    for (const match of text.matchAll(call)) {
      const chain = chainFrom(text, match.index + match[0].length);
      if (legacyInChain(chain, root.table)) {
        findings.push({ index: match.index, kind: "chain", table: root.table });
      }
    }
  }
  return findings;
}

function sqlStatements(text) {
  const statements = [];
  let start = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (i === text.length || text[i] === ";") {
      statements.push({ offset: start, body: text.slice(start, i) });
      start = i + 1;
    }
  }
  return statements;
}

function sqlFindings(text, bareText, columns, sql) {
  const findings = [];
  const writes = [];
  for (const { offset, body } of sqlStatements(text)) {
    const written = new Set();
    for (const match of body.matchAll(SQL_WRITE)) {
      const table = match[2].toLowerCase();
      const rest = body.slice(match.index + match[0].length);
      const scope = /^update$/i.test(match[1])
        ? rest.split(/\b(where|from|returning)\b/i)[0]
        : rest.split(/\b(select|values|on\s+conflict)\b/i)[0];
      if (columnPattern(table).test(scope)) {
        written.add(table);
        findings.push({
          index: offset + match.index,
          kind: "sql-write",
          table,
        });
      }
    }
    writes.push({ start: offset, end: offset + body.length, written });
    if (sql) findings.push(...dynamicFindings(offset, body, columns));
    const aliases = new Map();
    for (const match of body.matchAll(SQL_ALIAS)) {
      const table = match[1].toLowerCase();
      aliases.set(table, table);
      if (match[2]) aliases.set(match[2].toLowerCase(), table);
    }
    for (const [alias, table] of aliases) {
      const qualified = new RegExp(
        `\\b${alias}\\.(${LEGACY_COLUMNS[table].join("|")})\\b`,
        "gi",
      );
      for (const match of body.matchAll(qualified)) {
        findings.push({
          index: offset + match.index,
          kind: "sql-column",
          table,
        });
      }
    }
  }
  for (const { offset, body } of sqlStatements(bareText)) {
    const written =
      writes.find(({ start, end }) => offset >= start && offset <= end)
        ?.written ?? new Set();
    findings.push(...bareFindings(offset, body, written, columns));
  }
  return findings;
}

function embedParent(text, index) {
  let depth = 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    const char = text[i];
    if (char === ")") depth += 1;
    if (char === "(") {
      if (depth === 0) {
        return (
          /\b([A-Za-z_]\w*)(?:![A-Za-z_]\w*)*\s*$/.exec(
            text.slice(0, i),
          )?.[1] ?? null
        );
      }
      depth -= 1;
    }
    if (`"'\``.includes(char)) return null;
  }
  return null;
}

function chainTable(text, index) {
  for (const match of text.matchAll(ANY_FROM)) {
    const start = match.index + match[0].length;
    if (index >= start && index < start + chainFrom(text, start).length) {
      return match[1];
    }
  }
  return null;
}

function columnHintFindings(text) {
  const findings = [];
  for (const match of text.matchAll(FK_COLUMN_HINT)) {
    const [hint, target, column] = match;
    if (target === "profiles" && column === "profile_id") {
      const parent =
        embedParent(text, match.index) ?? chainTable(text, match.index);
      if (parent === "donors" || parent === "missionaries") {
        findings.push({ index: match.index, kind: "fk-hint", table: parent });
      }
    } else if (LEGACY_COLUMNS[target].includes(column)) {
      findings.push({ index: match.index, kind: "fk-hint", table: hint });
    }
  }
  return findings;
}

export function triggerRowFindings(text, table) {
  const columns = LEGACY_COLUMNS[table] ?? [];
  return [...blankComments(text, true).matchAll(ROW_COLUMN)]
    .filter((match) => columns.includes(match[2].toLowerCase()))
    .map((match) => ({
      kind: "trigger-row",
      line: lineOf(text, match.index),
      table,
    }));
}

function isLegacyTable(name) {
  return Object.hasOwn(LEGACY_COLUMNS, name);
}

function blankStrings(text) {
  return text.replace(/'(?:[^']|'')*'/g, blank);
}

function blankRange(text, start, end) {
  return text.slice(0, start) + blank(text.slice(start, end)) + text.slice(end);
}

function closingParen(text, open) {
  let depth = 0;
  let quoted = false;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "'") quoted = !quoted;
    if (quoted) continue;
    if (text[i] === "(") depth += 1;
    if (text[i] === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return text.length;
}

function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "'") quoted = !quoted;
    if (quoted) continue;
    if (text[i] === "(") depth += 1;
    if (text[i] === ")") depth -= 1;
    if (text[i] === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

// A routine's header (its arguments, return type and options) is not part of
// any statement; a row-typed argument names a retired table's row.
function routineHeads(code) {
  const heads = [];
  for (const match of code.matchAll(ROUTINE_HEAD)) {
    const open = match.index + match[0].length - 1;
    const close = closingParen(code, open);
    const body = ROUTINE_BODY_START.exec(code.slice(close));
    const end = body ? close + body.index + body[0].length : close + 1;
    const rows = new Map();
    const args = splitTopLevel(code.slice(open + 1, close));
    for (const [position, argument] of args.entries()) {
      const words = argument
        .replace(/\s+default\s[\s\S]*$|\s*=[\s\S]*$/i, "")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (/^(?:in|out|inout|variadic)$/i.test(words[0] ?? "")) words.shift();
      const type = (words.length > 1 ? words.slice(1) : words)
        .join(" ")
        .toLowerCase()
        .replace(/"/g, "")
        .replace(/%rowtype$/, "")
        .replace(/\[\]$/, "")
        .replace(new RegExp(`^${IDENT}\\.`), "");
      if (!isLegacyTable(type)) continue;
      rows.set(`$${position + 1}`, type);
      if (words.length > 1) rows.set(words[0].toLowerCase(), type);
    }
    heads.push({ start: match.index, end, rows });
  }
  return heads;
}

const INSERT_LIST = new RegExp(
  `\\binsert\\s+into\\s+(?:${IDENT}\\.)?${IDENT}(?:\\s+as\\s+${IDENT})?\\s*\\(|\\bon\\s+conflict\\s*\\(`,
  "gi",
);
const UPDATE_SET = new RegExp(
  `\\bupdate\\s+(?:only\\s+)?(?:${IDENT}\\.)?${IDENT}${ALIAS}\\s+set\\b|\\bdo\\s+update\\s+set\\b`,
  "gi",
);
const SET_TARGET = new RegExp(`(^|,)(\\s*)(${IDENT})(?=\\s*=(?![=>]))`, "gi");

function setClauseEnd(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (char === "(") depth += 1;
    else if (char === ")") {
      if (depth === 0) return i;
      depth -= 1;
    } else if (depth === 0 && char === ";") return i;
    else if (
      depth === 0 &&
      !/[\w$]/.test(text[i - 1] ?? "") &&
      /^(?:where|from|returning)\b/i.test(text.slice(i, i + 10))
    ) {
      return i;
    }
  }
  return text.length;
}

// An insert's column list and an update's SET targets name the written
// table's columns, which no FROM item resolves; the write rule covers them.
function blankWriteTargets(text) {
  let out = text;
  for (const match of text.matchAll(INSERT_LIST)) {
    const open = match.index + match[0].length - 1;
    out = blankRange(out, open + 1, closingParen(text, open));
  }
  for (const match of text.matchAll(UPDATE_SET)) {
    const start = match.index + match[0].length;
    const clause = text.slice(start, setClauseEnd(text, start));
    for (const target of clause.matchAll(SET_TARGET)) {
      const at = start + target.index + target[1].length + target[2].length;
      out = blankRange(out, at, at + target[3].length);
    }
  }
  return out;
}

function sqlBareText(code, heads) {
  let bare = blankStrings(code);
  for (const head of heads) bare = blankRange(bare, head.start, head.end);
  return blankWriteTargets(bare);
}

// In application code only string and template literals hold SQL: keep their
// contents, end a statement at each delimiter, and blank everything else,
// including template interpolations.
function literalBareText(code) {
  let out = "";
  let i = 0;
  while (i < code.length) {
    const quote = code[i];
    if (quote !== "'" && quote !== '"' && quote !== "`") {
      out += quote === ";" || quote === "\n" ? quote : " ";
      i += 1;
      continue;
    }
    let content = "";
    let j = i + 1;
    while (j < code.length && code[j] !== quote) {
      if (code[j] === "\\") {
        content += blank(code.slice(j, j + 2));
        j += 2;
      } else if (quote === "`" && code[j] === "$" && code[j + 1] === "{") {
        let depth = 0;
        let k = j + 1;
        for (; k < code.length; k += 1) {
          if (code[k] === "{") depth += 1;
          if (code[k] === "}" && --depth === 0) break;
        }
        content += blank(code.slice(j, k + 1));
        j = k + 1;
      } else {
        content += code[j];
        j += 1;
      }
    }
    out += `;${blankStrings(content.slice(0, j - i - 1))}`;
    if (j < code.length) out += ";";
    i = j + 1;
  }
  return blankWriteTargets(out.slice(0, code.length));
}

function namedItems(statement) {
  const items = [];
  for (const match of statement.matchAll(NAMED_ITEM)) {
    const keyword = match[1].toLowerCase();
    const name = match[2].toLowerCase();
    const before = statement.slice(Math.max(0, match.index - 12), match.index);
    if (keyword === "into" && !/\b(?:insert|merge)\s+$/i.test(before)) continue;
    if (keyword === "from" && /\bdistinct\s+$/i.test(before)) continue;
    if (NOT_A_RELATION.has(name)) continue;
    if (match[3] && keyword !== "into") {
      items.push({ index: match.index, name: `${name}()` });
      continue;
    }
    items.push({ index: match.index, name });
    for (const listed of (match[4] ?? "").matchAll(LISTED_ITEM)) {
      items.push({ index: match.index, name: listed[1].toLowerCase() });
    }
  }
  return items;
}

function queryScopes(statement) {
  const scopes = [];
  const open = [];
  for (let i = 0; i < statement.length; i += 1) {
    if (statement[i] === "(") {
      QUERY_OPEN.lastIndex = i;
      open.push({ start: i, query: QUERY_OPEN.test(statement) });
    } else if (statement[i] === ")") {
      const scope = open.pop();
      if (scope?.query) scopes.push({ start: scope.start, end: i });
    }
  }
  for (const scope of open) {
    if (scope.query) scopes.push({ start: scope.start, end: statement.length });
  }
  return scopes;
}

function scopeChain(scopes, index) {
  return scopes
    .filter((scope) => scope.start < index && index < scope.end)
    .sort((a, b) => b.start - a.start)
    .concat(ROOT_SCOPE);
}

// true or false when the catalog (or, without one, this script's own list)
// knows the relation; undefined for a relation it cannot see into.
function owns(columns, name, column) {
  const known = columns?.get(name);
  if (known) return known.has(column);
  if (isLegacyTable(name)) {
    return (
      LEGACY_COLUMNS[name].includes(column) ||
      (LIVE_ON_LEGACY_TABLE[column] ?? []).includes(name)
    );
  }
  return undefined;
}

// A bare column resolves as Postgres resolves it: in the nearest query level
// that has a relation carrying it. If a retired table there carries it, the
// statement reads the retired column (or, when another relation there also
// carries it, fails as ambiguous until the drop silently changes it).
function bareFindings(offset, statement, written, columns) {
  const scopes = queryScopes(statement);
  const relations = new Map();
  for (const item of namedItems(statement)) {
    const scope = scopeChain(scopes, item.index)[0];
    relations.set(scope, [...(relations.get(scope) ?? []), item.name]);
  }
  if (relations.size === 0) return [];
  const findings = [];
  for (const match of statement.matchAll(BARE_COLUMN)) {
    const column = match[1].toLowerCase();
    for (const scope of scopeChain(scopes, match.index)) {
      const names = relations.get(scope) ?? [];
      const owners = names.filter((name) => owns(columns, name, column));
      if (owners.length > 0) {
        for (const table of new Set(owners)) {
          if (
            isLegacyTable(table) &&
            LEGACY_COLUMNS[table].includes(column) &&
            !written.has(table)
          ) {
            findings.push({
              index: offset + match.index,
              kind: "sql-column",
              table,
            });
          }
        }
        break;
      }
      if (names.some((name) => owns(columns, name, column) === undefined)) {
        break;
      }
    }
  }
  return findings;
}

function statementAt(statements, index) {
  return (
    statements.find(
      ({ offset, body }) => index >= offset && index <= offset + body.length,
    )?.body ?? ""
  );
}

// The retired tables whose whole row a statement selects or returns (* or
// alias.*): a record filled from it carries their retired columns. A record
// filled from a column list carries only the names that list gives.
function wholeRowTables(statement) {
  const tables = new Set();
  const legacy = namedItems(statement)
    .map((item) => item.name)
    .filter(isLegacyTable);
  if (WHOLE_ROW.test(statement)) for (const table of legacy) tables.add(table);
  for (const star of statement.matchAll(ROW_STAR)) {
    const alias = star[1].toLowerCase();
    if (isLegacyTable(alias)) tables.add(alias);
    const bound = new RegExp(
      `\\b(?:from|join)\\s+(?:only\\s+)?(?:${IDENT}\\.)?(${TABLES})\\s+(?:as\\s+)?${alias}\\b`,
      "i",
    ).exec(statement);
    if (bound) tables.add(bound[1].toLowerCase());
  }
  return [...tables];
}

// A PL/pgSQL row variable (%ROWTYPE, a table-typed declaration, or a record
// selected or looped from a retired table) and a row-typed argument read a
// retired column through name.column, which no FROM item resolves.
function rowVariableFindings(bare, heads) {
  const rows = new Map();
  const add = (name, table) => {
    const key = name.toLowerCase();
    rows.set(key, new Set([...(rows.get(key) ?? []), table]));
  };
  for (const head of heads) {
    for (const [name, table] of head.rows) add(name, table);
  }
  for (const section of bare.matchAll(DECLARE_SECTION)) {
    for (const declared of section[1].matchAll(DECLARED_ROW)) {
      add(declared[1], declared[2].toLowerCase());
    }
  }
  const statements = sqlStatements(bare);
  for (const { body } of statements) {
    const legacy = wholeRowTables(body);
    if (legacy.length === 0) continue;
    for (const target of body.matchAll(RECORD_TARGET)) {
      const before = body.slice(Math.max(0, target.index - 12), target.index);
      if (target[1] && /\b(?:insert|merge)\s+$/i.test(before)) continue;
      for (const table of legacy) add(target[1] ?? target[2], table);
    }
  }
  const findings = [];
  for (const [name, tables] of rows) {
    const escaped = name.replace(/\$/g, "\\$");
    const read = new RegExp(
      `(?<![\\w.$])${escaped}\\.(${BARE_COLUMNS.join("|")})\\b`,
      "gi",
    );
    const aliased = new RegExp(
      `\\b(?:from|join|update|into|using)\\s+(?:only\\s+)?(?:${IDENT}\\.)?${IDENT}\\s+(?:as\\s+)?${escaped}\\b`,
      "i",
    );
    for (const match of bare.matchAll(read)) {
      if (aliased.test(statementAt(statements, match.index))) continue;
      const column = match[1].toLowerCase();
      for (const table of tables) {
        if (LEGACY_COLUMNS[table].includes(column)) {
          findings.push({ index: match.index, kind: "row-variable", table });
        }
      }
    }
  }
  return findings;
}

function typeReferenceFindings(bare) {
  return [...bare.matchAll(TYPE_REFERENCE)]
    .filter((match) =>
      LEGACY_COLUMNS[match[1].toLowerCase()].includes(match[2].toLowerCase()),
    )
    .map((match) => ({
      index: match.index,
      kind: "sql-column",
      table: match[1].toLowerCase(),
    }));
}

function literalValue(argument) {
  const text = argument.trim();
  const quoted = /^e?'((?:[^']|'')*)'$/is.exec(text);
  const ident =
    /^(?:pg_catalog\.)?quote_ident\s*\(\s*'((?:[^']|'')*)'\s*\)$/is.exec(text);
  const value = (quoted ?? ident)?.[1];
  return value === undefined ? null : value.replace(/''/g, "'");
}

// The statement text an EXECUTE runs, as far as literals spell it: a
// format() template with its literal arguments filled in, or the literals of
// a plain or concatenated string.
function dynamicText(rest) {
  const call = /^\s*(?:pg_catalog\.)?format\s*\(/i.exec(rest);
  if (call) {
    const open = call.index + call[0].length - 1;
    const args = splitTopLevel(
      rest.slice(open + 1, closingParen(rest, open)),
    ).map(literalValue);
    if (args[0] !== null) {
      let next = 1;
      return args[0].replace(
        /%(?:(\d+)\$)?-?\d*([sIL%])/g,
        (_, position, type) => {
          if (type === "%") return "%";
          const index = position ? Number(position) : next;
          next = index + 1;
          const value = args[index];
          if (value === null || value === undefined) return " __dynamic__ ";
          return type === "L" ? `'${value.replace(/'/g, "''")}'` : value;
        },
      );
    }
  }
  return [...rest.matchAll(STRING_LITERAL)]
    .map((match) => match[1].replace(/''/g, "'"))
    .join(" ");
}

function sqlScan(text, columns) {
  const bare = sqlBareText(text, []);
  return [
    ...sqlFindings(text, bare, columns, true),
    ...typeReferenceFindings(bare),
  ];
}

function dynamicFindings(offset, body, columns) {
  const findings = [];
  for (const match of body.matchAll(DYNAMIC_SQL)) {
    const text = dynamicText(body.slice(match.index + match[0].length));
    if (text.trim() === "") continue;
    for (const finding of sqlScan(text, columns)) {
      findings.push({
        index: offset + match.index,
        kind: "dynamic-sql",
        table: finding.table,
      });
    }
  }
  return findings;
}

function catalogColumns(input) {
  if (!input) return null;
  const entries = input instanceof Map ? [...input] : Object.entries(input);
  return new Map(
    entries.map(([table, names]) => [
      String(table).toLowerCase(),
      new Set([...names].map((name) => String(name).toLowerCase())),
    ]),
  );
}

// options.columns: the catalog's column sets ({ table: [column, ...] }), so a
// bare column in a statement that names other tables resolves to the table
// that actually carries it. Without it, only this script's own knowledge of
// the retired tables is used, and an unknown relation is assumed to carry it.
export function scanText(relativePath, text, options = {}) {
  const sql = relativePath.endsWith(".sql");
  const columns = catalogColumns(options.columns);
  const code = blankComments(text, sql);
  const heads = sql ? routineHeads(code) : [];
  const bare = sql ? sqlBareText(code, heads) : literalBareText(code);
  const findings = [];
  for (const match of code.matchAll(FK_HINT)) {
    findings.push({ index: match.index, kind: "fk-hint", table: match[1] });
  }
  if (!sql) findings.push(...columnHintFindings(code));
  if (!sql) findings.push(...chainFindings(code));
  findings.push(...sqlFindings(code, bare, columns, sql));
  if (sql) {
    findings.push(...rowVariableFindings(bare, heads));
    findings.push(...typeReferenceFindings(bare));
  }
  const seen = new Set();
  return findings
    .map(({ index, kind, table }) => ({
      kind,
      line: lineOf(text, index),
      path: relativePath,
      table,
    }))
    .filter((finding) => {
      const key = `${finding.line}:${finding.kind}:${finding.table}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function isScanned(relativePath) {
  return (
    SCANNED_ROOTS.some((root) => relativePath.startsWith(root)) &&
    SCANNED_EXTENSIONS.has(path.extname(relativePath)) &&
    !EXCLUDED_PATHS.some((pattern) => pattern.test(relativePath))
  );
}

export function evaluate(
  findings,
  retirementList = RELEASE_12_RETIREMENT_LIST,
) {
  const used = new Set();
  const unallowed = findings.filter((finding) => {
    const entry = retirementList.find(
      (candidate) =>
        candidate.path === finding.path &&
        candidate.kinds.includes(finding.kind),
    );
    if (entry) used.add(entry.path);
    return !entry;
  });
  const stale = retirementList.filter((entry) => !used.has(entry.path));
  return { stale, unallowed };
}

function trackedFiles(root) {
  const result = spawnSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    shell: false,
  });
  if (result.status !== 0) {
    throw new Error(`git ls-files failed: ${result.error ?? result.stderr}`);
  }
  return result.stdout.split("\0").filter(Boolean);
}

export function scanRepository(root = repoRoot) {
  const findings = [];
  for (const relativePath of trackedFiles(root).filter(isScanned)) {
    const text = readFileSync(path.join(root, relativePath), "utf8");
    findings.push(...scanText(relativePath, text));
  }
  return findings;
}

function main() {
  const { stale, unallowed } = evaluate(scanRepository());
  for (const finding of unallowed) {
    console.error(
      `${finding.path}:${finding.line} ${finding.kind}: a live reference to a legacy ${finding.table} column`,
    );
  }
  for (const entry of stale) {
    console.error(
      `${entry.path}: on the Release 12 retirement list but no longer references a legacy column; remove the entry`,
    );
  }
  if (unallowed.length > 0 || stale.length > 0) {
    console.error(
      `wp5-column-references: ${unallowed.length} unallowed reference(s), ${stale.length} stale retirement entries`,
    );
    process.exit(1);
  }
  console.log(
    `wp5-column-references: no live reference outside migration history and the ${RELEASE_12_RETIREMENT_LIST.length}-entry Release 12 retirement list`,
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
