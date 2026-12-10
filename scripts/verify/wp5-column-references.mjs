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

const pinned = (kind, table, text) => Object.freeze({ kind, table, text });

export const RELEASE_12_RETIREMENT_LIST = Object.freeze([
  {
    path: "packages/api/src/auth/cleanup-demo-users.ts",
    references: [
      pinned(
        "chain",
        "missionaries",
        'supabase.from("missionaries").select("id").eq("profile_id", userId),',
      ),
      pinned(
        "chain",
        "donors",
        'supabase.from("donors").select("id").eq("profile_id", userId),',
      ),
      pinned(
        "chain",
        "profiles",
        'supabase.from("profiles").select("tenant_id").eq("id", userId),',
      ),
    ],
    reason:
      "Wave 2A's giving-history check keeps its legacy-column fallback so no login is deleted while any row still names it; the contract drop removes the columns and this fallback together.",
  },
  {
    path: "supabase/seed.sql",
    references: [
      pinned("sql-write", "profiles", "INSERT INTO public.profiles ("),
      pinned("sql-write", "profiles", "INSERT INTO public.profiles ("),
      pinned("sql-write", "missionaries", "INSERT INTO public.missionaries ("),
      pinned("sql-write", "missionaries", "INSERT INTO public.missionaries ("),
      pinned(
        "sql-write",
        "missionaries",
        "INSERT INTO public.missionaries (id, tenant_id, party_id, legal_entity_id, profile_id, mission_field, location, tagline, created_at, updated_at)",
      ),
      pinned("sql-write", "donors", "INSERT INTO public.donors ("),
      pinned(
        "sql-write",
        "donors",
        "INSERT INTO public.donors (id, tenant_id, party_id, profile_id, missionary_id, name, email, type, status, created_at, updated_at)",
      ),
    ],
    reason:
      "The local seed still fills the legacy columns beside the account links it seeds; it runs after the full migration chain, so the contract release removes these writes in the same change as the drop.",
  },
  {
    path: "packages/graphql/handler.ts",
    references: [
      pinned("chain", "missionaries", '.from("missionaries")'),
      pinned("chain", "missionaries", '.from("missionaries")'),
    ],
    reason:
      "The GraphQL handler still finds the worker by missionaries.profile_id in mySupporters and updateMissionary, which no application calls; the contract release removes or repoints both operations, and until then they answer empty or not found for a worker invited after WP5-Expand.",
  },
]);

const FK_HINT =
  /\b(donors_profile_id_fkey|missionaries_profile_id_fkey|profiles_tenant_id_fkey)\b/g;
const FK_COLUMN_HINT =
  /\b(profiles|donors|missionaries)!(profile_id|tenant_id)\b/g;
