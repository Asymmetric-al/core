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
    path: "packages/api/src/admin/locations/index.ts",
    kinds: ["fk-hint"],
    reason:
      "Wave 3 owns the locations rewrite; it moves off missionaries.profile_id before the contract drop.",
  },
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
const NAMED_TABLE =
  /\b(?:from|join|update|into)\s+(?:only\s+)?(?:[a-z_][a-z0-9_]*\.)?([a-z_][a-z0-9_]*)\b(?:\s+(?:as\s+)?[a-z_][a-z0-9_]*)?((?:\s*,\s*(?:[a-z_][a-z0-9_]*\.)?[a-z_][a-z0-9_]*(?:\s+(?:as\s+)?[a-z_][a-z0-9_]*)?)*)/gi;
const LIVE_ON_LEGACY_TABLE = Object.freeze({
  tenant_id: ["donors", "missionaries"],
});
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

function sqlFindings(text) {
  const findings = [];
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
    findings.push(...unqualifiedFindings(offset, body, written));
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

function blankStrings(statement) {
  return statement.replace(/'(?:[^']|'')*'/g, blank);
}

function namedTables(statement) {
  const tables = new Set();
  for (const match of statement.matchAll(NAMED_TABLE)) {
    tables.add(match[1].toLowerCase());
    for (const listed of match[2].matchAll(
      /,\s*(?:[a-z_][a-z0-9_]*\.)?([a-z_][a-z0-9_]*)/gi,
    )) {
      tables.add(listed[1].toLowerCase());
    }
  }
  return tables;
}

function unqualifiedFindings(offset, body, written) {
  const statement = blankStrings(body);
  const tables = namedTables(statement);
  const legacy = [...tables].filter((table) => table in LEGACY_COLUMNS);
  if (legacy.length === 0 || legacy.length !== tables.size) return [];
  const findings = [];
  for (const table of legacy) {
    for (const column of LEGACY_COLUMNS[table]) {
      if (written.has(table)) continue;
      const shared = (LIVE_ON_LEGACY_TABLE[column] ?? []).some((other) =>
        tables.has(other),
      );
      if (shared) continue;
      const bare = new RegExp(
        `(?<![\\w.$"])(?<!\\bas\\s+)${column}(?![\\w$"])`,
        "gi",
      );
      for (const match of statement.matchAll(bare)) {
        findings.push({
          index: offset + match.index,
          kind: "sql-column",
          table,
        });
      }
    }
  }
  return findings;
}

export function scanText(relativePath, text) {
  const sql = relativePath.endsWith(".sql");
  const code = blankComments(text, sql);
  const findings = [];
  for (const match of code.matchAll(FK_HINT)) {
    findings.push({ index: match.index, kind: "fk-hint", table: match[1] });
  }
  if (!sql) findings.push(...columnHintFindings(code));
  if (!sql) findings.push(...chainFindings(code));
  findings.push(...sqlFindings(code));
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
