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
  ["float", "double precision"],
  ["decimal", "numeric"],
  ["varchar", "character varying"],
  ["char", "character"],
  ["bpchar", "character"],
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

const PLAIN_LOWER_IDENTIFIER = /^[a-z_][a-z0-9_$]*$/;

function quotedPart(name) {
  return PLAIN_LOWER_IDENTIFIER.test(name)
    ? name
    : `"${name.replace(/"/g, '""')}"`;
}

function readQuoted(text, start) {
  let name = "";
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === '"' && text[i + 1] === '"') {
      name += '"';
      i += 2;
    } else if (text[i] === '"') {
      return { name, end: i + 1 };
    } else {
      name += text[i];
      i += 1;
    }
  }
  return { name, end: i };
}

export function foldIdentifiers(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === '"') {
      const { name, end } = readQuoted(text, i);
      out += quotedPart(name);
      i = end;
    } else {
      out += text[i].toLowerCase();
      i += 1;
    }
  }
  return out;
}

export function normalizeQualifiedName(raw) {
  const parts = [];
  let current = "";
  let i = 0;
  const text = raw.trim();
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      const { name, end } = readQuoted(text, i);
      current += quotedPart(name);
      i = end;
    } else if (ch === ".") {
      parts.push(current);
      current = "";
      i += 1;
    } else if (/\s/.test(ch)) {
      i += 1;
    } else {
      current += ch.toLowerCase();
      i += 1;
    }
  }
  parts.push(current);
  return parts.join(".");
}

export function extractBalancedParens(text, openIndex) {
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

export function splitTopLevelCommas(text) {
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

function floatPrecisionType(text) {
  return text.replace(
    /(^|[^A-Za-z0-9_$"])float\s*\(\s*(\d+)\s*\)/gi,
    (_match, before, precision) =>
      `${before}${Number(precision) <= 24 ? "real" : "double precision"}`,
  );
}

function cleanTypeText(rawType) {
  return foldIdentifiers(
    floatPrecisionType(rawType)
      .replace(/\([^)]*\)/g, "")
      .replace(/\s+ARRAY(?:\s*\[\s*\d*\s*\])?/gi, "[]")
      .replace(/\s*\[\s*\d*\s*\]/g, "[]"),
  )
    .replace(/\s*\.\s*/g, ".")
    .replace(/\s+/g, " ")
    .trim();
}

function splitArraySuffix(cleaned) {
  let base = cleaned;
  let isArray = false;
  while (base.endsWith("[]")) {
    isArray = true;
    base = base.slice(0, -2).trim();
  }
  return { base, arraySuffix: isArray ? "[]" : "" };
}

export function normalizeSqlType(rawType) {
  const { base, arraySuffix } = splitArraySuffix(cleanTypeText(rawType));
  const unqualified = base.replace(/^(?:pg_catalog|public)\./, "");
  const canonical = SQL_TYPE_ALIASES.get(unqualified) ?? unqualified;
  return `${canonical}${arraySuffix}`;
}

export function normalizeParameterType(rawParam) {
  let text = stripTopLevelDefault(rawParam).trim();
  if (!text) return null;

  const modeMatch = /^(INOUT|IN|OUT|VARIADIC)\b\s*/i.exec(text);
  if (modeMatch) {
    if (modeMatch[1].toUpperCase() === "OUT") {
      return null;
    }
    text = text.slice(modeMatch[0].length).trim();
  }

  const { base: cleaned, arraySuffix } = splitArraySuffix(cleanTypeText(text));
  if (!cleaned) return null;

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

export function normalizeArgList(argsText) {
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

export const QUALIFIED_NAME_SOURCE =
  '(?:(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)\\s*\\.\\s*)?(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)';