const ANY_FROM = /\.from\(\s*["'`]([A-Za-z_]\w*)["'`]\s*\)/g;
const ROW_COLUMN =
  /(?:\b(new|old)|\(\s*(new|old)\s*\))\s*\.\s*(profile_id|role|tenant_id)\b/gi;
const QUOTED_NAME = /"([a-z_][a-z0-9_$]*)"/g;
const CHAIN_REST = /[\w$.]*/y;
const IDENT = "[a-z_][a-z0-9_]*";
const NOT_ALIAS =
  "(?!(?:on|where|join|left|right|inner|outer|full|cross|natural|using|group|order|limit|offset|having|window|union|intersect|except|set|values|select|returning|for|lateral|and|or|when|then|into|from|loop)\\b)";
const ALIAS = `(?:\\s+(?:as\\s+)?${NOT_ALIAS}${IDENT})?`;
const NAMED_ITEM = new RegExp(
  `\\b(from|join|update|into|using)\\s+(?:only\\s+)?(?:(${IDENT})\\.)?(${IDENT})\\b(\\s*\\()?${ALIAS}((?:\\s*,\\s*${NOT_ALIAS}(?:${IDENT}\\.)?${IDENT}${ALIAS})*)`,
  "gi",
);
const LISTED_ITEM = new RegExp(`,\\s*(?:(${IDENT})\\.)?(${IDENT})`, "gi");
const WITH_WORD = /\bwith\s+(?:recursive\s+)?/gi;
const CTE_HEAD = new RegExp(
  `\\s*(${IDENT})\\s*(?:\\([^()]*\\))?\\s*as\\s+(?:not\\s+)?(?:materialized\\s+)?\\(`,
  "iy",
);
const LIST_COMMA = /\s*,/y;
const DERIVED_BEFORE = /(?:\b(?:from|join|lateral)|,)\s*$/i;
const DERIVED_ALIAS = new RegExp(
  `^\\s*(?:as\\s+)?${NOT_ALIAS}(${IDENT})\\b`,
  "i",
);
const CLAUSE_WORD =
  /(from|join|select|where|on|group|order|having|values|set|returning|using|union|intersect|except|limit|window|into)\b/iy;
const SELECT_WORD = /\bselect\b/gi;
const LIST_END =
  /\b(?:from|into|where|group|having|order|limit|offset|window|union|intersect|except|for)\b/gi;
const SELECT_MODIFIER = /^\s*(?:all\b|distinct\b(?:\s*on\s*\([^()]*\))?)/i;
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
const DECLARE_OR_BEGIN = /\b(declare|begin)\b/gi;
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
const DYNAMIC_SQL = /\bexecute\b(?!\s+(?:function|procedure|on)\b)/gi;
const COMPOSITE_FIELD = new RegExp(
  `\\)\\s*\\.\\s*(${BARE_COLUMNS.join("|")})\\b`,
  "gi",
);
const UNRESOLVED_COMPOSITE = Object.freeze({
  profile_id: ["donors", "missionaries"],
  role: ["profiles"],
});
const CONSTANT_TOKEN =
  /\s+|[ex]?'(?:[^']|'')*'|\$([a-z_][a-z0-9_]*)?\$[\s\S]*?\$\1\$|\|\||[(),]|::\s*[a-z_][\w.]*(?:\s*\[\])?|\d+(?:\.\d+)?|(?:null|true|false)\b|(?:pg_catalog\.)?(?:format|quote_ident|quote_literal|quote_nullable|concat|concat_ws)\s*(?=\()/iy;
const EXPRESSION_END = /;|\b(?:into|using|loop)\b/iy;
const DOLLAR_QUOTE = /\$([a-z_][a-z0-9_]*)?\$/iy;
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
  `\\b(?:from|join|update|into)\\s+(public\\.)?(${TABLES})\\b(?:\\s+(?:as\\s+)?(?!on\\b|where\\b|set\\b|using\\b|join\\b|left\\b|inner\\b|group\\b|order\\b|limit\\b|values\\b|select\\b)([a-z_][a-z0-9_]*))?`,
  "gi",
);

function columnPattern(table) {
  return new RegExp(`\\b(${LEGACY_COLUMNS[table].join("|")})\\b`);
}

function lineFinder(text) {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) {
    starts.push(i + 1);
  }
  return (index) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= index) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
}

