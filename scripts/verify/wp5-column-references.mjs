// AL-2678 WP5-Expand guard. Release 12 drops profiles.role, profiles.tenant_id,
// donors.profile_id and missionaries.profile_id; Release 11 must leave no live
// reader or writer of them outside migration history and the retirement list.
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

// Each entry names one file and the finding kinds it may still carry until
// the Release 12 contract drop. An entry that no longer matches fails the run.
export const RELEASE_12_RETIREMENT_LIST = Object.freeze([
  {
    path: "packages/api/src/admin/locations/index.ts",
    kinds: ["fk-hint"],
    reason:
      "Wave 3 owns the locations rewrite; it moves off missionaries.profile_id before the contract drop.",
  },
  {
    path: "packages/graphql/handler.ts",
    kinds: ["chain", "fk-hint"],
    reason:
      "Lane C1 retires the GraphQL handler, the last caller of the retired workspace writers.",
  },
]);

const FK_HINT =
  /\b(donors_profile_id_fkey|missionaries_profile_id_fkey|profiles_tenant_id_fkey)\b/g;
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

// Replaces comments with spaces, keeping offsets and line numbers.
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

// The call chain after `start`: it ends at `;`, at a top-level comma, or where
// an enclosing bracket closes.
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

// Local helpers such as `const donorsOfTenant = () => client.from("donors")`
// make their own call sites roots of the same table.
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
    for (const match of body.matchAll(SQL_WRITE)) {
      const table = match[2].toLowerCase();
      const rest = body.slice(match.index + match[0].length);
      const scope = /^update$/i.test(match[1])
        ? rest.split(/\b(where|from|returning)\b/i)[0]
        : rest.split(/\b(select|values|on\s+conflict)\b/i)[0];
      if (columnPattern(table).test(scope)) {
        findings.push({
          index: offset + match.index,
          kind: "sql-write",
          table,
        });
      }
    }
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

export function scanText(relativePath, text) {
  const sql = relativePath.endsWith(".sql");
  const code = blankComments(text, sql);
  const findings = [];
  for (const match of code.matchAll(FK_HINT)) {
    findings.push({ index: match.index, kind: "fk-hint", table: match[1] });
  }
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
