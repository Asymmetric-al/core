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

const pinned = (kind, table, text, uses) =>
  Object.freeze({ kind, table, text, uses: Object.freeze(uses) });

export const RELEASE_12_RETIREMENT_LIST = Object.freeze([
  {
    path: "packages/api/src/auth/cleanup-demo-users.ts",
    references: [
      pinned(
        "chain",
        "missionaries",
        'supabase.from("missionaries").select("id").eq("profile_id", userId),',
        ["eq:profile_id"],
      ),
      pinned(
        "chain",
        "donors",
        'supabase.from("donors").select("id").eq("profile_id", userId),',
        ["eq:profile_id"],
      ),
      pinned(
        "chain",
        "profiles",
        'supabase.from("profiles").select("tenant_id").eq("id", userId),',
        ["select:tenant_id"],
      ),
    ],
    reason:
      "Wave 2A's giving-history check keeps its legacy-column fallback so no login is deleted while any row still names it; the contract drop removes the columns and this fallback together.",
  },
  {
    path: "supabase/seed.sql",
    references: [
      pinned("sql-write", "profiles", "INSERT INTO public.profiles (", [
        "role",
        "tenant_id",
      ]),
      pinned("sql-write", "profiles", "INSERT INTO public.profiles (", [
        "role",
        "tenant_id",
      ]),
      pinned("sql-write", "missionaries", "INSERT INTO public.missionaries (", [
        "profile_id",
      ]),
      pinned("sql-write", "missionaries", "INSERT INTO public.missionaries (", [
        "profile_id",
      ]),
      pinned(
        "sql-write",
        "missionaries",
        "INSERT INTO public.missionaries (id, tenant_id, party_id, legal_entity_id, profile_id, mission_field, location, tagline, created_at, updated_at)",
        ["profile_id"],
      ),
      pinned("sql-write", "donors", "INSERT INTO public.donors (", [
        "profile_id",
      ]),
      pinned(
        "sql-write",
        "donors",
        "INSERT INTO public.donors (id, tenant_id, party_id, profile_id, missionary_id, name, email, type, status, created_at, updated_at)",
        ["profile_id"],
      ),
    ],
    reason:
      "The local seed still fills the legacy columns beside the account links it seeds; it runs after the full migration chain, so the contract release removes these writes in the same change as the drop.",
  },
  {
    path: "packages/graphql/handler.ts",
    references: [
      pinned("chain", "missionaries", '.from("missionaries")', [
        "eq:profile_id",
      ]),
      pinned("chain", "missionaries", '.from("missionaries")', [
        "eq:profile_id",
      ]),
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
const CHAIN_LITERAL = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`/g;
const CHAIN_METHOD = /^\s*\??\.\s*([A-Za-z_$][\w$]*)/;
const IDENT = "[a-z_][a-z0-9_]*";
const NOT_ALIAS =
  "(?!(?:on|where|join|left|right|inner|outer|full|cross|natural|using|group|order|limit|offset|having|window|union|intersect|except|set|values|select|returning|for|lateral|and|or|when|then|into|from|loop)\\b)";
const ALIAS = `(?:\\s+(?:as\\s+)?${NOT_ALIAS}${IDENT})?`;
const RELATION = `(only\\s*\\(\\s*${IDENT}(?:\\s*\\.\\s*${IDENT})?\\s*\\)|(?:only\\s+)?${IDENT}(?:\\s*\\.\\s*${IDENT})?\\b(?:\\s*\\*)?)`;
const RELATION_NAME = new RegExp(
  `\\b(?:(${IDENT})\\s*\\.\\s*)?(${IDENT})\\s*\\)?(?:\\s*\\*)?$`,
  "i",
);
const NAMED_ITEM = new RegExp(
  `\\b(from|join|update|into|using)\\s+${RELATION}(\\s*\\()?${ALIAS}((?:\\s*,\\s*${NOT_ALIAS}${RELATION}${ALIAS})*)`,
  "gi",
);
const LISTED_ITEM = new RegExp(`,\\s*${RELATION}`, "gi");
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
const EXPRESSION_KEYWORD_END = /\b(?:into|using|loop)\b/iy;
const SQL_SPACE = /\s*/y;
const SQL_PLAIN_STRING = /'((?:[^']|'')*)'/y;
const SQL_ESCAPE_STRING = /e'((?:[^'\\]|''|\\[\s\S])*)'/iy;
const SQL_STRING_BREAK = /[^\S\n]*\n\s*(?=e?')/iy;
const SQL_DOLLAR_STRING = /\$([a-z_][a-z0-9_]*)?\$([\s\S]*?)\$\1\$/iy;
const SQL_NUMBER = /\d+(?:\.\d+)?(?![\w.])/y;
const SQL_WORD_CONSTANT = /(null|true|false)\b/iy;
const SQL_CAST =
  /::\s*[a-z_][\w.]*(?:\s+varying)?(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?(?:\s*\[\s*\])*/iy;
const SQL_CALL =
  /(?:pg_catalog\s*\.\s*)?(format|quote_ident|quote_literal|quote_nullable|concat_ws|concat)\s*\(/iy;
const SQL_CONCAT = /\|\|/y;
const SQL_OPEN = /\(/y;
const SQL_CLOSE = /\)/y;
const SQL_COMMA = /,/y;
const FORMAT_SPEC = /%(?:(\d+)\$)?(-?)(\*(?:\d+\$)?|\d*)([sIL%])|%/g;
const SQL_ESCAPES = Object.freeze({
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
});
const DYNAMIC_PART = " __dynamic__ ";
const FROM_TABLE = new RegExp(
  `\\.from\\(\\s*["'\`](${TABLES})["'\`]\\s*\\)`,
  "g",
);
const WRITE_HEAD = new RegExp(
  `\\b(insert\\s+into|update)\\s+(?!set\\b)${RELATION}(?:\\s+(?:as\\s+)?${NOT_ALIAS}${IDENT})?(\\s*\\(\\s*(?:select|with|values)\\b|\\s*\\(|\\s+set\\b)?`,
  "gi",
);
const INSERT_WORD = /\binsert\s+into\b/gi;
const CONFLICT_TARGET = /\bon\s+conflict\s*\(/gi;
const DO_UPDATE_SET = /\bdo\s+update\s+set\b/gi;
const SET_TARGET = new RegExp(`^(\\s*)(${IDENT})(?=\\s*=(?![=>]))`, "i");
const SQL_ALIAS = new RegExp(
  `\\b(?:from|join|update|into|using)\\s+${RELATION}(?:\\s+(?:as\\s+)?${NOT_ALIAS}(${IDENT}))?`,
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
  const literals = chain.match(CHAIN_LITERAL) ?? [];
  const keyed = new RegExp(
    `[{,]\\s*["']?(${LEGACY_COLUMNS[table].join("|")})["']?\\s*:`,
  );
  return literals.some((literal) => column.test(literal)) || keyed.test(chain);
}

function chainCalls(chain) {
  const calls = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < chain.length; i += 1) {
    const char = chain[i];
    if (char === "'" || char === '"' || char === "`") {
      let j = i + 1;
      while (j < chain.length && chain[j] !== char) {
        if (chain[j] === "\\") j += 1;
        j += 1;
      }
      i = j;
      continue;
    }
    if ("([{".includes(char)) depth += 1;
    if (")]}".includes(char)) depth -= 1;
    if (depth === 0 && char === "." && i > start) {
      calls.push(chain.slice(start, i));
      start = i;
    }
  }
  calls.push(chain.slice(start));
  return calls;
}

function chainUses(chain, table) {
  const names = LEGACY_COLUMNS[table].join("|");
  const column = new RegExp(`\\b(${names})\\b`, "g");
  const keyed = new RegExp(`[{,]\\s*["']?(${names})["']?\\s*:`, "g");
  const uses = [];
  for (const call of chainCalls(chain)) {
    const method = CHAIN_METHOD.exec(call)?.[1] ?? "";
    const found = new Set();
    for (const literal of call.match(CHAIN_LITERAL) ?? []) {
      for (const match of literal.matchAll(column)) found.add(match[1]);
    }
    for (const match of call.matchAll(keyed)) found.add(match[1]);
    for (const name of found) uses.push(`${method}:${name}`);
  }
  return uses;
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
      findings.push({
        index: match.index,
        kind: "chain",
        table: match[1],
        uses: chainUses(chain, match[1]),
      });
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
        findings.push({
          index: match.index,
          kind: "chain",
          table: root.table,
          uses: chainUses(chain, root.table),
        });
      }
    }
  }
  return findings;
}

function sqlStatements(text, bounds = text) {
  const statements = [];
  let start = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (i === text.length || bounds[i] === ";") {
      statements.push({ offset: start, body: text.slice(start, i) });
      start = i + 1;
    }
  }
  return statements;
}

function relationName(text) {
  const [, schema, name] = RELATION_NAME.exec(text);
  return { name: name.toLowerCase(), schema: schema?.toLowerCase() ?? null };
}

function retiredTable(relation) {
  return isLegacyTable(relation.name) &&
    (relation.schema === null || relation.schema === "public")
    ? relation.name
    : null;
}

function retiredUse(table) {
  return new RegExp(
    `(?<![\\w$"])(${LEGACY_COLUMNS[table].join("|")})(?![\\w$"])`,
    "gi",
  );
}

function setTargets(text, start, end) {
  const targets = [];
  let at = start;
  for (const part of splitTopLevel(text.slice(start, end))) {
    const target = SET_TARGET.exec(part);
    if (target) {
      const from = at + target[1].length;
      targets.push([from, from + target[2].length]);
    }
    at += part.length + 1;
  }
  return targets;
}

function writeHeads(parsed) {
  const writes = [];
  for (const { offset, body } of sqlStatements(parsed)) {
    const inserts = new Map();
    const read = (write, start, end) => {
      write.checked.push([offset + start, offset + end]);
      for (const [from, to] of setTargets(body, start, end)) {
        write.targets.push([offset + from, offset + to]);
      }
    };
    for (const match of body.matchAll(WRITE_HEAD)) {
      const insert = /^insert/i.test(match[1]);
      const tail = match[3] ?? "";
      if (!insert && !/set$/i.test(tail)) continue;
      const end = match.index + match[0].length;
      const write = {
        at: offset + match.index,
        checked: [],
        conflict: null,
        statement: offset,
        table: retiredTable(relationName(match[2])),
        targets: [],
      };
      if (!insert) read(write, end, setClauseEnd(body, end));
      if (insert && tail.endsWith("(")) {
        const list = [offset + end, offset + closingParen(body, end - 1)];
        write.checked.push(list);
        write.targets.push(list);
      }
      if (insert) inserts.set(match.index, write);
      writes.push(write);
    }
    if (inserts.size === 0) continue;
    const words = [...body.matchAll(INSERT_WORD)].map((word) => word.index);
    const owner = (index) =>
      inserts.get(words.filter((word) => word < index).at(-1));
    for (const match of body.matchAll(CONFLICT_TARGET)) {
      const write = owner(match.index);
      if (!write) continue;
      const open = match.index + match[0].length - 1;
      write.conflict = [offset + open + 1, offset + closingParen(body, open)];
      write.targets.push(write.conflict);
    }
    for (const match of body.matchAll(DO_UPDATE_SET)) {
      const write = owner(match.index);
      if (!write) continue;
      const start = match.index + match[0].length;
      read(write, start, setClauseEnd(body, start));
    }
  }
  return writes;
}

function writeFindings(parsed, writes) {
  const findings = [];
  for (const write of writes) {
    if (!write.table) continue;
    const uses = new Set();
    for (const [start, end] of write.checked) {
      for (const use of parsed
        .slice(start, end)
        .matchAll(retiredUse(write.table))) {
        uses.add(use[1].toLowerCase());
      }
    }
    if (uses.size > 0) {
      findings.push({
        index: write.at,
        kind: "sql-write",
        table: write.table,
        uses: [...uses],
      });
    }
    if (write.conflict) {
      const [start, end] = write.conflict;
      const target = retiredUse(write.table).exec(parsed.slice(start, end));
      if (target) {
        findings.push({
          index: start + target.index,
          kind: "sql-column",
          table: write.table,
        });
      }
    }
  }
  return findings;
}

function sqlFindings(text, parsedText, writes, bareText, columns, sql) {
  const findings = writeFindings(parsedText, writes);
  if (sql) findings.push(...dynamicFindings(text, columns));
  for (const { offset, body } of sqlStatements(
    text,
    sql ? blankStrings(text) : text,
  )) {
    const parsed = blankStrings(body);
    const scopes = queryScopes(parsed);
    const ctes = cteRelations(parsed, columns, scopes);
    const qualifiers = new Map();
    const bind = (name, index, relation) =>
      qualifiers.set(name, [
        ...(qualifiers.get(name) ?? []),
        { relation, scope: scopeChain(scopes, index)[0] },
      ]);
    for (const match of body.matchAll(SQL_ALIAS)) {
      const named = relationName(match[1]);
      const table = retiredTable(named);
      if (!table) continue;
      const relation =
        (named.schema === null && ctes.get(table, match.index)) ||
        tableRelation(table, columns);
      bind(table, match.index, relation);
      if (match[2]) bind(match[2].toLowerCase(), match.index, relation);
    }
    for (const derived of derivedTables(parsed, scopes)) {
      bind(
        derived.alias,
        derived.start,
        projectionRelation(parsed, derived, columns, ctes, 0),
      );
    }
    for (const [name, bindings] of qualifiers) {
      const qualified = new RegExp(
        `\\b${name}\\.(${BARE_COLUMNS.join("|")})\\b`,
        "gi",
      );
      for (const match of body.matchAll(qualified)) {
        const chain = scopeChain(scopes, match.index);
        const tables = nearestBindings(bindings, chain).map(({ relation }) =>
          relation.legacy(match[1].toLowerCase()),
        );
        for (const table of new Set(tables)) {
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
  }
  const checked = new Map();
  for (const write of writes) {
    if (!write.table) continue;
    checked.set(write.statement, [
      ...(checked.get(write.statement) ?? []),
      write,
    ]);
  }
  for (const { offset, body } of sqlStatements(bareText)) {
    findings.push(
      ...bareFindings(offset, body, checked.get(offset) ?? [], columns),
    );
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

function sqlText(code, heads) {
  return blankRanges(
    blankStrings(code),
    heads.map((head) => [head.start, head.end]),
  );
}

function literalText(code) {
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
  return out.slice(0, code.length);
}

function namedItems(statement) {
  const items = [];
  for (const match of statement.matchAll(NAMED_ITEM)) {
    const keyword = match[1].toLowerCase();
    const relation = relationName(match[2]);
    const qualified = relation.schema !== null;
    const name = relation.name;
    const before = statement.slice(Math.max(0, match.index - 12), match.index);
    if (keyword === "into" && !/\b(?:insert|merge)\s+$/i.test(before)) continue;
    if (keyword === "from" && /\bdistinct\s+$/i.test(before)) continue;
    if (NOT_A_RELATION.has(name)) continue;
    if (match[3] && keyword !== "into") {
      items.push({ index: match.index, name: `${name}()`, qualified });
      continue;
    }
    items.push({ index: match.index, name, qualified });
    for (const listed of (match[4] ?? "").matchAll(LISTED_ITEM)) {
      const item = relationName(listed[1]);
      items.push({
        index: match.index,
        name: item.name,
        qualified: item.schema !== null,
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
  const legacy = (column) =>
    isLegacyTable(name) && LEGACY_COLUMNS[name].includes(column) ? name : null;
  const owned = (column) => owns(columns, name, column);
  return {
    legacy,
    owns: owned,
    resolve: (column) => ({ legacy: legacy(column), owned: owned(column) }),
  };
}

function inScope(scope, index) {
  return scope.start < index && index < scope.end;
}

function cteRelations(statement, columns, scopes = queryScopes(statement)) {
  const entries = [];
  const ctes = {
    get(name, index) {
      let best;
      for (const entry of entries) {
        if (entry.name !== name) continue;
        if (index === undefined) best = entry;
        else if (
          inScope(entry.scope, index) &&
          (!best || entry.scope.start >= best.scope.start)
        ) {
          best = entry;
        }
      }
      return best?.relation;
    },
    has: (name, index) => ctes.get(name, index) !== undefined,
  };
  for (const head of statement.matchAll(WITH_WORD)) {
    const scope = scopeChain(scopes, head.index)[0];
    let at = head.index + head[0].length;
    for (;;) {
      CTE_HEAD.lastIndex = at;
      const cte = CTE_HEAD.exec(statement);
      if (!cte) break;
      const start = cte.index + cte[0].length - 1;
      const end = closingParen(statement, start);
      entries.push({
        name: cte[1].toLowerCase(),
        relation: projectionRelation(
          statement,
          { end, start },
          columns,
          ctes,
          0,
        ),
        scope,
      });
      LIST_COMMA.lastIndex = end + 1;
      if (!LIST_COMMA.test(statement)) break;
      at = LIST_COMMA.lastIndex;
    }
  }
  return ctes;
}

function nearestBindings(bindings, chain) {
  for (const scope of chain) {
    const here = bindings.filter((binding) => binding.scope === scope);
    if (here.length > 0) return here;
  }
  return bindings;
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
    return {
      from: branch.slice(end),
      fromAt: start + 6 + end,
      items: splitTopLevel(list),
    };
  });
}

let projectionLookups = 0;

export function countProjectionLookups(run) {
  const before = projectionLookups;
  run();
  return projectionLookups - before;
}

function projectionRelation(statement, body, columns, ctes, depth) {
  const branches = selectBranches(statement.slice(body.start + 1, body.end));
  const resolve = (name, qualified, column, index) => {
    const cte = !qualified && depth < 3 ? ctes.get(name, index) : undefined;
    return (cte ?? tableRelation(name, columns)).resolve(column);
  };
  const lookup = (column) => {
    projectionLookups += 1;
    if (branches.length === 0) return { legacy: null, owned: undefined };
    let unknown = false;
    for (const { from, fromAt, items } of branches) {
      const at = body.start + 1 + fromAt;
      const sources = namedItems(from).map((source) => ({
        ...source,
        index: at + source.index,
      }));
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
              index: at,
              name,
              qualified: true,
            }))
          : sources;
        for (const source of bound) {
          const found = resolve(
            source.name,
            source.qualified,
            column,
            source.index,
          );
          if (found.owned === true) return found;
          if (found.owned === undefined) unknown = true;
        }
        if (bound.length === 0) unknown = true;
      }
    }
    return { legacy: null, owned: unknown ? undefined : false };
  };
  const answers = new Map();
  const pending = new Set();
  const answer = (column) => {
    if (answers.has(column)) return answers.get(column);
    if (pending.has(column)) return { legacy: null, owned: undefined };
    pending.add(column);
    const result = lookup(column);
    pending.delete(column);
    answers.set(column, result);
    return result;
  };
  return {
    legacy: (column) => answer(column).legacy,
    owns: (column) => answer(column).owned,
    resolve: answer,
  };
}

function bareFindings(offset, statement, writes, columns) {
  const checked = (table, index) =>
    writes.some(
      (write) =>
        write.table === table &&
        write.checked.some(([start, end]) => start <= index && index < end),
    );
  const scopes = queryScopes(statement);
  const ctes = cteRelations(statement, columns, scopes);
  const relations = new Map();
  const add = (scope, relation) =>
    relations.set(scope, [...(relations.get(scope) ?? []), relation]);
  for (const item of namedItems(statement)) {
    add(
      scopeChain(scopes, item.index)[0],
      (!item.qualified && ctes.get(item.name, item.index)) ||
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
          if (table && !checked(table, offset + match.index)) {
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
    .filter((item) => item.qualified || !ctes.has(item.name, item.index))
    .map((item) => item.name)
    .filter(isLegacyTable);
  if (WHOLE_ROW.test(statement)) for (const table of legacy) tables.add(table);
  for (const star of statement.matchAll(ROW_STAR)) {
    const alias = star[1].toLowerCase();
    if (isLegacyTable(alias)) tables.add(alias);
    const bound = new RegExp(
      `\\b(?:from|join)\\s+${RELATION}\\s+(?:as\\s+)?${alias}\\b`,
      "i",
    ).exec(statement);
    const name = bound && relationName(bound[1]).name;
    if (name && isLegacyTable(name)) tables.add(name);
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
      `\\b(?:from|join|update|into|using)\\s+${RELATION}\\s+(?:as\\s+)?${escaped}\\b`,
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
    `\\b(?:from|join)\\s+${RELATION}\\s+(?:as\\s+)?${escaped}\\b`,
    "i",
  ).exec(statement);
  if (bound) return [relationName(bound[1]).name];
  const named = new RegExp(
    `\\b(?:from|join)\\s+(?:only(?:\\s+|\\s*\\(\\s*))?(?:${IDENT}\\s*\\.\\s*)?${escaped}\\b`,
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

function quoteSqlLiteral(text) {
  return `'${text.replace(/'/g, "''")}'`;
}

function dynamicValue(parts) {
  return {
    constant: false,
    nulled: false,
    text: `${DYNAMIC_PART}${parts.join(" ")} `,
  };
}

function formatCall(args) {
  const [template, ...values] = args;
  if (!template || !template.constant || template.nulled) {
    return dynamicValue(args.map((arg) => arg.text));
  }
  let constant = true;
  let next = 0;
  const text = template.text.replace(
    FORMAT_SPEC,
    (spec, position, minus, width, type) => {
      if (type === undefined) {
        constant = false;
        return spec;
      }
      if (type === "%") return "%";
      if (width.startsWith("*")) {
        constant = false;
        return DYNAMIC_PART;
      }
      const index = position ? Number(position) - 1 : next;
      next = index + 1;
      const value = values[index];
      if (!value) {
        constant = false;
        return DYNAMIC_PART;
      }
      if (!value.constant || (value.nulled && type === "I")) constant = false;
      const quoted = type === "L" ? quoteSqlLiteral(value.text) : value.text;
      const unquoted = type === "L" ? "NULL" : "";
      const shown = value.nulled ? unquoted : quoted;
      const size = Number(width || 0);
      return minus ? shown.padEnd(size) : shown.padStart(size);
    },
  );
  return { constant, nulled: false, text };
}

function sqlCall(name, args) {
  if (name === "format") return formatCall(args);
  const constant = args.every((arg) => arg.constant);
  const kept = args.filter((arg) => !arg.nulled).map((arg) => arg.text);
  if (name === "concat")
    return { constant, nulled: false, text: kept.join("") };
  const [first] = args;
  if (!first) return dynamicValue([]);
  if (name === "concat_ws") {
    return {
      constant,
      nulled: first.nulled,
      text: args
        .slice(1)
        .filter((arg) => !arg.nulled)
        .map((arg) => arg.text)
        .join(first.text),
    };
  }
  if (args.length !== 1) return dynamicValue(args.map((arg) => arg.text));
  if (name === "quote_ident") return first;
  if (!first.nulled) return { ...first, text: quoteSqlLiteral(first.text) };
  if (name === "quote_nullable")
    return { ...first, nulled: false, text: "NULL" };
  return first;
}

function sqlExpression(source) {
  let at = 0;
  const read = (pattern) => {
    SQL_SPACE.lastIndex = at;
    SQL_SPACE.exec(source);
    pattern.lastIndex = SQL_SPACE.lastIndex;
    const match = pattern.exec(source);
    if (match) at = pattern.lastIndex;
    return match;
  };
  const known = (text) => ({ constant: true, nulled: false, text });
  const stringValue = () => {
    const plain = read(SQL_PLAIN_STRING);
    if (plain) return plain[1].replace(/''/g, "'");
    const escaped = read(SQL_ESCAPE_STRING);
    if (!escaped) return null;
    return escaped[1].replace(/''|\\([\s\S])/g, (pair, char) =>
      pair === "''" ? "'" : (SQL_ESCAPES[char] ?? char),
    );
  };
  const literal = () => {
    let text = stringValue();
    while (text !== null) {
      SQL_STRING_BREAK.lastIndex = at;
      if (!SQL_STRING_BREAK.test(source)) return text;
      at = SQL_STRING_BREAK.lastIndex;
      const next = stringValue();
      text = next === null ? null : text + next;
    }
    return null;
  };
  const atBoundary = (nested) => {
    SQL_SPACE.lastIndex = at;
    SQL_SPACE.exec(source);
    const next = SQL_SPACE.lastIndex;
    return (
      next >= source.length ||
      source.startsWith("||", next) ||
      (nested && (source[next] === "," || source[next] === ")"))
    );
  };
  const skip = (nested) => {
    const literals = [];
    let depth = 0;
    while (at < source.length) {
      const char = source[at];
      if (depth === 0 && source.startsWith("||", at)) break;
      if (depth === 0 && nested && (char === "," || char === ")")) break;
      const start = at;
      const text = literal() ?? read(SQL_DOLLAR_STRING)?.[2] ?? null;
      if (text !== null) {
        literals.push(text);
        continue;
      }
      at = start + 1;
      if (char === "(") depth += 1;
      if (char === ")") depth = Math.max(0, depth - 1);
    }
    return dynamicValue(literals);
  };
  let concatenation = null;
  const callValue = (name) => {
    const args = [];
    if (read(SQL_CLOSE)) return sqlCall(name, args);
    args.push(concatenation(true));
    while (read(SQL_COMMA)) args.push(concatenation(true));
    return read(SQL_CLOSE) ? sqlCall(name, args) : null;
  };
  const primary = () => {
    const text = literal();
    if (text !== null) return known(text);
    const dollar = read(SQL_DOLLAR_STRING);
    if (dollar) return known(dollar[2]);
    const number = read(SQL_NUMBER);
    if (number) return known(number[0]);
    const word = read(SQL_WORD_CONSTANT);
    if (word && word[1].toLowerCase() === "null") {
      return { constant: true, nulled: true, text: "" };
    }
    if (word) return known(word[1].toLowerCase());
    const call = read(SQL_CALL);
    if (call) return callValue(call[1].toLowerCase());
    if (!read(SQL_OPEN)) return null;
    const inner = concatenation(true);
    return read(SQL_CLOSE) ? inner : null;
  };
  const operand = (nested) => {
    const start = at;
    const result = primary();
    let cast = result && read(SQL_CAST);
    while (cast) cast = read(SQL_CAST);
    if (result && atBoundary(nested)) return result;
    at = start;
    return skip(nested);
  };
  concatenation = (nested) => {
    const parts = [operand(nested)];
    while (read(SQL_CONCAT)) parts.push(operand(nested));
    return {
      constant: parts.every((part) => part.constant),
      nulled: parts.some((part) => part.nulled),
      text: parts.map((part) => part.text).join(""),
    };
  };
  const result = concatenation(false);
  return { constant: result.constant && !result.nulled, text: result.text };
}

function executedSql(code, start) {
  return sqlExpression(code.slice(start, expressionEnd(code, start)));
}

function sqlScan(text, columns) {
  const code = dequoteIdentifiers(blankComments(text, true));
  const parsed = sqlText(code, []);
  const writes = writeHeads(parsed);
  const bare = blankRanges(
    parsed,
    writes.flatMap((write) => write.targets),
  );
  return [
    ...sqlFindings(code, parsed, writes, bare, columns, true),
    ...typeReferenceFindings(bare),
  ];
}

function executeSites(code) {
  return [...blankStrings(code).matchAll(DYNAMIC_SQL)].map((match) => ({
    index: match.index,
    ...executedSql(code, match.index + match[0].length),
  }));
}

function dynamicFindings(code, columns) {
  const findings = [];
  for (const site of executeSites(code)) {
    if (site.text.trim() === "") continue;
    for (const finding of sqlScan(site.text, columns)) {
      findings.push({
        index: site.index,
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
  const parsed = sql ? sqlText(code, heads) : literalText(code);
  const writes = writeHeads(parsed);
  const bare = blankRanges(
    parsed,
    writes.flatMap((write) => write.targets),
  );
  const statements = sqlStatements(bare);
  const rows = sql ? rowVariables(bare, heads, statements) : new Map();
  const findings = [];
  for (const match of code.matchAll(FK_HINT)) {
    findings.push({ index: match.index, kind: "fk-hint", table: match[1] });
  }
  if (!sql) findings.push(...columnHintFindings(code));
  if (!sql) findings.push(...chainFindings(code));
  findings.push(
    ...sqlFindings(
      sql ? code : dequoteIdentifiers(code),
      parsed,
      writes,
      bare,
      columns,
      sql,
    ),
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
    .map(({ index, kind, table, uses = [] }) => {
      const line = lineOf(index);
      return {
        kind,
        line,
        path: relativePath,
        table,
        text: lines[line - 1].trim(),
        uses,
      };
    })
    .filter((finding) => {
      const key = `${finding.line}:${finding.kind}:${finding.table}:${finding.uses.join(",")}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function stringEnd(code, i) {
  for (const pattern of [
    SQL_ESCAPE_STRING,
    SQL_PLAIN_STRING,
    SQL_DOLLAR_STRING,
  ]) {
    pattern.lastIndex = i;
    if (pattern.test(code)) return pattern.lastIndex;
  }
  return i;
}

function expressionEnd(code, start) {
  let depth = 0;
  let i = start;
  while (i < code.length) {
    const char = code[i];
    const after = stringEnd(code, i);
    if (after > i) {
      i = after;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    EXPRESSION_KEYWORD_END.lastIndex = i;
    const keyword =
      !/[\w$]/.test(code[i - 1] ?? "") && EXPRESSION_KEYWORD_END.test(code);
    if (depth === 0 && (char === ";" || keyword)) return i;
    i += 1;
  }
  return code.length;
}

export function dynamicSqlSites(text) {
  const lineOf = lineFinder(text);
  return executeSites(blankComments(text, true)).map((site) => ({
    constant: site.constant,
    line: lineOf(site.index),
  }));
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
  const usesOf = (item) => (item.uses ?? []).join("\n");
  const unallowed = findings.filter((finding) => {
    const reference = open.find(
      (candidate) =>
        !used.has(candidate) &&
        candidate.path === finding.path &&
        candidate.kind === finding.kind &&
        candidate.table === finding.table &&
        candidate.text === finding.text &&
        usesOf(candidate) === usesOf(finding),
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

function usesLabel(item) {
  const uses = item.uses ?? [];
  return uses.length > 0 ? ` (${uses.join(", ")})` : "";
}

function main() {
  const { stale, unallowed } = evaluate(scanRepository());
  for (const finding of unallowed) {
    console.error(
      `${finding.path}:${finding.line} ${finding.kind}: a live reference to a legacy ${finding.table} column${usesLabel(finding)}`,
    );
  }
  for (const reference of stale) {
    console.error(
      `${reference.path}: the Release 12 retirement list pins a ${reference.kind} reference to ${reference.table} that is no longer there; remove it from the entry: ${reference.text}${usesLabel(reference)}`,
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