export function dequoteIdentifiers(text) {
  const parts = [];
  let last = 0;
  let pad = 0;
  let chainFrom = 0;
  const flush = () => {
    CHAIN_REST.lastIndex = chainFrom;
    const end = chainFrom + CHAIN_REST.exec(text)[0].length;
    parts.push(text.slice(last, end), " ".repeat(pad));
    last = end;
    pad = 0;
    return end;
  };
  for (const match of text.matchAll(QUOTED_NAME)) {
    if (pad > 0) {
      CHAIN_REST.lastIndex = chainFrom;
      const reach = chainFrom + CHAIN_REST.exec(text)[0].length;
      if (reach < match.index) flush();
    }
    parts.push(text.slice(last, match.index), match[1]);
    last = match.index + match[0].length;
    chainFrom = last;
    pad += 2;
  }
  if (pad > 0) flush();
  parts.push(text.slice(last));
  return parts.join("");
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
      const conflict = /^update$/i.test(match[1])
        ? null
        : /\bon\s+conflict\s*\(/i.exec(rest);
      if (conflict) {
        const open =
          match.index +
          match[0].length +
          conflict.index +
          conflict[0].length -
          1;
        const target = columnPattern(table).exec(
          body.slice(open + 1, closingParen(body, open)),
        );
        if (target) {
          findings.push({
            index: offset + open + 1 + target.index,
            kind: "sql-column",
            table,
          });
        }
      }
    }
    writes.push({ start: offset, end: offset + body.length, written });
    if (sql) findings.push(...dynamicFindings(offset, body, columns));
    const parsed = blankStrings(body);
    const ctes = cteRelations(parsed, columns);
    const qualifiers = new Map();
    for (const match of body.matchAll(SQL_ALIAS)) {
      const table = match[2].toLowerCase();
      const relation =
        (!match[1] && ctes.get(table)) || tableRelation(table, columns);
      qualifiers.set(table, relation);
      if (match[3]) qualifiers.set(match[3].toLowerCase(), relation);
    }
    for (const derived of derivedTables(parsed, queryScopes(parsed))) {
      qualifiers.set(
        derived.alias,
        projectionRelation(parsed, derived, columns, ctes, 0),
      );
    }
    for (const [name, relation] of qualifiers) {
      const qualified = new RegExp(
        `\\b${name}\\.(${BARE_COLUMNS.join("|")})\\b`,
        "gi",
      );
      for (const match of body.matchAll(qualified)) {
        const table = relation.legacy(match[1].toLowerCase());
        if (table) {
          findings.push({
            index: offset + match.index,
            kind: "sql-column",
            table,
          });
        }
      }
    }
  }
  let at = 0;
  for (const { offset, body } of sqlStatements(bareText)) {
    while (at < writes.length - 1 && writes[at].end < offset) at += 1;
    const write = writes[at];
    const written =
      write && offset >= write.start && offset <= write.end
        ? write.written
        : new Set();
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
  const lineOf = lineFinder(text);
  return [...dequoteIdentifiers(blankComments(text, true)).matchAll(ROW_COLUMN)]
    .filter((match) => columns.includes(match[3].toLowerCase()))
    .map((match) => ({
      kind: "trigger-row",
      line: lineOf(match.index),
      table,
    }));
}

function isLegacyTable(name) {
  return Object.hasOwn(LEGACY_COLUMNS, name);
}

function blankStrings(text) {
  return text.replace(/'(?:[^']|'')*'/g, blank);
}

function blankRanges(text, ranges) {
  const parts = [];
  let last = 0;
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (end <= last) continue;
    const from = Math.max(start, last);
    parts.push(text.slice(last, from), blank(text.slice(from, end)));
    last = end;
  }
  parts.push(text.slice(last));
  return parts.join("");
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

function blankWriteTargets(text) {
  const ranges = [];
  for (const match of text.matchAll(INSERT_LIST)) {
    const open = match.index + match[0].length - 1;
    ranges.push([open + 1, closingParen(text, open)]);
  }
  for (const match of text.matchAll(UPDATE_SET)) {
    const start = match.index + match[0].length;
    const clause = text.slice(start, setClauseEnd(text, start));
    for (const target of clause.matchAll(SET_TARGET)) {
      const at = start + target.index + target[1].length + target[2].length;
      ranges.push([at, at + target[3].length]);
    }
  }
  return blankRanges(text, ranges);
}

function sqlBareText(code, heads) {
  return blankWriteTargets(
    blankRanges(
      blankStrings(code),
      heads.map((head) => [head.start, head.end]),
    ),
  );
}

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
    out += `;${blankStrings(dequoteIdentifiers(content.slice(0, j - i - 1)))}`;
    if (j < code.length) out += ";";
    i = j + 1;
  }
  return blankWriteTargets(out.slice(0, code.length));
}

