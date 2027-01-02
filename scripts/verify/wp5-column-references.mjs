import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { repositoryGitEnvironment } from "../git/environment.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..", "..");

export const LEGACY_COLUMNS = Object.freeze({
  donors: ["profile_id", "missionary_id"],
  follower_requests: ["missionary_id"],
  follows: ["missionary_id"],
  missionaries: ["profile_id"],
  missionary_tasks: ["missionary_id"],
  posts: ["missionary_id"],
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
  /^packages\/database\/types\/supabase\.generated\.ts$/,
  /(^|\/)node_modules\//,
  /(^|\/)tests?\//,
  /\.test\.[cm]?[jt]sx?$/,
  /^scripts\/verify\/wp5-column-references\.mjs$/,
];

const pinned = (kind, table, text, uses) =>
  Object.freeze({ kind, table, text, uses: Object.freeze(uses) });

export const RELEASE_12_RETIREMENT_LIST = Object.freeze([
  {
    path: "supabase/seed.sql",
    references: [
      pinned("sql-write", "profiles", "INSERT INTO public.profiles (", [
        "role",
        "tenant_id",
        "excluded:role->role",
        "excluded:tenant_id->tenant_id",
      ]),
      pinned("sql-write", "profiles", "INSERT INTO public.profiles (", [
        "role",
        "tenant_id",
        "excluded:role->role",
        "excluded:tenant_id->tenant_id",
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
        "INSERT INTO public.donors (id, tenant_id, party_id, profile_id, ministry_assignment_id, name, email, type, status, created_at, updated_at)",
        ["profile_id"],
      ),
    ],
    reason:
      "The local seed still fills the legacy columns beside the account links it seeds; it runs after the full migration chain, so the contract release removes these writes in the same change as the drop.",
  },
  {
    path: "scripts/db/move-donor-accounts.mjs",
    references: [
      pinned(
        "sql-write",
        "donors",
        "`UPDATE public.donors d SET profile_id=$3 FROM public.account_links a",
        ["profile_id"],
      ),
      pinned(
        "sql-column",
        "donors",
        "AND d.party_id=a.party_id AND d.profile_id=$2`,",
        [],
      ),
    ],
    reason:
      "Moving a donor account to a separate login keeps the legacy column on the login that holds the account, where it was set. The command looks for the column first and skips the write without it, so it works after the drop; the contract release removes the block.",
  },
]);

const FK_HINT =
  /\b(donors_missionary_id_fkey|donors_profile_id_fkey|follower_requests_missionary_id_fkey|follows_missionary_id_fkey|missionaries_profile_id_fkey|missionary_tasks_missionary_id_fkey|posts_missionary_id_fkey|profiles_tenant_id_fkey)\b/g;

const FK_COLUMN_HINT =
  /\b(profiles|donors|missionaries|posts|follows|follower_requests|missionary_tasks)!(profile_id|tenant_id|missionary_id)\b/g;

const ANY_FROM = /\.from\(\s*["'`]([A-Za-z_]\w*)["'`]\s*\)/g;

const QUOTED_NAME =
  /(?<![A-Za-z0-9_$\u0080-\uFFFF])[uU]&"((?:[^"]|"")*)"(?:\s*[uU][eE][sS][cC][aA][pP][eE]\s*'((?:[^']|'')*)')?|"([a-z_][a-z0-9_$]*)"/g;

const LOWER_NAME = /^[a-z_][a-z0-9_$]*$/;
const IDENT_CHAR = /[A-Za-z0-9_$\u0080-\uFFFF]/;
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF]*)?\$/y;
const LEXEME_START = /--|\/\*|[$'"]|[eEbBxXnN]'|[uU]&['"]/;
const ESCAPE_BYTE = /^(?:([0-7]{1,3})|x([0-9a-fA-F]{1,2}))/;
const UESCAPE_WORD = /\s*uescape\b/iy;
const UESCAPE = /'((?:[^']|'')*)'/iy;
const CHAIN_REST = /[\w$.]*/y;
const CHAIN_LITERAL = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`/g;

const CONST_KEYWORD = /\bconst\s+/g;
const CONST_BINDING = /^\s*([A-Za-z_$][\w$]*)\s*(?::(?:[^=;]|=>)+)?=(?!>)\s*/;
const CONST_VALUE_START = /^["'`{[]/;
const AS_CONST_SUFFIX = /\s+as\s+const\s*$/;

const TEMPLATE_NAME = /\$\{\s*([A-Za-z_$][\w$]*)\s*\}/g;
const LITERAL_BODY = /^(["'`])([\s\S]*?)\1/;
const SAFE_NAME = /^[A-Za-z_$][\w$]*$/;
const CHAIN_METHOD = /^\s*\??\.\s*([A-Za-z_$][\w$]*)/;
const IDENT = "[a-z_][a-z0-9_]*";

const NOT_ALIAS =
  "(?!(?:on|where|join|left|right|inner|outer|full|cross|natural|using|group|order|limit|offset|having|window|union|intersect|except|set|values|select|returning|for|lateral|and|or|when|then|into|from|loop)\\b)";

const ALIAS = `(?:\\s+(?:as\\s+)?${NOT_ALIAS}(${IDENT}))?`;
const RELATION = `(only\\s*\\(\\s*${IDENT}(?:\\s*\\.\\s*${IDENT})?\\s*\\)|(?:only\\s+)?${IDENT}(?:\\s*\\.\\s*${IDENT})?\\b(?:\\s*\\*)?)`;

const RELATION_NAME = new RegExp(
  `\\b(?:(${IDENT})\\s*\\.\\s*)?(${IDENT})\\s*\\)?(?:\\s*\\*)?$`,
  "i",
);

const NAMED_ITEM = new RegExp(
  `\\b(from|join|update|into|using)\\s+${RELATION}(\\s*\\()?${ALIAS}((?:\\s*,\\s*${NOT_ALIAS}${RELATION}${ALIAS})*)`,
  "gi",
);

const LISTED_ITEM = new RegExp(`,\\s*${RELATION}${ALIAS}`, "gi");

const JOIN_PARENS =
  /\b(?:from|join)((?:\s*\()+)(?=\s*[a-z_])(?!\s*(?:select|with|values|table|lateral)\b)/gi;

const WITH_WORD = /\bwith\s+(?:recursive\s+)?/gi;

const CTE_HEAD = new RegExp(
  `\\s*(${IDENT})\\s*(\\([^()]*\\))?\\s*as\\b\\s*(?:(?:not\\s+)?materialized\\b\\s*)?\\(`,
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

const QUERY_HEAD =
  /\(\s*(?:select|with|values|table|insert|update|delete|merge)\b/iy;

const NESTED_OPEN = /\(\s*\(/y;

const QUERY_TAIL =
  /\s*(?:\)|(?:union|intersect|except|order|limit|offset|fetch|for)\b)/iy;

const SQL_GAP = String.raw`(?:\s|--[^\n]*|/\*[\s\S]*?\*/)*`;
const BODY_WITH = new RegExp(`${SQL_GAP}with\\s+(?:recursive\\s+)?`, "iy");
const BODY_OPERAND = new RegExp(`${SQL_GAP}(?:(select|values)\\b|\\()`, "iy");
const SET_OPERATOR = /\b(?:union|intersect|except)(?:\s+(?:all|distinct))?\b/gi;
const ROOT_SCOPE = Object.freeze({ start: -1, end: Number.POSITIVE_INFINITY });

const LIVE_ON_LEGACY_TABLE = Object.freeze({
  tenant_id: [
    "donors",
    "follower_requests",
    "follows",
    "missionaries",
    "missionary_tasks",
    "posts",
  ],
});

const BARE_COLUMNS = [...new Set(Object.values(LEGACY_COLUMNS).flat())];

const ROW_COLUMN = new RegExp(
  `(?:\\b(new|old)|\\(\\s*(new|old)\\s*\\))\\s*\\.\\s*(${BARE_COLUMNS.join("|")})\\b`,
  "gi",
);

const BARE_COLUMN = new RegExp(
  `(?<![\\w.$"])(?<!\\.\\s+)(?<!\\bas\\s+)(${BARE_COLUMNS.join("|")})(?![\\w$"])(?!\\s*(?:=>|:=))`,
  "gi",
);

const QUALIFIED_COLUMN = new RegExp(
  `\\b(${IDENT})\\s*\\.\\s*(${BARE_COLUMNS.join("|")})\\b`,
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
const DYNAMIC_SQL = /\bexecute\b/gi;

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

const SQL_CONTINUATION =
  /(?:[ \t\f]|--[^\n\r]*)*[\n\r](?:[ \t\n\r\f\v]+|--[^\n\r]*[\n\r])*/y;

const TEXT_CAST =
  /^(?:pg_catalog\s*\.\s*)?(?:text|varchar|character\s+varying)$/i;

const LEXEME_FIRST = /[-/$'"eEbBxXnNuU]/;
const SAFE_IDENT = /^[a-z_][a-z0-9_]*$/;
const SCS_SETTING = /standard_conforming_strings/i;
const SQL_NUMBER = /\d+(?:\.\d+)?(?![\w.])/y;
const SQL_NULL = /null\b/iy;

const SQL_CAST =
  /::\s*([a-z_][\w.]*(?:\s+varying)?(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?(?:\s*\[\s*\])*)/iy;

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
const DISTINCT_COMPARISON = /is\s+(?:not\s+)?distinct\s+from\b/iy;
const DO_UPDATE_SET = /\bdo\s+update\s+set\b/gi;
const SET_TARGET = new RegExp(`^(\\s*)(${IDENT})(?=\\s*=(?![=>]))`, "i");

const BODY_TARGET = new RegExp(
  `${SQL_GAP}(table|insert\\s+into|update|delete\\s+from)\\s+${RELATION}`,
  "iy",
);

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

      if (starts[middle] <= index) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }

    return low + 1;
  };
}

function nestedCommentEnd(text, from, limit) {
  let depth = 0;

  for (let i = from; i < limit;) {
    if (text.startsWith("/*", i)) {
      depth += 1;
      i += 2;
    } else if (text.startsWith("*/", i)) {
      depth -= 1;
      i += 2;

      if (depth === 0) {
        return { closed: true, end: i };
      }
    } else {
      i += 1;
    }
  }

  return { closed: false, end: limit };
}

function stringPrefix(text, i) {
  const char = text[i];
  const next = text[i + 1];

  if (/[eE]/.test(char) && next === "'") {
    return { length: 1, mode: "escape" };
  }

  if (/[bBxX]/.test(char) && next === "'") {
    return { length: 1, mode: "bit" };
  }

  if (/[nN]/.test(char) && next === "'") {
    return { length: 1, mode: "plain" };
  }

  if (/[uU]/.test(char) && next === "&" && /['"]/.test(text[i + 2] ?? "")) {
    return { length: 2, mode: "unicode" };
  }

  return null;
}

function quotedEnd(text, from, quote, backslash, limit) {
  let i = from;

  while (i < limit) {
    const char = text[i];

    if (backslash && char === "\\") {
      i += 2;
    } else if (char !== quote) {
      i += 1;
    } else if (text[i + 1] === quote && i + 1 < limit) {
      i += 2;
    } else {
      return { closed: true, end: i + 1 };
    }
  }

  return { closed: false, end: limit };
}

function sqlLexemeAt(text, i, limit = text.length) {
  if (text.startsWith("--", i)) {
    let end = i;

    while (end < limit && text[end] !== "\n" && text[end] !== "\r") {
      end += 1;
    }

    return { closed: true, end, kind: "comment", start: i };
  }

  if (text.startsWith("/*", i)) {
    return { ...nestedCommentEnd(text, i, limit), kind: "comment", start: i };
  }

  const after = i > 0 && IDENT_CHAR.test(text[i - 1]);

  if (text[i] === "$") {
    if (after) {
      return null;
    }

    DOLLAR_TAG.lastIndex = i;
    const tag = DOLLAR_TAG.exec(text)?.[0];

    if (!tag) {
      return null;
    }

    const contentStart = i + tag.length;
    const close = text.indexOf(tag, contentStart);
    const closed = close !== -1 && close + tag.length <= limit;

    return {
      closed,
      contentEnd: closed ? close : limit,
      contentStart,
      end: closed ? close + tag.length : limit,
      kind: "dollar",
      start: i,
      tag,
    };
  }

  const prefix = after ? null : stringPrefix(text, i);
  const at = i + (prefix?.length ?? 0);
  const quote = text[at];

  if (quote !== "'" && quote !== '"') {
    return null;
  }

  const mode = prefix?.mode ?? "plain";

  const { closed, end } = quotedEnd(
    text,
    at + 1,
    quote,
    mode === "escape",
    limit,
  );

  return {
    closed,
    contentEnd: closed ? end - 1 : end,
    contentStart: at + 1,
    end,
    kind: quote === '"' ? "identifier" : "string",
    mode,
    start: i,
  };
}

function sqlLexemes(text, from = 0, limit = text.length) {
  const lexemes = [];
  const starts = new RegExp(LEXEME_START.source, "g");
  starts.lastIndex = from;

  for (
    let match = starts.exec(text);
    match && match.index < limit;
    match = starts.exec(text)
  ) {
    const lexeme = sqlLexemeAt(text, match.index, limit);

    if (!lexeme) {
      starts.lastIndex = match.index + 1;
      continue;
    }

    lexemes.push(lexeme);
    starts.lastIndex = lexeme.end;
  }

  return lexemes;
}

function identifierStarts(
  text,
  from = 0,
  limit = text.length,
  starts = new Set(),
) {
  for (const lexeme of sqlLexemes(text, from, limit)) {
    if (lexeme.kind === "identifier") {
      starts.add(lexeme.start);
    }

    if (lexeme.kind === "dollar") {
      identifierStarts(text, lexeme.contentStart, lexeme.contentEnd, starts);
    }
  }

  return starts;
}

function codePoint(value, pending) {
  if (value >= 0xd8_00 && value <= 0xdb_ff) {
    return pending === null ? { high: value } : null;
  }

  if (value >= 0xdc_00 && value <= 0xdf_ff) {
    if (pending === null) {
      return null;
    }

    return {
      text: String.fromCodePoint(
        0x1_00_00 + ((pending - 0xd8_00) << 10) + (value - 0xdc_00),
      ),
    };
  }

  if (pending !== null || value === 0 || value > 0x10_ff_ff) {
    return null;
  }

  return { text: String.fromCodePoint(value) };
}

function decodeUnicodeString(raw, escape = "\\", quote = "'") {
  if (typeof escape !== "string" || escape.length !== 1) {
    return null;
  }

  if (/[0-9a-f+'"\s]/i.test(escape)) {
    return null;
  }

  let out = "";
  let high = null;

  for (let i = 0; i < raw.length;) {
    const char = raw[i];

    if (char !== escape) {
      if (high !== null) {
        return null;
      }

      out += char;
      i += char === quote ? 2 : 1;
      continue;
    }

    if (raw[i + 1] === escape) {
      if (high !== null) {
        return null;
      }

      out += escape;
      i += 2;
      continue;
    }

    const wide = raw[i + 1] === "+";

    const digits = new RegExp(`^[0-9a-f]{${wide ? 6 : 4}}`, "i").exec(
      raw.slice(i + (wide ? 2 : 1), i + 8),
    );

    if (!digits) {
      return null;
    }

    const point = codePoint(Number.parseInt(digits[0], 16), high);

    if (!point) {
      return null;
    }

    high = point.high ?? null;
    out += point.text ?? "";
    i += (wide ? 2 : 1) + digits[0].length;
  }

  return high === null ? out : null;
}

function unicodeName(raw, escape) {
  const name = decodeUnicodeString(
    raw,
    escape === undefined ? "\\" : escape.replaceAll("''", "'"),
    '"',
  );

  return name !== null && LOWER_NAME.test(name) ? name : null;
}

export function dequoteIdentifiers(text, sql = false) {
  const code = sql ? identifierStarts(text) : null;
  const parts = [];
  let last = 0;
  let pad = 0;
  let chainStart = 0;

  const flush = () => {
    CHAIN_REST.lastIndex = chainStart;
    const end = chainStart + CHAIN_REST.exec(text)[0].length;
    parts.push(text.slice(last, end), " ".repeat(pad));
    last = end;
    pad = 0;

    return end;
  };

  for (const match of text.matchAll(QUOTED_NAME)) {
    if (code && !code.has(match.index)) {
      continue;
    }

    const name = match[3] ?? unicodeName(match[1], match[2]);

    if (name === null) {
      continue;
    }

    if (pad > 0) {
      CHAIN_REST.lastIndex = chainStart;
      const reach = chainStart + CHAIN_REST.exec(text)[0].length;

      if (reach < match.index) {
        flush();
      }
    }

    parts.push(text.slice(last, match.index), name);
    last = match.index + match[0].length;
    chainStart = last;
    pad += match[0].length - name.length;
  }

  if (pad > 0) {
    flush();
  }

  parts.push(text.slice(last));

  return parts.join("");
}

function blank(segment) {
  return segment.replaceAll(/[^\n]/g, " ");
}

function rewriteSql(text, replace, from = 0, limit = text.length) {
  const parts = [];
  let last = from;

  for (const lexeme of sqlLexemes(text, from, limit)) {
    parts.push(text.slice(last, lexeme.start));
    const replaced = replace(lexeme);

    if (replaced !== undefined) {
      parts.push(replaced);
    } else if (lexeme.kind === "dollar") {
      parts.push(
        text.slice(lexeme.start, lexeme.contentStart),
        rewriteSql(text, replace, lexeme.contentStart, lexeme.contentEnd),
        text.slice(lexeme.contentEnd, lexeme.end),
      );
    } else {
      parts.push(text.slice(lexeme.start, lexeme.end));
    }

    last = lexeme.end;
  }

  parts.push(text.slice(last, limit));

  return parts.join("");
}

function decodeEscapeString(raw) {
  let out = "";
  let high = null;

  for (let i = 0; i < raw.length;) {
    const char = raw[i];

    if (char !== "\\") {
      if (high !== null) {
        return null;
      }

      out += char;
      i += char === "'" ? 2 : 1;
      continue;
    }

    const next = raw[i + 1];

    if (next === undefined) {
      return null;
    }

    const byte = ESCAPE_BYTE.exec(raw.slice(i + 1, i + 4));

    const unicode =
      next === "u" || next === "U"
        ? new RegExp(`^[0-9a-f]{${next === "u" ? 4 : 8}}`, "i").exec(
            raw.slice(i + 2, i + 10),
          )
        : null;

    if (byte) {
      const value = Number.parseInt(
        byte[1] ?? byte[2],
        byte[1] === undefined ? 16 : 8,
      );

      if (high !== null || value === 0 || value > 0x7f) {
        return null;
      }

      out += String.fromCodePoint(value);
      i += 1 + byte[0].length;
    } else if (next === "u" || next === "U") {
      if (!unicode) {
        return null;
      }

      const point = codePoint(Number.parseInt(unicode[0], 16), high);

      if (!point) {
        return null;
      }

      high = point.high ?? null;
      out += point.text ?? "";
      i += 2 + unicode[0].length;
    } else {
      if (high !== null) {
        return null;
      }

      out += SQL_ESCAPES[next] ?? next;
      i += 2;
    }
  }

  return high === null ? out : null;
}

function gapEnd(source, from) {
  let at = from;

  for (;;) {
    SQL_SPACE.lastIndex = at;
    SQL_SPACE.exec(source);
    at = SQL_SPACE.lastIndex;

    if (!source.startsWith("--", at) && !source.startsWith("/*", at)) {
      return at;
    }

    at = sqlLexemeAt(source, at).end;
  }
}

function uescapeAt(text, at) {
  UESCAPE_WORD.lastIndex = gapEnd(text, at);

  if (!UESCAPE_WORD.test(text)) {
    return { end: at, escape: "\\" };
  }

  UESCAPE.lastIndex = gapEnd(text, UESCAPE_WORD.lastIndex);
  const clause = UESCAPE.exec(text);

  return clause
    ? { end: UESCAPE.lastIndex, escape: clause[1].replaceAll("''", "'") }
    : { end: at, escape: null };
}

export function blankComments(text, sql) {
  if (sql) {
    return rewriteSql(text, (lexeme) =>
      lexeme.kind === "comment"
        ? blank(text.slice(lexeme.start, lexeme.end))
        : undefined,
    );
  }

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
        if (!sql && text[j] === "\\") {
          j += 1;
        }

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
        if (text[j] === "\\") {
          j += 1;
        }

        j += 1;
      }

      i = j + 1;
      continue;
    }

    if ("([{".includes(char)) {
      depth += 1;
    }

    if (")]}".includes(char)) {
      depth -= 1;

      if (depth < 0) {
        break;
      }
    }

    if (depth === 0 && (char === ";" || char === ",")) {
      break;
    }

    i += 1;
  }

  return text.slice(start, i);
}

const EMBED_HEADER =
  /(?<![A-Za-z0-9_.])(?:[A-Za-z_]\w*\s*:\s*)?[A-Za-z_]\w*(?:\s*!\s*[A-Za-z_]\w*)*\s*$/;

const SELECT_EMBED_HEAD = new RegExp(
  `(?<![A-Za-z0-9_!.])(${TABLES})(?:![A-Za-z_]\\w*)*\\s*\\(`,
  "g",
);

const HINTED_EMBED_HEAD = new RegExp(
  `(?<![A-Za-z0-9_!.])(${TABLES})(?:![A-Za-z_]\\w*)+\\s*\\(`,
  "g",
);

function stripSelectEmbeds(text) {
  let out = "";
  let i = 0;

  while (i < text.length) {
    if (text[i] !== "(") {
      out += text[i];
      i += 1;
      continue;
    }

    let depth = 1;
    let j = i + 1;

    while (j < text.length && depth > 0) {
      if (text[j] === "(") {
        depth += 1;
      } else if (text[j] === ")") {
        depth -= 1;
      }

      j += 1;
    }

    const tail = out.slice(Math.max(0, out.length - 256));
    const header = EMBED_HEADER.exec(tail);

    if (header) {
      out = `${out.slice(0, out.length - header[0].length)} `;
    }

    i = j;
  }

  return out;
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
        if (chain[j] === "\\") {
          j += 1;
        }

        j += 1;
      }

      i = j;
      continue;
    }

    if ("([{".includes(char)) {
      depth += 1;
    }

    if (")]}".includes(char)) {
      depth -= 1;
    }

    if (depth === 0 && char === "." && i > start) {
      calls.push(chain.slice(start, i));
      start = i;
    }
  }

  calls.push(chain.slice(start));

  return calls;
}

function fileConstants(text) {
  const constants = new Map();

  for (const match of text.matchAll(CONST_KEYWORD)) {
    let cursor = match.index + match[0].length;

    while (cursor < text.length) {
      const binding = CONST_BINDING.exec(text.slice(cursor));

      if (!binding) {
        break;
      }

      const valueStart = cursor + binding[0].length;
      const raw = chainFrom(text, valueStart);
      const value = raw.trim().replace(AS_CONST_SUFFIX, "");

      if (CONST_VALUE_START.test(value) || SAFE_NAME.test(value)) {
        constants.set(binding[1], [
          ...(constants.get(binding[1]) ?? []),
          value,
        ]);
      }

      cursor = valueStart + raw.length;

      if (text[cursor] !== ",") {
        break;
      }

      cursor += 1;
    }
  }

  return constants;
}

function constantValues(text, constants, seen = []) {
  if (SAFE_NAME.test(text)) {
    return seen.includes(text)
      ? []
      : (constants.get(text) ?? []).flatMap((value) =>
          constantValues(value, constants, [...seen, text]),
        );
  }

  if (!text.startsWith("`")) {
    return [text];
  }

  return [
    text.replaceAll(TEMPLATE_NAME, (part, name) => {
      const values = constantValues(name, constants, seen);

      return values.length > 0
        ? values.map((value) => LITERAL_BODY.exec(value)?.[2] ?? "").join(" ")
        : part;
    }),
  ];
}

function firstArgument(call) {
  const open = call.indexOf("(");

  return open === -1 ? "" : chainFrom(call, open + 1).trim();
}

function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const skipped = LEXEME_FIRST.test(text[i])
      ? (sqlLexemeAt(text, i)?.end ?? i)
      : i;

    if (skipped > i) {
      i = skipped - 1;
      continue;
    }

    if (text[i] === "(" || text[i] === "[") {
      depth += 1;
    }

    if (text[i] === ")" || text[i] === "]") {
      depth -= 1;
    }

    if (text[i] === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }

  parts.push(text.slice(start));

  return parts;
}

function splitBalanced(text) {
  const parts = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (char === "'" || char === '"' || char === "`") {
      let j = i + 1;

      while (j < text.length && text[j] !== char) {
        if (text[j] === "\\") {
          j += 1;
        }

        j += 1;
      }

      i = j;
      continue;
    }

    if ("([{".includes(char)) {
      depth += 1;
    } else if (")]}".includes(char)) {
      depth -= 1;
    } else if (char === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }

  parts.push(text.slice(start));

  return parts;
}

function leadingGroup(text, open, close) {
  if (!text.startsWith(open)) {
    return null;
  }

  let depth = 0;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (char === "'" || char === '"' || char === "`") {
      let j = i + 1;

      while (j < text.length && text[j] !== char) {
        if (text[j] === "\\") {
          j += 1;
        }

        j += 1;
      }

      i = j;
      continue;
    }

    if (char === open) {
      depth += 1;
    } else if (char === close) {
      depth -= 1;

      if (depth === 0) {
        return text.slice(1, i);
      }
    }
  }

  return null;
}

function shorthandKeys(argument) {
  const trimmed = argument.trim();
  const arrayBody = leadingGroup(trimmed, "[", "]");
  const items = arrayBody === null ? [trimmed] : splitBalanced(arrayBody);

  return items.flatMap((item) => {
    const objectBody = leadingGroup(item.trim(), "{", "}");

    return objectBody === null
      ? []
      : splitBalanced(objectBody).map((entry) => entry.trim());
  });
}

function chainUses(chain, table, constants) {
  const names = LEGACY_COLUMNS[table].join("|");
  const column = new RegExp(`\\b(${names})\\b`, "g");
  const keyed = new RegExp(`[{,]\\s*["']?(${names})["']?\\s*:`, "g");
  const uses = [];

  for (const call of chainCalls(chain)) {
    const method = CHAIN_METHOD.exec(call)?.[1] ?? "";
    const passed = constantValues(firstArgument(call), constants);
    const found = new Set();

    for (const text of [call, ...passed]) {
      for (const literal of text.match(CHAIN_LITERAL) ?? []) {
        const inspected =
          method === "select"
            ? stripSelectEmbeds(literal.slice(1, -1))
            : literal;

        for (const match of inspected.matchAll(column)) {
          found.add(match[1]);
        }
      }

      for (const match of text.matchAll(keyed)) {
        found.add(match[1]);
      }
    }

    for (const key of passed.flatMap(shorthandKeys)) {
      if (LEGACY_COLUMNS[table].includes(key)) {
        found.add(key);
      }
    }

    for (const name of found) {
      uses.push(`${method}:${name}`);
    }
  }

  return uses;
}

function jsLiterals(code) {
  const literals = [];
  let i = 0;

  while (i < code.length) {
    const quote = code[i];

    if (quote !== "'" && quote !== '"' && quote !== "`") {
      i += 1;
      continue;
    }

    const inSelect = /\.select\s*\(\s*$/.test(
      code.slice(Math.max(0, i - 32), i),
    );

    let content = "";
    let j = i + 1;

    while (j < code.length && code[j] !== quote) {
      if (code[j] === "\\") {
        content += "  ";
        j += 2;
      } else if (quote === "`" && code[j] === "$" && code[j + 1] === "{") {
        let depth = 0;
        let k = j + 1;

        for (; k < code.length; k += 1) {
          if (code[k] === "{") {
            depth += 1;
          }

          if (code[k] === "}" && --depth === 0) {
            break;
          }
        }

        content += blank(code.slice(j, k + 1));
        j = k + 1;
      } else {
        content += code[j];
        j += 1;
      }
    }

    literals.push({ content, inSelect, start: i });
    i = j + 1;
  }

  return literals;
}

function embedFindings(code) {
  const findings = [];

  for (const literal of jsLiterals(code)) {
    const pattern = literal.inSelect ? SELECT_EMBED_HEAD : HINTED_EMBED_HEAD;

    for (const match of literal.content.matchAll(pattern)) {
      const table = match[1];
      const open = match.index + match[0].length - 1;
      let depth = 1;
      let close = open + 1;

      while (close < literal.content.length && depth > 0) {
        if (literal.content[close] === "(") {
          depth += 1;
        } else if (literal.content[close] === ")") {
          depth -= 1;
        }

        close += 1;
      }

      const inner = stripSelectEmbeds(
        literal.content.slice(open + 1, depth === 0 ? close - 1 : close),
      );

      const column = new RegExp(
        `\\b(${LEGACY_COLUMNS[table].join("|")})\\b(?!\\s*:)`,
        "g",
      );

      const uses = [...new Set([...inner.matchAll(column)].map((m) => m[1]))];

      if (uses.length > 0) {
        findings.push({
          index: literal.start + 1 + match.index,
          kind: "embed",
          table,
          uses,
        });
      }
    }
  }

  return findings;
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
  let constants;

  const inspect = (index, start, table) => {
    constants ??= fileConstants(text);
    const uses = chainUses(chainFrom(text, start), table, constants);

    if (uses.length > 0) {
      findings.push({ index, kind: "chain", table, uses });
    }
  };

  for (const match of text.matchAll(FROM_TABLE)) {
    inspect(match.index, match.index + match[0].length, match[1]);
  }

  for (const root of helperRoots(text)) {
    const call = new RegExp(
      `\\b${root.name.replaceAll("$", "\\$")}\\(\\s*\\)`,
      "g",
    );

    for (const match of text.matchAll(call)) {
      inspect(match.index, match.index + match[0].length, root.table);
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

function isLegacyTable(name) {
  return Object.hasOwn(LEGACY_COLUMNS, name);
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

function setClauseEnd(text, start, boundary = /^(?:where|from|returning)\b/i) {
  let depth = 0;

  for (let i = start; i < text.length; i += 1) {
    const char = text[i];

    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      if (depth === 0) {
        return i;
      }

      depth -= 1;
    } else if (depth === 0 && char === ";") {
      return i;
    } else if (depth === 0 && !/[\w$]/.test(text[i - 1] ?? "")) {
      DISTINCT_COMPARISON.lastIndex = i;

      if (DISTINCT_COMPARISON.test(text)) {
        i = DISTINCT_COMPARISON.lastIndex - 1;
      } else if (boundary.test(text.slice(i, i + 10))) {
        return i;
      }
    }
  }

  return text.length;
}

function excludedUses(table, body, start, end) {
  if (!table) {
    return [];
  }

  const uses = [];

  const field = new RegExp(
    `\\bexcluded\\s*\\.\\s*(${LEGACY_COLUMNS[table].join("|")})\\b`,
    "gi",
  );

  const collect = (text, target) => {
    for (const match of text.matchAll(field)) {
      uses.push(`excluded:${match[1].toLowerCase()}->${target}`);
    }
  };

  for (const assignment of splitTopLevel(body.slice(start, end))) {
    const target = SET_TARGET.exec(assignment)?.[2].toLowerCase();
    collect(assignment, target ?? "expression");
  }

  if (/^where\b/i.test(body.slice(end))) {
    const predicate = end + "where".length;
    collect(
      body.slice(predicate, setClauseEnd(body, predicate, /^returning\b/i)),
      "where",
    );
  }

  return uses;
}

function quotedSkip(text, i) {
  if (!/['"eEbBxXnNuU]/.test(text[i])) {
    return i;
  }

  const lexeme = sqlLexemeAt(text, i);

  return lexeme && (lexeme.kind === "string" || lexeme.kind === "identifier")
    ? lexeme.end
    : i;
}

function closingParen(text, open) {
  let depth = 0;

  for (let i = open; i < text.length; i += 1) {
    const skipped = quotedSkip(text, i);

    if (skipped > i) {
      i = skipped - 1;
      continue;
    }

    if (text[i] === "(") {
      depth += 1;
    }

    if (text[i] === ")") {
      depth -= 1;

      if (depth === 0) {
        return i;
      }
    }
  }

  return text.length;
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

      if (!insert && !/set$/i.test(tail)) {
        continue;
      }

      const end = match.index + match[0].length;

      const write = {
        at: offset + match.index,
        checked: [],
        conflict: null,
        table: retiredTable(relationName(match[2])),
        targets: [],
      };

      if (!insert) {
        read(write, end, setClauseEnd(body, end));
      }

      if (insert && tail.endsWith("(")) {
        const list = [offset + end, offset + closingParen(body, end - 1)];
        write.checked.push(list);
        write.targets.push(list);
      }

      if (insert) {
        inserts.set(match.index, write);
      }

      writes.push(write);
    }

    if (inserts.size === 0) {
      continue;
    }

    const words = [...body.matchAll(INSERT_WORD)].map((word) => word.index);

    const owner = (index) =>
      inserts.get(words.findLast((word) => word < index));

    for (const match of body.matchAll(CONFLICT_TARGET)) {
      const write = owner(match.index);

      if (!write) {
        continue;
      }

      const open = match.index + match[0].length - 1;
      write.conflict = [offset + open + 1, offset + closingParen(body, open)];
      write.targets.push(write.conflict);
    }

    for (const match of body.matchAll(DO_UPDATE_SET)) {
      const write = owner(match.index);

      if (!write) {
        continue;
      }

      const start = match.index + match[0].length;
      const end = setClauseEnd(body, start, /^(?:where|returning)\b/i);
      read(write, start, end);
      write.excluded = excludedUses(write.table, body, start, end);
    }
  }

  return writes;
}

function writeFindings(parsed, writes) {
  const findings = [];

  for (const write of writes) {
    if (!write.table) {
      continue;
    }

    const uses = new Set();

    for (const [start, end] of write.checked) {
      for (const use of parsed
        .slice(start, end)
        .matchAll(retiredUse(write.table))) {
        uses.add(use[1].toLowerCase());
      }
    }

    if (uses.size > 0 || write.excluded?.length) {
      findings.push({
        index: write.at,
        kind: "sql-write",
        table: write.table,
        uses: [...uses, ...(write.excluded ?? [])],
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

function blankStrings(text) {
  return rewriteSql(text, (lexeme) =>
    lexeme.kind === "string"
      ? blank(text.slice(lexeme.start, lexeme.end))
      : undefined,
  );
}

function keywordMatches(statement, pattern, quoted) {
  return [...statement.matchAll(pattern)].filter(
    (match) =>
      !quoted ||
      quoted.slice(match.index, match.index + match[0].length) === match[0],
  );
}

function scopeChain(scopes, index) {
  return [
    ...scopes
      .filter((scope) => scope.start < index && index < scope.end)
      .sort((a, b) => b.start - a.start || a.end - b.end),
    ROOT_SCOPE,
  ];
}

function queryScopes(statement, quoted = statement) {
  const scopes = [];
  const open = [];

  for (let i = 0; i < statement.length; i += 1) {
    if (statement[i] === "(") {
      QUERY_HEAD.lastIndex = i;
      NESTED_OPEN.lastIndex = i;
      open.push({
        start: i,
        query: QUERY_HEAD.test(statement),
        first: NESTED_OPEN.test(statement) ? NESTED_OPEN.lastIndex - 1 : -1,
      });
    } else if (statement[i] === ")") {
      const scope = open.pop();

      if (!scope?.query) {
        continue;
      }

      scopes.push({ start: scope.start, end: i });
      const parent = open.at(-1);
      QUERY_TAIL.lastIndex = i + 1;

      if (parent?.first === scope.start && QUERY_TAIL.test(quoted)) {
        parent.query = true;
      }
    }
  }

  for (const scope of open) {
    if (scope.query) {
      scopes.push({ start: scope.start, end: statement.length });
    }
  }

  const splits = new Map();

  for (const operator of keywordMatches(statement, SET_OPERATOR, quoted)) {
    const scope = scopeChain(scopes, operator.index)[0];

    if (!splits.has(scope)) {
      splits.set(scope, []);
    }

    splits.get(scope).push(operator.index);
  }

  for (const [parent, positions] of splits) {
    let start = parent.start;

    for (const end of [...positions, parent.end]) {
      scopes.push({ start, end, parent });
      start = end;
    }
  }

  return scopes;
}

function inScope(scope, index) {
  return scope.start < index && index < scope.end;
}

function mainStatement(query) {
  BODY_WITH.lastIndex = 0;

  if (!BODY_WITH.test(query)) {
    return 0;
  }

  let at = BODY_WITH.lastIndex;

  for (;;) {
    CTE_HEAD.lastIndex = at;
    const cte = CTE_HEAD.exec(query);

    if (!cte) {
      return -1;
    }

    const end = closingParen(query, cte.index + cte[0].length - 1);
    LIST_COMMA.lastIndex = end + 1;

    if (!LIST_COMMA.test(query)) {
      return end + 1;
    }

    at = LIST_COMMA.lastIndex;
  }
}

function topLevel(text, pattern, quoted) {
  const depths = [];
  let depth = 0;

  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "(") {
      depth += 1;
    }

    depths[i] = depth;

    if (text[i] === ")") {
      depth -= 1;
    }
  }

  const matches = keywordMatches(text, pattern, quoted);

  return matches.filter((match) => depths[match.index] === 0);
}

function queryBranches(query, quoted, offset = 0) {
  const start = mainStatement(query);

  if (start < 0) {
    return [{ unread: true, start: -1 }];
  }

  const mainQuery = query.slice(start);
  const base = offset + start;
  BODY_TARGET.lastIndex = 0;
  const head = BODY_TARGET.exec(mainQuery);

  if (head && head[1].toLowerCase() !== "table") {
    return [{ unread: true, start: base }];
  }

  const operators = topLevel(mainQuery, SET_OPERATOR, quoted.slice(base));
  const branches = [];
  let from = 0;

  for (const operator of [...operators, null]) {
    const end = operator?.index ?? mainQuery.length;
    BODY_OPERAND.lastIndex = from;
    const operand = BODY_OPERAND.exec(mainQuery);
    const at = BODY_OPERAND.lastIndex;

    if (!operand || at > end) {
      branches.push({ unread: true, start: base + from });
    } else if (!operand[1]) {
      const close = closingParen(mainQuery, at - 1);

      if (close >= end) {
        return [{ unread: true, start: -1 }];
      }

      branches.push(
        ...queryBranches(mainQuery.slice(at, close), quoted, base + at),
      );
    } else if (operand[1].toLowerCase() === "values") {
      const row = mainQuery.slice(at, end);
      const open = row.search(/\S/);

      const items =
        row[open] === "("
          ? splitTopLevel(row.slice(open + 1, closingParen(row, open)))
          : [];

      branches.push({ items, values: true });
    } else {
      const branch = mainQuery.slice(at, end);

      const listEnd =
        topLevel(branch, LIST_END, quoted.slice(base + at))[0]?.index ??
        branch.length;

      branches.push({
        from: branch.slice(listEnd),
        fromAt: base + at + listEnd,
        items: splitTopLevel(
          branch.slice(0, listEnd).replace(SELECT_MODIFIER, ""),
        ),
      });
    }

    if (operator) {
      from = operator.index + operator[0].length;
    }
  }

  return branches;
}

function everyRetired(column) {
  const legacy = Object.keys(LEGACY_COLUMNS).filter((table) =>
    LEGACY_COLUMNS[table].includes(column),
  );

  return { legacy, owned: legacy.length > 0 };
}

function owns(columns, name, column, schema) {
  const known =
    (schema && columns?.get(`${schema}.${name}`)) || columns?.get(name);

  if (known) {
    return known.has(column);
  }

  if (isLegacyTable(name)) {
    return (
      LEGACY_COLUMNS[name].includes(column) ||
      (LIVE_ON_LEGACY_TABLE[column] ?? []).includes(name)
    );
  }
}

function tableRelation(name, columns, schema = null) {
  const legacy = (column) =>
    (!schema || schema === "public") &&
    isLegacyTable(name) &&
    LEGACY_COLUMNS[name].includes(column)
      ? [name]
      : [];

  const owned = (column) =>
    legacy(column).length > 0 || owns(columns, name, column, schema);

  return {
    legacy,
    owns: owned,
    resolve: (column) => ({ legacy: legacy(column), owned: owned(column) }),
  };
}

function unreadBody(query, from, columns, ctes, at, star) {
  BODY_TARGET.lastIndex = Math.max(from, 0);
  const head = from < 0 ? null : BODY_TARGET.exec(query);

  if (!head) {
    return everyRetired;
  }

  const keyword = head[1].toLowerCase().split(/\s/)[0];

  if (keyword === "update") {
    return star(head.index);
  }

  const rest = query.slice(BODY_TARGET.lastIndex);

  if (keyword === "delete" && topLevel(rest, /\busing\b/gi).length > 0) {
    return everyRetired;
  }

  const target = relationName(head[2]);
  const physical = tableRelation(target.name, columns, target.schema);

  if (keyword !== "table" || target.schema) {
    return physical.resolve;
  }

  return (column) =>
    (ctes.get(target.name, at + head.index) ?? physical).resolve(column);
}

function blankRanges(text, ranges) {
  const parts = [];
  let last = 0;

  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (end <= last) {
      continue;
    }

    const from = Math.max(start, last);
    parts.push(text.slice(last, from), blank(text.slice(from, end)));
    last = end;
  }

  parts.push(text.slice(last));

  return parts.join("");
}

function relationHeads(text) {
  return text.replaceAll(
    JOIN_PARENS,
    (head, parens) =>
      head.slice(0, head.length - parens.length) + parens.replaceAll("(", " "),
  );
}

function namedItems(statement, quoted = statement) {
  const items = [];

  const add = (index, named, alias, end, target) => {
    const quotedAlias =
      (!alias || alias.toLowerCase() === "as") &&
      /^\s+(?:as\s+)?"([a-z_][a-z0-9_]*)"/i.exec(quoted.slice(end))?.[1];

    items.push({
      ...named,
      index,
      alias: quotedAlias || alias?.toLowerCase(),
      target,
      renamed: !target && /^\s*\(/.test(statement.slice(end)),
    });
  };

  for (const match of relationHeads(statement).matchAll(NAMED_ITEM)) {
    const [, word, text, call, alias, list] = match;
    const keyword = word.toLowerCase();
    const named = relationName(text);
    const before = statement.slice(0, match.index);

    if (keyword === "into" && !/\b(?:insert|merge)\s+$/i.test(before)) {
      continue;
    }

    if (keyword === "from" && /\bdistinct\s+$/i.test(before)) {
      continue;
    }

    if (NOT_A_RELATION.has(named.name)) {
      continue;
    }

    if (call && keyword !== "into") {
      items.push({ index: match.index, name: `${named.name}()` });
      continue;
    }

    const target =
      keyword === "into" ||
      keyword === "update" ||
      (keyword === "from" && /\bdelete\s+$/i.test(before));

    const end = match.index + match[0].length - list.length;
    add(match.index, named, alias, end, target);

    for (const listed of list.matchAll(LISTED_ITEM)) {
      const index = end + listed.index;
      add(
        index,
        relationName(listed[1]),
        listed[2],
        index + listed[0].length,
        false,
      );
    }
  }

  return items;
}

function sourceCte(ctes, item, offset = 0) {
  if (item.schema || item.target) {
    return;
  }

  return ctes.get(item.name, offset + item.index);
}

function inFromList(statement, index) {
  let depth = 0;

  for (let i = index - 1; i >= 0; i -= 1) {
    const char = statement[i];

    if (char === ")") {
      depth += 1;
    } else if (char === "(") {
      if (depth === 0) {
        return false;
      }

      depth -= 1;
    } else if (
      depth === 0 &&
      /[a-z]/i.test(char) &&
      !/[\w$]/.test(statement[i - 1] ?? "")
    ) {
      CLAUSE_WORD.lastIndex = i;
      const word = CLAUSE_WORD.exec(statement)?.[1].toLowerCase();

      if (word) {
        return word === "from" || word === "join";
      }
    }
  }

  return false;
}

function derivedTables(statement, scopes) {
  const derived = [];

  for (const scope of scopes) {
    if (scope.parent) {
      continue;
    }

    const before = statement.slice(0, scope.start).trimEnd();

    if (!DERIVED_BEFORE.test(before)) {
      continue;
    }

    if (before.trimEnd().endsWith(",") && !inFromList(statement, scope.start)) {
      continue;
    }

    const match = DERIVED_ALIAS.exec(statement.slice(scope.end + 1));

    if (!match) {
      continue;
    }

    const after = scope.end + 1 + match[0].length;
    const list = /^\s*(\([^()]*\))/.exec(statement.slice(after));
    derived.push({
      ...scope,
      alias: match[1].toLowerCase(),
      aliases: list?.[1],
      declaration: list && [after, after + list[0].length],
    });
  }

  return derived;
}

function unresolved(column) {
  const legacy = UNRESOLVED_COMPOSITE[column] ?? [];

  return { legacy, owned: legacy.length > 0 };
}

function nearestBindings(bindings, chain) {
  for (const scope of chain) {
    const here = bindings.filter((binding) => binding.scope === scope);

    if (here.length > 0) {
      return here;
    }
  }

  return bindings.filter(
    ({ scope }) => !scope.parent || !chain.includes(scope.parent),
  );
}

function outerStar(name, statement, columns, ctes, index) {
  const enclosing = scopeChain(ctes.scopes, index);
  const bindings = [];

  for (const item of namedItems(statement, ctes.quoted)) {
    if ((item.alias ?? item.name) !== name) {
      continue;
    }

    const scope = scopeChain(ctes.scopes, item.index)[0];

    if (!enclosing.includes(scope)) {
      continue;
    }

    const relation =
      sourceCte(ctes, item) || tableRelation(item.name, columns, item.schema);

    bindings.push({ scope, relation });
  }

  if (!bindings.length) {
    return [{ resolve: unresolved }];
  }

  return nearestBindings(bindings, enclosing).map(({ relation }) => relation);
}

function projectionRelation(statement, body, columns, ctes) {
  const query = statement.slice(body.start + 1, body.end);
  const quoted = ctes.quoted.slice(body.start + 1, body.end);
  const branches = queryBranches(query, quoted);
  const [branch] = branches;

  let unread = null;

  if (branches.some((part) => part.unread)) {
    unread =
      branches.length === 1
        ? unreadBody(
            query,
            branch.start,
            columns,
            ctes,
            body.start + 1,
            (start) => (column) =>
              branchLookup(
                { from: query.slice(start), fromAt: start, items: ["*"] },
                column,
              ),
          )
        : everyRetired;
  }

  const aliases = body.aliases
    ?.slice(1, -1)
    .toLowerCase()
    .split(",")
    .map((name) => name.trim());

  const width = branch.items?.length;

  const explicit =
    aliases &&
    width === aliases.length &&
    aliases.every((name) => SAFE_IDENT.test(name)) &&
    !branch?.items.some((item) => /(?:^|\.)\*\s*$/.test(item.trim()));

  const lookup = (column) => {
    projectionLookups += 1;

    if (unread) {
      return unread(column);
    }

    if (aliases) {
      return {
        legacy: [],
        owned: Boolean(explicit && aliases.includes(column)),
      };
    }

    let owned = false;
    const legacy = new Set();
    branches.forEach((each, position) => {
      if (each.values) {
        return;
      }

      const found = branchLookup(each, column);

      for (const table of found.legacy) {
        legacy.add(table);
      }

      if (position === 0 && found.owned) {
        owned = true;
      }
    });

    return { legacy: [...legacy], owned: owned || legacy.size > 0 };
  };

  const branchLookup = ({ from, fromAt, items }, column) => {
    const at = body.start + 1 + fromAt;
    const scopes = queryScopes(from, ctes.quoted.slice(at, at + from.length));

    const local = blankRanges(
      from,
      scopes.map((scope) => [scope.start + 1, scope.end]),
    );

    const tables = [];
    const byAlias = new Map();

    for (const source of namedItems(
      local,
      ctes.quoted.slice(at, at + from.length),
    )) {
      const relation =
        sourceCte(ctes, source, at) ||
        tableRelation(source.name, columns, source.schema);

      tables.push(relation);
      byAlias.set(source.alias ?? source.name, relation);
    }

    for (const derived of derivedTables(from, scopes)) {
      if (scopeChain(scopes, derived.start)[0] !== ROOT_SCOPE) {
        continue;
      }

      const relation = projectionRelation(
        statement,
        { ...derived, start: at + derived.start, end: at + derived.end },
        columns,
        ctes,
      );

      tables.push(relation);
      byAlias.set(derived.alias, relation);
    }

    let owned = false;
    const legacy = new Set();

    for (const raw of items) {
      const item = raw
        .trim()
        .toLowerCase()
        .replaceAll(/\s*\.\s*/g, ".");

      const star = new RegExp(`^(?:${IDENT}\\.)??(?:(${IDENT})\\.)?\\*$`).exec(
        item,
      );

      if (!star) {
        const name =
          new RegExp(`\\bas\\s+(${IDENT})$`).exec(item)?.[1] ??
          new RegExp(`^(?:${IDENT}\\.)*(${IDENT})$`).exec(item)?.[1];

        if (name === column) {
          owned = true;
        }

        continue;
      }

      let sources = tables;

      if (star[1]) {
        sources = byAlias.has(star[1])
          ? [byAlias.get(star[1])]
          : outerStar(star[1], statement, columns, ctes, at - 1);
      }

      for (const source of sources) {
        const found = source.resolve(column);

        for (const table of found.legacy) {
          legacy.add(table);
        }

        if (found.owned) {
          owned = true;
        }
      }
    }

    return { legacy: [...legacy], owned: owned || legacy.size > 0 };
  };

  const answers = new Map();
  const pending = new Set();

  const answer = (column) => {
    if (answers.has(column)) {
      return answers.get(column);
    }

    if (pending.has(column)) {
      return { legacy: [], owned: undefined };
    }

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
    unread: unread !== null,
  };
}

function cteRelations(
  statement,
  columns,
  scopes = queryScopes(statement),
  quoted = statement,
) {
  const entries = [];

  const ctes = {
    declarations: [],
    bodies: [],
    scopes,
    quoted,
    get(name, index) {
      let best;

      for (const entry of entries) {
        if (entry.name !== name) {
          continue;
        }

        if (index === undefined) {
          best = entry;
        } else if (
          inScope(entry.scope, index) &&
          (entry.recursive || index > entry.end) &&
          (!best || entry.scope.start >= best.scope.start)
        ) {
          best = entry;
        }
      }

      return best?.relation;
    },
  };

  for (const head of statement.matchAll(WITH_WORD)) {
    const nearest = scopeChain(scopes, head.index)[0];
    const scope = nearest.parent ?? nearest;
    const recursive = /\brecursive\b/i.test(head[0]);
    let at = head.index + head[0].length;

    for (;;) {
      CTE_HEAD.lastIndex = at;
      const cte = CTE_HEAD.exec(statement);

      if (!cte) {
        break;
      }

      const start = cte.index + cte[0].length - 1;
      const end = closingParen(statement, start);

      if (cte[2]) {
        const listStart = cte.index + cte[0].indexOf("(");
        ctes.declarations.push([listStart, listStart + cte[2].length]);
      }

      const relation = projectionRelation(
        statement,
        { end, start, aliases: cte[2] },
        columns,
        ctes,
      );

      ctes.bodies.push({ start, end, scope, aliases: cte[2], relation });
      entries.push({
        end,
        name: cte[1].toLowerCase(),
        recursive,
        relation,
        scope,
      });
      LIST_COMMA.lastIndex = end + 1;

      if (!LIST_COMMA.test(statement)) {
        break;
      }

      at = LIST_COMMA.lastIndex;
    }
  }

  return ctes;
}

function bareFindings(offset, statement, columns, quoted) {
  const scopes = queryScopes(statement, quoted);
  const ctes = cteRelations(statement, columns, scopes, quoted);
  const relations = new Map();

  const add = (scope, relation, body) =>
    relations.set(scope, [...(relations.get(scope) ?? []), { relation, body }]);

  for (const item of namedItems(statement)) {
    if (item.renamed) {
      continue;
    }

    add(
      scopeChain(scopes, item.index)[0],
      sourceCte(ctes, item) || tableRelation(item.name, columns, item.schema),
    );
  }

  const declarations = [...ctes.declarations];
  const derivedRelations = derivedTables(statement, scopes);

  for (const derived of derivedRelations) {
    if (derived.declaration) {
      declarations.push(derived.declaration);
    }

    add(
      scopeChain(scopes, derived.start)[0],
      projectionRelation(statement, derived, columns, ctes),
      derived,
    );
  }

  if (relations.size === 0) {
    return [];
  }

  const findings = [];

  for (const body of [...ctes.bodies, ...derivedRelations]) {
    if (!body.aliases) {
      continue;
    }

    if (body.relation?.unread) {
      for (const column of BARE_COLUMNS) {
        for (const table of body.relation.legacy(column)) {
          findings.push({
            index: offset + body.start,
            kind: "sql-column",
            table,
          });
        }
      }
    }

    const branches = queryBranches(
      statement.slice(body.start + 1, body.end),
      quoted.slice(body.start + 1, body.end),
    );

    for (const branch of branches) {
      if (branch.unread || branch.values) {
        continue;
      }

      if (!branch.items.some((item) => /(?:^|\.)\*\s*$/.test(item.trim()))) {
        continue;
      }

      for (const source of namedItems(branch.from)) {
        const cte = sourceCte(ctes, source, body.start + 1 + branch.fromAt);

        for (const column of BARE_COLUMNS) {
          for (const table of (
            cte || tableRelation(source.name, columns, source.schema)
          ).legacy(column)) {
            findings.push({
              index: offset + body.start,
              kind: "sql-column",
              table,
            });
          }
        }
      }
    }
  }

  for (const match of statement.matchAll(BARE_COLUMN)) {
    if (
      declarations.some(
        ([start, end]) => start <= match.index && match.index < end,
      )
    ) {
      continue;
    }

    const column = match[1].toLowerCase();

    for (const scope of scopeChain(scopes, match.index)) {
      if (
        ctes.bodies.some(
          (body) =>
            body.scope === (scope.parent ?? scope) &&
            inScope(body, match.index),
        )
      ) {
        continue;
      }

      const present = (relations.get(scope) ?? [])
        .filter(({ body }) => !body || !inScope(body, match.index))
        .map(({ relation }) => relation);

      const owners = present.filter(
        (relation) => relation.owns(column) === true,
      );

      if (owners.length > 0) {
        const tables = owners.flatMap((relation) => relation.legacy(column));

        for (const table of new Set(tables)) {
          findings.push({
            index: offset + match.index,
            kind: "sql-column",
            table,
          });
        }

        break;
      }
    }
  }

  return findings;
}

function sqlFindings(text, parsedText, writes, bareText, columns, quotedText) {
  const findings = writeFindings(parsedText, writes);

  for (const { offset, body } of sqlStatements(text, blankStrings(text))) {
    const parsed = blankStrings(body);
    const quoted = quotedText.slice(offset, offset + body.length);
    const scopes = queryScopes(parsed, quoted);
    const ctes = cteRelations(parsed, columns, scopes, quoted);
    const qualifiers = new Map();

    const bind = (name, index, relation) =>
      qualifiers.set(name, [
        ...(qualifiers.get(name) ?? []),
        { relation, scope: scopeChain(scopes, index)[0] },
      ]);

    for (const item of namedItems(body, quoted)) {
      const cte = sourceCte(ctes, item);

      if (
        !cte &&
        !item.schema &&
        !retiredTable(item) &&
        !columns?.has(item.name)
      ) {
        continue;
      }

      const relation = cte || tableRelation(item.name, columns, item.schema);

      if (item.renamed && item.alias) {
        const renamed = BARE_COLUMNS.flatMap((column) =>
          relation.legacy(column),
        );

        for (const legacy of new Set(renamed)) {
          findings.push({
            index: offset + item.index,
            kind: "sql-column",
            table: legacy,
          });
        }
      }

      bind(item.name, item.index, relation);

      if (item.alias) {
        bind(item.alias, item.index, relation);
      }
    }

    for (const derived of derivedTables(parsed, scopes)) {
      bind(
        derived.alias,
        derived.start,
        projectionRelation(parsed, derived, columns, ctes),
      );
    }

    for (const match of body.matchAll(QUALIFIED_COLUMN)) {
      const bindings = qualifiers.get(match[1].toLowerCase());

      if (!bindings) {
        continue;
      }

      const chain = scopeChain(scopes, match.index);

      const tables = nearestBindings(bindings, chain).flatMap(({ relation }) =>
        relation.legacy(match[2].toLowerCase()),
      );

      for (const table of new Set(tables)) {
        findings.push({
          index: offset + match.index,
          kind: "sql-column",
          table,
        });
      }
    }
  }

  for (const { offset, body } of sqlStatements(bareText)) {
    findings.push(
      ...bareFindings(
        offset,
        body,
        columns,
        quotedText.slice(offset, offset + body.length),
      ),
    );
  }

  return findings;
}

function embedParent(text, index) {
  let depth = 0;

  for (let i = index - 1; i >= 0; i -= 1) {
    const char = text[i];

    if (char === ")") {
      depth += 1;
    }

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

    if (`"'\``.includes(char)) {
      return null;
    }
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

    if (
      target === "profiles" &&
      (column === "profile_id" || column === "missionary_id")
    ) {
      const parent =
        embedParent(text, match.index) ?? chainTable(text, match.index);

      if (
        parent &&
        isLegacyTable(parent) &&
        LEGACY_COLUMNS[parent].includes(column)
      ) {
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

  return [
    ...dequoteIdentifiers(blankComments(text, true), true).matchAll(ROW_COLUMN),
  ].flatMap((match) =>
    columns.includes(match[3].toLowerCase())
      ? [{ kind: "trigger-row", line: lineOf(match.index), table }]
      : [],
  );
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

      if (/^(?:in|out|inout|variadic)$/i.test(words[0] ?? "")) {
        words.shift();
      }

      const type = (words.length > 1 ? words.slice(1) : words)
        .join(" ")
        .toLowerCase()
        .replaceAll('"', "")
        .replace(/%rowtype$/, "")
        .replace(/\[\]$/, "")
        .replace(new RegExp(`^${IDENT}\\.`), "");

      if (!isLegacyTable(type)) {
        continue;
      }

      rows.set(`$${position + 1}`, type);

      if (words.length > 1) {
        rows.set(words[0].toLowerCase(), type);
      }
    }

    heads.push({ start: match.index, end, rows });
  }

  return heads;
}

function sqlText(code, heads) {
  return blankRanges(
    blankStrings(code),
    heads.map((head) => [head.start, head.end]),
  );
}

function escapedText(pair, raw) {
  if (raw) {
    return pair;
  }

  return pair === "\\n" ? " \n" : blank(pair);
}

function literalText(code) {
  let quoted = "";
  let parsed = "";
  let i = 0;

  while (i < code.length) {
    const quote = code[i];

    if (quote !== "'" && quote !== '"' && quote !== "`") {
      const gap = quote === ";" || quote === "\n" ? quote : " ";
      quoted += gap;
      parsed += gap;
      i += 1;
      continue;
    }

    let content = "";

    const raw =
      quote === "`" &&
      /\bString\.raw\s*$/.test(code.slice(Math.max(0, i - 32), i));

    let j = i + 1;

    while (j < code.length && code[j] !== quote) {
      if (code[j] === "\\") {
        const pair = code.slice(j, j + 2);
        content += escapedText(pair, raw);
        j += 2;
      } else if (quote === "`" && code[j] === "$" && code[j + 1] === "{") {
        let depth = 0;
        let k = j + 1;

        for (; k < code.length; k += 1) {
          if (code[k] === "{") {
            depth += 1;
          }

          if (code[k] === "}" && --depth === 0) {
            break;
          }
        }

        content += blank(code.slice(j, k + 1));
        j = k + 1;
      } else {
        content += code[j];
        j += 1;
      }
    }

    const literal = blankComments(content.slice(0, j - i - 1), true);
    const end = j < code.length ? ";" : "";
    quoted += `;${literal}${end}`;
    parsed += `;${blankStrings(dequoteIdentifiers(literal, true))}${end}`;
    i = j + 1;
  }

  return { quoted, parsed };
}

let projectionLookups = 0;

export function countProjectionLookups(run) {
  const before = projectionLookups;
  run();

  return projectionLookups - before;
}

function statementRangeAt(statements, index) {
  let low = 0;
  let high = statements.length - 1;

  while (low <= high) {
    const middle = (low + high) >> 1;
    const { offset, body } = statements[middle];

    if (index < offset) {
      high = middle - 1;
    } else if (index > offset + body.length) {
      low = middle + 1;
    } else {
      return statements[middle];
    }
  }
}

function statementAt(statements, index) {
  return statementRangeAt(statements, index)?.body ?? "";
}

function declareSections(bare) {
  const sections = [];
  let open = -1;

  for (const match of bare.matchAll(DECLARE_OR_BEGIN)) {
    const word = match[1].toLowerCase();

    if (word === "declare" && open < 0) {
      open = match.index + match[0].length;
    }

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
    .filter((item) => !sourceCte(ctes, item))
    .map((item) => item.name)
    .filter(isLegacyTable);

  if (WHOLE_ROW.test(statement)) {
    for (const table of legacy) {
      tables.add(table);
    }
  }

  for (const star of statement.matchAll(ROW_STAR)) {
    const alias = star[1].toLowerCase();

    if (isLegacyTable(alias)) {
      tables.add(alias);
    }

    const bound = new RegExp(
      `\\b(?:from|join)\\s+${RELATION}\\s+(?:as\\s+)?${alias}\\b`,
      "i",
    ).exec(statement);

    const name = bound && relationName(bound[1]).name;

    if (name && isLegacyTable(name)) {
      tables.add(name);
    }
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
    for (const [name, table] of head.rows) {
      add(name, table);
    }
  }

  for (const section of declareSections(bare)) {
    for (const declared of section.matchAll(DECLARED_ROW)) {
      add(declared[1], declared[2].toLowerCase());
    }
  }

  for (const { body } of statements) {
    const legacy = wholeRowTables(body);

    if (legacy.length === 0) {
      continue;
    }

    for (const target of body.matchAll(RECORD_TARGET)) {
      const before = body.slice(Math.max(0, target.index - 12), target.index);

      if (target[1] && /\b(?:insert|merge)\s+$/i.test(before)) {
        continue;
      }

      for (const table of legacy) {
        add(target[1] ?? target[2], table);
      }
    }
  }

  return rows;
}

function rowVariableFindings(bare, rows, statements) {
  const findings = [];

  for (const [name, tables] of rows) {
    const escaped = name.replaceAll("$", "\\$");

    const read = new RegExp(
      `(?<![\\w.$])${escaped}\\s*\\.\\s*(${BARE_COLUMNS.join("|")})\\b`,
      "gi",
    );

    const aliased = new RegExp(
      `\\b(?:from|join|update|into|using)\\s+${RELATION}\\s+(?:as\\s+)?${escaped}\\b`,
      "i",
    );

    for (const match of bare.matchAll(read)) {
      const statement = statementRangeAt(statements, match.index);

      if (statement && aliased.test(statement.body)) {
        const scopes = queryScopes(statement.body);
        const enclosing = scopeChain(scopes, match.index - statement.offset);

        if (
          [...statement.body.matchAll(new RegExp(aliased.source, "gi"))].some(
            (binding) =>
              enclosing.includes(scopeChain(scopes, binding.index)[0]),
          )
        ) {
          continue;
        }
      }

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
    if (text[i] === ")") {
      depth += 1;
    }

    if (text[i] === "(" && --depth === 0) {
      return i;
    }
  }

  return -1;
}

function boundTables(name, statement) {
  const escaped = name.replaceAll("$", "\\$");

  const bound = new RegExp(
    `\\b(?:from|join)\\s+${RELATION}\\s+(?:as\\s+)?${escaped}\\b`,
    "i",
  ).exec(statement);

  if (bound) {
    return [relationName(bound[1]).name];
  }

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

  if (!field) {
    return null;
  }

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

    if (open < 0 || /^(?:new|old)$/.test(inner)) {
      continue;
    }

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
  return [...bare.matchAll(TYPE_REFERENCE)].flatMap((match) =>
    LEGACY_COLUMNS[match[1].toLowerCase()].includes(match[2].toLowerCase())
      ? [
          {
            index: match.index,
            kind: "sql-column",
            table: match[1].toLowerCase(),
          },
        ]
      : [],
  );
}

function quoteSqlLiteral(text) {
  const quoted = text.replaceAll("'", "''");

  return text.includes("\\")
    ? `E'${quoted.replaceAll("\\", "\\\\")}'`
    : `'${quoted}'`;
}

function quoteSqlIdent(text) {
  return SAFE_IDENT.test(text) ? text : `"${text.replaceAll('"', '""')}"`;
}

function quoteFormatValue(type, text) {
  if (type === "L") {
    return quoteSqlLiteral(text);
  }

  return type === "I" ? quoteSqlIdent(text) : text;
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

  let constant = args.every((arg) => arg.constant);
  let next = 0;

  const text = template.text.replaceAll(
    FORMAT_SPEC,
    (spec, position, minus, width, type) => {
      if (type === undefined) {
        constant = false;

        return spec;
      }

      if (type === "%") {
        return "%";
      }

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

      if (!value.constant || (value.nulled && type === "I")) {
        constant = false;
      }

      const quoted = quoteFormatValue(type, value.text);

      const unquoted = type === "L" ? "NULL" : "";
      const shown = value.nulled ? unquoted : quoted;
      const size = Number(width || 0);

      if (size > 8192) {
        constant = false;

        return shown;
      }

      return minus ? shown.padEnd(size) : shown.padStart(size);
    },
  );

  return { constant, nulled: false, text };
}

function sqlCall(name, args) {
  if (name === "format") {
    return formatCall(args);
  }

  const constant = args.every((arg) => arg.constant);
  const kept = args.filter((arg) => !arg.nulled).map((arg) => arg.text);

  if (name === "concat") {
    return { constant, nulled: false, text: kept.join("") };
  }

  const [first] = args;

  if (!first) {
    return dynamicValue([]);
  }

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

  if (args.length !== 1) {
    return dynamicValue(args.map((arg) => arg.text));
  }

  if (name === "quote_ident") {
    return first.nulled ? first : { ...first, text: quoteSqlIdent(first.text) };
  }

  if (!first.nulled) {
    return { ...first, text: quoteSqlLiteral(first.text) };
  }

  if (name === "quote_nullable") {
    return { ...first, nulled: false, text: "NULL" };
  }

  return first;
}

function readLiteral(text, from, conforming, limit = text.length) {
  const first = sqlLexemeAt(text, from, limit);

  if (!first || (first.kind !== "string" && first.kind !== "dollar")) {
    return null;
  }

  if (first.kind === "dollar") {
    return {
      closed: first.closed,
      end: first.end,
      mode: "dollar",
      raw: text.slice(first.contentStart, first.contentEnd),
      value: first.closed
        ? text.slice(first.contentStart, first.contentEnd)
        : null,
    };
  }

  const { mode } = first;
  const pieces = [text.slice(first.contentStart, first.contentEnd)];
  let { closed, end } = first;
  let refused = false;

  while (closed) {
    SQL_CONTINUATION.lastIndex = end;

    if (!SQL_CONTINUATION.test(text)) {
      break;
    }

    const next = SQL_CONTINUATION.lastIndex;

    if (next >= limit) {
      break;
    }

    if (text[next] !== "'") {
      const prefixed = sqlLexemeAt(text, next, limit);

      if (prefixed?.kind === "string") {
        refused = true;
        ({ closed, end } = prefixed);
      }

      break;
    }

    const piece = quotedEnd(text, next + 1, "'", mode === "escape", limit);
    pieces.push(text.slice(next + 1, piece.closed ? piece.end - 1 : piece.end));
    ({ closed, end } = piece);
  }

  let escape = "\\";

  if (mode === "unicode" && closed) {
    const clause = uescapeAt(text, end);
    ({ escape, end } = clause);
  }

  const raw = pieces.join("");
  let value = null;

  if (closed && !refused) {
    if (mode === "escape") {
      const decoded = pieces.map(decodeEscapeString);

      if (!decoded.includes(null)) {
        value = decoded.join("");
      }
    }

    if (mode === "unicode" && conforming) {
      value = decodeUnicodeString(raw, escape, "'");
    }

    if (mode === "plain" && (conforming || !raw.includes("\\"))) {
      value = raw.replaceAll("''", "'");
    }
  }

  return { closed, end, mode, raw, value };
}

function sqlExpression(source, conforming) {
  let at = 0;

  const read = (pattern) => {
    pattern.lastIndex = gapEnd(source, at);
    const match = pattern.exec(source);

    if (match) {
      at = pattern.lastIndex;
    }

    return match;
  };

  const known = (text) => ({ constant: true, nulled: false, text });

  const literal = () => {
    const found = readLiteral(source, gapEnd(source, at), conforming);

    if (found) {
      at = found.end;
    }

    return found;
  };

  const atBoundary = (nested) => {
    const next = gapEnd(source, at);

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

      if (depth === 0 && source.startsWith("||", at)) {
        break;
      }

      if (depth === 0 && nested && (char === "," || char === ")")) {
        break;
      }

      const lexeme = LEXEME_FIRST.test(char) ? sqlLexemeAt(source, at) : null;

      if (lexeme) {
        const found = readLiteral(source, at, conforming);

        if (found && found.value !== null) {
          literals.push(found.value);
        }

        at = found?.end ?? lexeme.end;
        continue;
      }

      at += 1;

      if (char === "(") {
        depth += 1;
      }

      if (char === ")") {
        depth = Math.max(0, depth - 1);
      }
    }

    return dynamicValue(literals);
  };

  let concatenation = null;

  const callValue = (name) => {
    const args = [];

    if (read(SQL_CLOSE)) {
      return sqlCall(name, args);
    }

    args.push(concatenation(true));

    while (read(SQL_COMMA)) {
      args.push(concatenation(true));
    }

    return read(SQL_CLOSE) ? sqlCall(name, args) : null;
  };

  const primary = () => {
    const found = literal();

    if (found) {
      return found.value === null ? dynamicValue([]) : known(found.value);
    }

    const number = read(SQL_NUMBER);

    if (number) {
      return known(number[0].replace(/^0+(?=\d)/, ""));
    }

    if (read(SQL_NULL)) {
      return { constant: true, nulled: true, text: "" };
    }

    const call = read(SQL_CALL);

    if (call) {
      return callValue(call[1].toLowerCase());
    }

    if (!read(SQL_OPEN)) {
      return null;
    }

    const inner = concatenation(true);

    return read(SQL_CLOSE) ? inner : null;
  };

  const operand = (nested) => {
    const start = at;
    let result = primary();

    for (let cast = result && read(SQL_CAST); cast; cast = read(SQL_CAST)) {
      if (!TEXT_CAST.test(cast[1])) {
        result = dynamicValue(result.nulled ? [] : [result.text]);
      }
    }

    if (result && atBoundary(nested)) {
      return result;
    }

    at = start;

    return skip(nested);
  };

  concatenation = (nested) => {
    const parts = [operand(nested)];

    while (read(SQL_CONCAT)) {
      parts.push(operand(nested));
    }

    return {
      constant: parts.every((part) => part.constant),
      nulled: parts.some((part) => part.nulled),
      text: parts.map((part) => part.text).join(""),
    };
  };

  const result = concatenation(false);

  return { constant: result.constant && !result.nulled, text: result.text };
}

function conformingStrings(text) {
  if (!SCS_SETTING.test(text)) {
    return true;
  }

  const code = blankComments(text, true);

  const rest = code.replaceAll(
    /\bSET\s+(?:(?:local|session)\s+)?standard_conforming_strings\s*(?:=|to\b)\s*(?:'on'|on\b|'true'|true\b|'1'|1\b)/gi,
    "",
  );

  return !SCS_SETTING.test(rest);
}

function expressionEnd(code, start) {
  let depth = 0;
  let i = start;

  while (i < code.length) {
    const char = code[i];
    const lexeme = LEXEME_FIRST.test(char) ? sqlLexemeAt(code, i) : null;

    if (lexeme) {
      i = lexeme.end;
      continue;
    }

    if (char === "(") {
      depth += 1;
    }

    if (char === ")") {
      depth -= 1;
    }

    EXPRESSION_KEYWORD_END.lastIndex = i;

    const keyword =
      !/[\w$]/.test(code[i - 1] ?? "") && EXPRESSION_KEYWORD_END.test(code);

    if (depth === 0 && (char === ";" || keyword)) {
      return i;
    }

    i += 1;
  }

  return code.length;
}

function isDynamicSqlCall(masked, match) {
  const before = masked.slice(
    masked.lastIndexOf(";", match.index) + 1,
    match.index,
  );

  const after = masked.slice(match.index + match[0].length);

  if (
    /^\s+(?:function|procedure)\b/i.test(after) &&
    /\bcreate\s+(?:or\s+replace\s+)?(?:(?:constraint|event)\s+)?trigger\b/i.test(
      before,
    )
  ) {
    return false;
  }

  return !(/^\s+on\b/i.test(after) && /\b(?:grant|revoke)\b/i.test(before));
}

function executeSites(text, conforming, depth = 0) {
  if (!conforming && text.includes("\\") && /\bexecute\b/i.test(text)) {
    return [{ index: text.search(/\bexecute\b/i), ...dynamicValue([]) }];
  }

  const masked = blankStrings(blankComments(text, true));

  return [...masked.matchAll(DYNAMIC_SQL)].flatMap((match) => {
    if (!isDynamicSqlCall(masked, match)) {
      return [];
    }

    const start = match.index + match[0].length;

    const site = sqlExpression(
      text.slice(start, expressionEnd(text, start)),
      conforming,
    );

    if (site.constant && /\bexecute\b/i.test(site.text)) {
      site.constant =
        depth < 16 &&
        executeSites(site.text, conforming, depth + 1).every(
          (inner) => inner.constant,
        );
    }

    return [{ index: match.index, ...site }];
  });
}

function dynamicFindings(text, columns, conforming, scan) {
  const findings = [];

  for (const site of executeSites(text, conforming)) {
    if (site.text.trim() === "") {
      continue;
    }

    for (const finding of scan(site.text, columns, conforming)) {
      findings.push({
        index: site.index,
        kind: "dynamic-sql",
        table: finding.table,
      });
    }
  }

  return findings;
}

function sqlScan(text, columns, conforming) {
  const comments = blankComments(text, true);
  const code = dequoteIdentifiers(comments, true);
  const parsed = sqlText(code, []);
  const writes = writeHeads(parsed);

  const bare = blankRanges(
    parsed,
    writes.flatMap((write) => write.targets),
  );

  return [
    ...sqlFindings(code, parsed, writes, bare, columns, comments),
    ...dynamicFindings(text, columns, conforming, sqlScan),
    ...typeReferenceFindings(bare),
  ];
}

function catalogColumns(input) {
  if (!input) {
    return null;
  }

  const entries = input instanceof Map ? [...input] : Object.entries(input);

  const catalog = new Map(
    entries.map(([table, names]) => [table, new Set(names)]),
  );

  for (const [table, names] of entries) {
    if (!table.includes(".")) {
      continue;
    }

    const name = table.slice(table.lastIndexOf(".") + 1);
    const seen = catalog.get(name);
    catalog.set(
      name,
      seen
        ? new Set([...names].filter((column) => seen.has(column)))
        : catalog.get(table),
    );
  }

  return catalog;
}

export function scanText(relativePath, text, options = {}) {
  const sql = relativePath.endsWith(".sql");
  const columns = catalogColumns(options.columns);
  const comments = blankComments(text, sql);
  const code = sql ? dequoteIdentifiers(comments, true) : comments;
  const heads = sql ? routineHeads(code) : [];

  const { quoted, parsed } = sql
    ? { quoted: comments, parsed: sqlText(code, heads) }
    : literalText(code);

  const sqlCode = sql ? code : parsed;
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

  if (!sql) {
    findings.push(
      ...columnHintFindings(code),
      ...chainFindings(code),
      ...embedFindings(code),
    );
  }

  findings.push(
    ...sqlFindings(sqlCode, parsed, writes, bare, columns, quoted),
    ...compositeFindings(bare, rows, statements),
  );

  if (sql) {
    findings.push(
      ...dynamicFindings(text, columns, conformingStrings(text), sqlScan),
      ...rowVariableFindings(bare, rows, statements),
      ...typeReferenceFindings(bare),
    );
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

      if (seen.has(key)) {
        return false;
      }

      seen.add(key);

      return true;
    });
}

export function dynamicSqlSites(text) {
  const lineOf = lineFinder(text);

  return executeSites(text, conformingStrings(text)).map((site) => ({
    constant: site.constant,
    line: lineOf(site.index),
  }));
}

const CALL_VIEWS = new Map();
const CALL_DEPTH = 16;
const UNREAD_NAME = "\u0001";

function shownName(name) {
  if (name === null) {
    return UNREAD_NAME;
  }

  return LOWER_NAME.test(name) ? name : "x";
}

function callView(text, conforming) {
  const key = `${conforming ? "1" : "0"}${text}`;
  const cached = CALL_VIEWS.get(key);

  if (cached) {
    return cached;
  }

  const parts = [];
  const nested = [];
  let refused = 0;
  let last = 0;
  const starts = new RegExp(LEXEME_START.source, "g");

  for (let match = starts.exec(text); match; match = starts.exec(text)) {
    const lexeme = sqlLexemeAt(text, match.index);

    if (!lexeme) {
      starts.lastIndex = match.index + 1;
      continue;
    }

    let { end } = lexeme;
    let shown = "";

    if (lexeme.kind === "identifier") {
      let name = null;
      const raw = text.slice(lexeme.contentStart, lexeme.contentEnd);

      if (lexeme.mode === "unicode") {
        const clause = lexeme.closed ? uescapeAt(text, end) : null;
        end = clause?.end ?? end;
        name = clause ? decodeUnicodeString(raw, clause.escape, '"') : null;
      } else if (lexeme.closed) {
        name = raw.replaceAll('""', '"');
      }

      shown = shownName(name);
    }

    if (lexeme.kind === "string" || lexeme.kind === "dollar") {
      const found = readLiteral(text, lexeme.start, conforming);
      end = found.end;
      shown = "0";

      if (found.value !== null) {
        nested.push(found.value);
      } else if (!found.closed) {
        nested.push(found.raw);
      } else if (found.mode !== "bit") {
        refused += 1;
      }
    }

    parts.push(
      text.slice(last, lexeme.start),
      shown.padEnd(end - lexeme.start, " "),
    );
    last = end;
    starts.lastIndex = end;
  }

  parts.push(text.slice(last));

  if (/\bexecute\b/i.test(text)) {
    for (const site of executeSites(text, conforming)) {
      if (site.constant && !nested.includes(site.text)) {
        nested.push(site.text);
      }
    }
  }

  const view = { code: parts.join(""), nested, refused };

  if (CALL_VIEWS.size >= 64) {
    CALL_VIEWS.clear();
  }

  CALL_VIEWS.set(key, view);

  return view;
}

function argumentCount(code, open) {
  const closes = [];
  let commas = 0;
  let empty = true;

  for (let i = open + 1; i < code.length; i += 1) {
    const char = code[i];

    if (char === ")" && closes.length === 0) {
      if (!empty) {
        return commas + 1;
      }

      return commas ? null : 0;
    }

    if (char === "(" || char === "[") {
      closes.push(char === "(" ? ")" : "]");
    }

    if ((char === ")" || char === "]") && closes.pop() !== char) {
      return null;
    }

    if (char === "," && closes.length === 0) {
      if (empty) {
        return null;
      }

      commas += 1;
      empty = true;
      continue;
    }

    if (!/\s/.test(char)) {
      empty = false;
    }
  }

  return null;
}

function callsIn(text, call, conforming, depth) {
  if (depth > CALL_DEPTH) {
    return [null];
  }

  const view = callView(text, conforming);

  const arities = [...view.code.matchAll(call)].map((match) =>
    argumentCount(view.code, match.index + match[0].length - 1),
  );

  for (const value of view.nested) {
    arities.push(...callsIn(value, call, conforming, depth + 1));
  }

  for (let i = 0; i < view.refused; i += 1) {
    arities.push(null);
  }

  return arities;
}

export function callArities(text, schema, name, conforming = true) {
  if ((!conforming || !conformingStrings(text)) && text.includes("\\")) {
    return [null];
  }

  const word = (value) => `(?:${value.toLowerCase()}|${UNREAD_NAME})`;

  const call = new RegExp(
    `(?<![\\w$".${UNREAD_NAME}])(?:(?:[a-z_][\\w$]*\\s*\\.\\s*)?${word(schema)}\\s*\\.\\s*)?${word(name)}\\s*\\(`,
    "gi",
  );

  return callsIn(text, call, conforming, 0);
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

    if (reference) {
      used.add(reference);
    }

    return !reference;
  });

  const stale = open.filter((reference) => !used.has(reference));

  return { stale, unallowed };
}

function trackedFiles(root) {
  const result = spawnSync("git", ["ls-files", "-z"], {
    cwd: root,
    env: repositoryGitEnvironment(),
    encoding: "utf-8",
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
      [...BARE_COLUMNS, 'u&"'].join("|"),
      "--",
      ...SCANNED_ROOTS,
    ],
    {
      cwd: root,
      env: repositoryGitEnvironment(),
      encoding: "utf-8",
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
    if (!relativePath.endsWith(".sql") && !naming.has(relativePath)) {
      continue;
    }

    const text = readFileSync(path.join(root, relativePath), "utf-8");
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

if (invokedDirectly(import.meta.url)) {
  main();
}