function namedItems(statement) {
  const items = [];
  for (const match of statement.matchAll(NAMED_ITEM)) {
    const keyword = match[1].toLowerCase();
    const qualified = match[2] !== undefined;
    const name = match[3].toLowerCase();
    const before = statement.slice(Math.max(0, match.index - 12), match.index);
    if (keyword === "into" && !/\b(?:insert|merge)\s+$/i.test(before)) continue;
    if (keyword === "from" && /\bdistinct\s+$/i.test(before)) continue;
    if (NOT_A_RELATION.has(name)) continue;
    if (match[4] && keyword !== "into") {
      items.push({ index: match.index, name: `${name}()`, qualified });
      continue;
    }
    items.push({ index: match.index, name, qualified });
    for (const listed of (match[5] ?? "").matchAll(LISTED_ITEM)) {
      items.push({
        index: match.index,
        name: listed[2].toLowerCase(),
        qualified: listed[1] !== undefined,
      });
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

function tableRelation(name, columns) {
  return {
    legacy: (column) =>
      isLegacyTable(name) && LEGACY_COLUMNS[name].includes(column)
        ? name
        : null,
    owns: (column) => owns(columns, name, column),
  };
}

function cteRelations(statement, columns) {
  const bodies = new Map();
  for (const head of statement.matchAll(WITH_WORD)) {
    let at = head.index + head[0].length;
    for (;;) {
      CTE_HEAD.lastIndex = at;
      const cte = CTE_HEAD.exec(statement);
      if (!cte) break;
      const start = cte.index + cte[0].length - 1;
      const end = closingParen(statement, start);
      bodies.set(cte[1].toLowerCase(), { end, start });
      LIST_COMMA.lastIndex = end + 1;
      if (!LIST_COMMA.test(statement)) break;
      at = LIST_COMMA.lastIndex;
    }
  }
  const relations = new Map();
  for (const [name, body] of bodies) {
    relations.set(
      name,
      projectionRelation(statement, body, columns, relations, 0),
    );
  }
  return relations;
}

function inFromList(statement, index) {
  let depth = 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    const char = statement[i];
    if (char === ")") depth += 1;
    else if (char === "(") {
      if (depth === 0) return false;
      depth -= 1;
    } else if (
      depth === 0 &&
      /[a-z]/i.test(char) &&
      !/[\w$]/.test(statement[i - 1] ?? "")
    ) {
      CLAUSE_WORD.lastIndex = i;
      const word = CLAUSE_WORD.exec(statement)?.[1].toLowerCase();
      if (word) return word === "from" || word === "join";
    }
  }
  return false;
}

function derivedTables(statement, scopes) {
  const derived = [];
  for (const scope of scopes) {
    const before = statement.slice(Math.max(0, scope.start - 16), scope.start);
    if (!DERIVED_BEFORE.test(before)) continue;
    if (before.trimEnd().endsWith(",") && !inFromList(statement, scope.start)) {
      continue;
    }
    const alias = DERIVED_ALIAS.exec(
      statement.slice(scope.end + 1, scope.end + 80),
    )?.[1];
    if (alias) derived.push({ ...scope, alias: alias.toLowerCase() });
  }
  return derived;
}

function topLevel(text, pattern) {
  const depths = [];
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    depths.push(depth);
    if (text[i] === ")") depth -= 1;
  }
  return [...text.matchAll(pattern)].filter(
    (match) => depths[match.index] === 0,
  );
}

function selectBranches(body) {
  const starts = topLevel(body, SELECT_WORD).map((match) => match.index);
  return starts.map((start, position) => {
    const branch = body.slice(start + 6, starts[position + 1] ?? body.length);
    const end = topLevel(branch, LIST_END)[0]?.index ?? branch.length;
    const list = branch.slice(0, end).replace(SELECT_MODIFIER, "");
    return { from: branch.slice(end), items: splitTopLevel(list) };
  });
}

function projectionRelation(statement, body, columns, ctes, depth) {
  const branches = selectBranches(statement.slice(body.start + 1, body.end));
  const resolve = (name, qualified, column) => {
    const cte = !qualified && depth < 3 ? ctes.get(name) : undefined;
    const relation = cte ?? tableRelation(name, columns);
    return { legacy: relation.legacy(column), owned: relation.owns(column) };
  };
  const lookup = (column) => {
    if (branches.length === 0) return { legacy: null, owned: undefined };
    let unknown = false;
    for (const { from, items } of branches) {
      const sources = namedItems(from);
      for (const raw of items) {
        const item = raw.trim().toLowerCase();
        const star = new RegExp(`^(?:(${IDENT})\\.)?\\*$`).exec(item);
        if (!star) {
          const name =
            new RegExp(`\\bas\\s+(${IDENT})$`).exec(item)?.[1] ??
            new RegExp(`^(?:${IDENT}\\.)*(${IDENT})$`).exec(item)?.[1];
          if (name === column) return { legacy: null, owned: true };
          continue;
        }
        const bound = star[1]
          ? (boundTables(star[1], from) ?? []).map((name) => ({
              name,
              qualified: true,
            }))
          : sources;
        for (const source of bound) {
          const found = resolve(source.name, source.qualified, column);
          if (found.owned === true) return found;
          if (found.owned === undefined) unknown = true;
        }
        if (bound.length === 0) unknown = true;
      }
    }
    return { legacy: null, owned: unknown ? undefined : false };
  };
  return {
    legacy: (column) => lookup(column).legacy,
    owns: (column) => lookup(column).owned,
  };
}

function bareFindings(offset, statement, written, columns) {
  const scopes = queryScopes(statement);
  const ctes = cteRelations(statement, columns);
  const relations = new Map();
  const add = (scope, relation) =>
    relations.set(scope, [...(relations.get(scope) ?? []), relation]);
  for (const item of namedItems(statement)) {
    add(
      scopeChain(scopes, item.index)[0],
      (!item.qualified && ctes.get(item.name)) ||
        tableRelation(item.name, columns),
    );
  }
  for (const derived of derivedTables(statement, scopes)) {
    add(
      scopeChain(scopes, derived.start)[0],
      projectionRelation(statement, derived, columns, ctes, 0),
    );
  }
  if (relations.size === 0) return [];
  const findings = [];
  for (const match of statement.matchAll(BARE_COLUMN)) {
    const column = match[1].toLowerCase();
    for (const scope of scopeChain(scopes, match.index)) {
      const present = relations.get(scope) ?? [];
      const owners = present.filter(
        (relation) => relation.owns(column) === true,
      );
      if (owners.length > 0) {
        const tables = owners.map((relation) => relation.legacy(column));
        for (const table of new Set(tables)) {
          if (table && !written.has(table)) {
            findings.push({
              index: offset + match.index,
              kind: "sql-column",
              table,
            });
          }
        }
        break;
      }
      if (present.some((relation) => relation.owns(column) === undefined)) {
        break;
      }
    }
  }
  return findings;
}

function statementAt(statements, index) {
  let low = 0;
  let high = statements.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const { offset, body } = statements[middle];
    if (index < offset) high = middle - 1;
    else if (index > offset + body.length) low = middle + 1;
    else return body;
  }
  return "";
}

function declareSections(bare) {
  const sections = [];
  let open = -1;
  for (const match of bare.matchAll(DECLARE_OR_BEGIN)) {
    const word = match[1].toLowerCase();
    if (word === "declare" && open < 0) open = match.index + match[0].length;
    if (word === "begin" && open >= 0) {
      sections.push(bare.slice(open, match.index));
      open = -1;
    }
  }
  return sections;
}

function wholeRowTables(statement) {
  const tables = new Set();
  const ctes = cteRelations(statement, null);
  const legacy = namedItems(statement)
    .filter((item) => item.qualified || !ctes.has(item.name))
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

function rowVariables(bare, heads, statements) {
  const rows = new Map();
  const add = (name, table) => {
    const key = name.toLowerCase();
    rows.set(key, new Set([...(rows.get(key) ?? []), table]));
  };
  for (const head of heads) {
    for (const [name, table] of head.rows) add(name, table);
  }
  for (const section of declareSections(bare)) {
    for (const declared of section.matchAll(DECLARED_ROW)) {
      add(declared[1], declared[2].toLowerCase());
    }
  }
  for (const { body } of statements) {
    const legacy = wholeRowTables(body);
    if (legacy.length === 0) continue;
    for (const target of body.matchAll(RECORD_TARGET)) {
      const before = body.slice(Math.max(0, target.index - 12), target.index);
      if (target[1] && /\b(?:insert|merge)\s+$/i.test(before)) continue;
      for (const table of legacy) add(target[1] ?? target[2], table);
    }
  }
  return rows;
}

function rowVariableFindings(bare, rows, statements) {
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

function openingParen(text, close) {
  let depth = 0;
  for (let i = close; i >= 0; i -= 1) {
    if (text[i] === ")") depth += 1;
    if (text[i] === "(" && --depth === 0) return i;
  }
  return -1;
}

function boundTables(name, statement) {
  const escaped = name.replace(/\$/g, "\\$");
  const bound = new RegExp(
    `\\b(?:from|join)\\s+(?:only\\s+)?(?:${IDENT}\\.)?(${IDENT})\\s+(?:as\\s+)?${escaped}\\b`,
    "i",
  ).exec(statement);
  if (bound) return [bound[1].toLowerCase()];
  const named = new RegExp(
    `\\b(?:from|join)\\s+(?:only\\s+)?(?:${IDENT}\\.)?${escaped}\\b`,
    "i",
  ).test(statement);
  return named ? [name] : null;
}

function compositeSource(inner, statement, rows) {
  if (new RegExp(`^${IDENT}$`).test(inner)) {
    return rows.has(inner)
      ? [...rows.get(inner)]
      : boundTables(inner, statement);
  }
  const field = new RegExp(`^${IDENT}\\.(${IDENT})$`).exec(inner)?.[1];
  if (!field) return null;
  const source = new RegExp(`\\b(${IDENT})\\s+as\\s+${field}\\b`, "i").exec(
    statement,
  )?.[1];
  return source ? boundTables(source.toLowerCase(), statement) : null;
}

function compositeFindings(bare, rows, statements) {
  const findings = [];
  for (const match of bare.matchAll(COMPOSITE_FIELD)) {
    const column = match[1].toLowerCase();
    const open = openingParen(bare, match.index);
    const inner = bare
      .slice(open + 1, match.index)
      .trim()
      .toLowerCase();
    if (open < 0 || /^(?:new|old)$/.test(inner)) continue;
    const tables =
      compositeSource(inner, statementAt(statements, match.index), rows) ??
      UNRESOLVED_COMPOSITE[column] ??
      [];
    for (const table of new Set(tables)) {
      if (isLegacyTable(table) && LEGACY_COLUMNS[table].includes(column)) {
        findings.push({ index: match.index, kind: "composite-field", table });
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

export function scanText(relativePath, text, options = {}) {
  const sql = relativePath.endsWith(".sql");
  const columns = catalogColumns(options.columns);
  const comments = blankComments(text, sql);
  const code = sql ? dequoteIdentifiers(comments) : comments;
  const heads = sql ? routineHeads(code) : [];
  const bare = sql ? sqlBareText(code, heads) : literalBareText(code);
  const statements = sqlStatements(bare);
  const rows = sql ? rowVariables(bare, heads, statements) : new Map();
  const findings = [];
  for (const match of code.matchAll(FK_HINT)) {
    findings.push({ index: match.index, kind: "fk-hint", table: match[1] });
  }
  if (!sql) findings.push(...columnHintFindings(code));
  if (!sql) findings.push(...chainFindings(code));
  findings.push(
    ...sqlFindings(sql ? code : dequoteIdentifiers(code), bare, columns, sql),
  );
  findings.push(...compositeFindings(bare, rows, statements));
  if (sql) {
    findings.push(...rowVariableFindings(bare, rows, statements));
    findings.push(...typeReferenceFindings(bare));
  }
  const seen = new Set();
  const lines = text.split("\n");
  const lineOf = lineFinder(text);
  return findings
    .sort((a, b) => a.index - b.index)
    .map(({ index, kind, table }) => {
      const line = lineOf(index);
      return {
        kind,
        line,
        path: relativePath,
        table,
        text: lines[line - 1].trim(),
      };
    })
    .filter((finding) => {
      const key = `${finding.line}:${finding.kind}:${finding.table}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function expressionEnd(code, start) {
  let depth = 0;
  let i = start;
  while (i < code.length) {
    const char = code[i];
    if (char === "'") {
      i += 1;
      while (i < code.length && !(code[i] === "'" && code[i + 1] !== "'")) {
        i += code[i] === "'" ? 2 : 1;
      }
      i += 1;
      continue;
    }
    DOLLAR_QUOTE.lastIndex = i;
    const dollar = char === "$" ? DOLLAR_QUOTE.exec(code) : null;
    if (dollar) {
      const close = code.indexOf(dollar[0], i + dollar[0].length);
      i = close < 0 ? code.length : close + dollar[0].length;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    EXPRESSION_END.lastIndex = i;
    if (
      depth === 0 &&
      !/[\w$]/.test(code[i - 1] ?? "") &&
      EXPRESSION_END.test(code)
    ) {
      return i;
    }
    i += 1;
  }
  return code.length;
}

function isConstantSql(expression) {
  let i = 0;
  while (i < expression.length) {
    CONSTANT_TOKEN.lastIndex = i;
    const token = CONSTANT_TOKEN.exec(expression);
    if (!token || token[0].length === 0) return false;
    i += token[0].length;
  }
  return true;
}

export function dynamicSqlSites(text) {
  const code = blankComments(text, true);
  const lineOf = lineFinder(text);
  return [...blankStrings(code).matchAll(DYNAMIC_SQL)].map((match) => {
    const start = match.index + match[0].length;
    return {
      constant: isConstantSql(code.slice(start, expressionEnd(code, start))),
      line: lineOf(match.index),
    };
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
  const open = retirementList.flatMap((entry) =>
    entry.references.map((reference) => ({ ...reference, path: entry.path })),
  );
  const used = new Set();
  const unallowed = findings.filter((finding) => {
    const reference = open.find(
      (candidate) =>
        !used.has(candidate) &&
        candidate.path === finding.path &&
        candidate.kind === finding.kind &&
        candidate.table === finding.table &&
        candidate.text === finding.text,
    );
    if (reference) used.add(reference);
    return !reference;
  });
  const stale = open.filter((reference) => !used.has(reference));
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

function namingFiles(root) {
  const result = spawnSync(
    "git",
    [
      "grep",
      "-l",
      "-z",
      "-i",
      "-E",
      BARE_COLUMNS.join("|"),
      "--",
      ...SCANNED_ROOTS,
    ],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      shell: false,
    },
  );
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`git grep failed: ${result.error ?? result.stderr}`);
  }
  return new Set(result.stdout.split("\0").filter(Boolean));
}

export function scanRepository(root = repoRoot) {
  const findings = [];
  const naming = namingFiles(root);
  for (const relativePath of trackedFiles(root).filter(isScanned)) {
    if (!relativePath.endsWith(".sql") && !naming.has(relativePath)) continue;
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
  for (const reference of stale) {
    console.error(
      `${reference.path}: the Release 12 retirement list pins a ${reference.kind} reference to ${reference.table} that is no longer there; remove it from the entry: ${reference.text}`,
    );
  }
  if (unallowed.length > 0 || stale.length > 0) {
    console.error(
      `wp5-column-references: ${unallowed.length} unallowed reference(s), ${stale.length} stale pinned reference(s)`,
    );
    process.exit(1);
  }
  console.log(
    `wp5-column-references: no live reference outside migration history and the ${RELEASE_12_RETIREMENT_LIST.flatMap((entry) => entry.references).length} references the Release 12 retirement list pins`,
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
