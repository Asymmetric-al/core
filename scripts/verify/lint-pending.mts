import { constants } from "node:buffer";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const pendingPath = "tooling/quality/pending.json";
const parityPath = "tooling/quality/eslint-parity.json";
const countsFile = path.join(
  root,
  "openspec/changes/adopt-ultracite-quality-toolchain/lint-counts.json",
);
const maxBuffer = constants.MAX_STRING_LENGTH;

type Pending = {
  rule: string;
  workspace?: string;
  task: string;
  count: number;
};
type Count = { rule: string; workspace: string; scope: string; count: number };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parsePending(value: unknown): Pending[] {
  if (!Array.isArray(value))
    throw new Error("Expected an array of pending rules");
  const scopes = new Map<string, Set<string>>();
  return value.map((item: unknown, index) => {
    if (!record(item)) throw new Error(`Invalid pending entry ${index + 1}`);
    const { rule, workspace, task, count } = item;
    if (
      Object.keys(item).some(
        (key) => !["rule", "workspace", "task", "count"].includes(key),
      ) ||
      typeof rule !== "string" ||
      !/^[a-z][\w-]*\/[a-z][\w-]*$/.test(rule) ||
      typeof task !== "string" ||
      !/^RS-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(task) ||
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count <= 0 ||
      (workspace !== undefined &&
        (typeof workspace !== "string" ||
          !/^(?:\(root\)|\.?[a-z0-9][\w-]*|(?:apps|packages|tooling)\/[a-z0-9][\w-]*)$/.test(
            workspace,
          )))
    )
      throw new Error(
        `Malformed pending entry ${index + 1}: ${JSON.stringify(item)}`,
      );
    const seen = scopes.get(rule) ?? new Set<string>();
    const key = workspace ?? "*";
    if (seen.has(key) || seen.has("*") || (key === "*" && seen.size > 0))
      throw new Error(`Overlapping entry: ${rule} ${key}`);
    seen.add(key);
    scopes.set(rule, seen);
    return {
      rule,
      ...(workspace === undefined ? {} : { workspace }),
      task,
      count,
    };
  });
}

export function overlapsParity(
  workspace: string | undefined,
  globs: readonly string[],
): boolean {
  return globs.some((glob) => {
    const head = glob.slice(0, glob.search(/[*?[{]|$/));
    if (workspace === undefined) return true;
    if (workspace === "(root)") return !head.includes("/");
    const scope = `${workspace}/`;
    return head.startsWith(scope) || scope.startsWith(head);
  });
}

export const oneTimeAdditions: readonly Pending[] = [
  {
    rule: "eslint/no-unused-vars",
    workspace: "scripts",
    task: "RS-scripts",
    count: 6,
  },
  {
    rule: "eslint/no-unused-vars",
    workspace: "tests",
    task: "RS-tests",
    count: 57,
  },
  {
    rule: "react/exhaustive-deps",
    workspace: "tests",
    task: "RS-tests",
    count: 2,
  },
  {
    rule: "react/globals",
    workspace: "packages/database",
    task: "RS-react",
    count: 5,
  },
  {
    rule: "react/globals",
    workspace: "tests",
    task: "RS-tests",
    count: 4,
  },
  {
    rule: "react/immutability",
    workspace: "packages/ui",
    task: "RS-react",
    count: 6,
  },
  {
    rule: "react/immutability",
    workspace: "tests",
    task: "RS-tests",
    count: 6,
  },
  {
    rule: "react/preserve-manual-memoization",
    workspace: "packages/ui",
    task: "RS-react",
    count: 4,
  },
  {
    rule: "react/purity",
    workspace: "packages/lib",
    task: "RS-react",
    count: 2,
  },
  {
    rule: "react/refs",
    workspace: "packages/missionary",
    task: "RS-react",
    count: 1,
  },
  {
    rule: "react/refs",
    workspace: "packages/ui",
    task: "RS-react",
    count: 8,
  },
  {
    rule: "react/set-state-in-effect",
    workspace: "packages/auth",
    task: "RS-react",
    count: 1,
  },
  {
    rule: "react/set-state-in-effect",
    workspace: "packages/database",
    task: "RS-react",
    count: 1,
  },
  {
    rule: "react/set-state-in-effect",
    workspace: "packages/lib",
    task: "RS-react",
    count: 4,
  },
  {
    rule: "react/set-state-in-effect",
    workspace: "packages/ui",
    task: "RS-react",
    count: 7,
  },
  {
    rule: "react/set-state-in-effect",
    workspace: "tests",
    task: "RS-tests",
    count: 2,
  },
  {
    rule: "react/static-components",
    workspace: "packages/database",
    task: "RS-react",
    count: 1,
  },
  {
    rule: "react/use-memo",
    workspace: "packages/ui",
    task: "RS-react",
    count: 1,
  },
  {
    rule: "typescript/no-explicit-any",
    workspace: "tests",
    task: "RS-tests",
    count: 185,
  },
];

export function readPending(): Pending[] {
  try {
    return parsePending(
      JSON.parse(readFileSync(path.join(root, pendingPath), "utf8")),
    );
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return [];
    throw error;
  }
}

export function countFindings(report: unknown): Count[] {
  if (
    !record(report) ||
    typeof report.number_of_files !== "number" ||
    report.number_of_files < 1 ||
    !Array.isArray(report.diagnostics)
  )
    throw new Error("Expected a nonempty Oxlint JSON audit");
  const counts = new Map<string, Count>();
  for (const item of report.diagnostics) {
    if (
      !record(item) ||
      typeof item.code !== "string" ||
      typeof item.filename !== "string"
    )
      throw new Error(
        `Unclassified Oxlint diagnostic: ${JSON.stringify(item)}`,
      );
    const native =
      typeof item.url === "string" &&
      /^https:\/\/oxc\.rs\/docs\/guide\/usage\/linter\/rules\/([\w-]+)\/([\w-]+)\.html$/.exec(
        item.url,
      );
    const names = native || /^([\w-]+)\(([\w-]+)\)$/.exec(item.code);
    if (!names?.[1] || !names[2])
      throw new Error(`Unclassified Oxlint rule: ${item.code}`);
    const rule = `${names[1].replaceAll("_", "-")}/${names[2]}`;
    const file = item.filename.replaceAll("\\", "/").replace(/^\.\//, "");
    const [first, second] = file.split("/");
    if (
      !first ||
      path.posix.isAbsolute(file) ||
      /^(?:[a-z]:|\.\.(?:\/|$))/i.test(file)
    )
      throw new Error(`Expected repository-relative path: ${file}`);
    const workspace = !second
      ? "(root)"
      : ["apps", "packages", "tooling"].includes(first)
        ? `${first}/${second}`
        : first;
    const scope = /(?:^|\/)(?:tests|__tests__)\/|\.(?:test|spec)\./.test(file)
      ? "tests"
      : first === "apps" || first === "packages"
        ? "product"
        : "scripts";
    const key = `${rule}\t${workspace}\t${scope}`;
    const row = counts.get(key) ?? { rule, workspace, scope, count: 0 };
    row.count += 1;
    counts.set(key, row);
  }
  return [...counts]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, row]) => row);
}

export function pendingProblems(
  entries: Pending[],
  policy: ReadonlySet<string>,
  parity: ReadonlyMap<string, readonly string[]>,
  counts: Count[],
  base?: Pending[],
  baseParity: ReadonlySet<string> = new Set(),
  additions: readonly Pending[] = [],
): string[] {
  const problems: string[] = [];
  for (const entry of entries) {
    const label = `${entry.rule} (${entry.workspace ?? "all workspaces"})`;
    const paths = parity.get(entry.rule);
    if (paths && overlapsParity(entry.workspace, paths))
      problems.push(
        `Parity rule cannot be pending on its parity paths: ${label}`,
      );
    else if (!policy.has(entry.rule))
      problems.push(`Rule not in the policy: ${label}`);
    else if (
      !counts.some(
        (row) =>
          row.rule === entry.rule &&
          (!entry.workspace || row.workspace === entry.workspace),
      )
    )
      problems.push(`Delete clean pending entry: ${label}`);
    if (
      !base ||
      base.some(
        (old) =>
          old.rule === entry.rule &&
          (!old.workspace || old.workspace === entry.workspace),
      )
    )
      continue;
    const addition = additions.find(
      (item) =>
        item.rule === entry.rule &&
        entry.workspace !== undefined &&
        item.workspace === entry.workspace &&
        item.task === entry.task,
    );
    if (!addition || !baseParity.has(entry.rule)) {
      problems.push(`Pending entry added or widened: ${label}`);
      continue;
    }
    const measured = counts
      .filter(
        (row) => row.rule === entry.rule && row.workspace === entry.workspace,
      )
      .reduce((total, row) => total + row.count, 0);
    if (entry.count > addition.count || measured > addition.count)
      problems.push(
        `One-time pending entry exceeds its ceiling of ${addition.count}: ${label}`,
      );
  }
  for (const row of additions)
    if (
      !entries.some(
        (entry) =>
          entry.rule === row.rule &&
          entry.workspace === row.workspace &&
          entry.task === row.task,
      )
    )
      problems.push(
        `Delete the one-time row whose entry is gone: ${row.rule} (${row.workspace ?? "all workspaces"}) ${row.task}`,
      );
  return problems;
}

function git(...args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer,
    shell: false,
  }).trimEnd();
}

function isOxlintMapped(
  item: unknown,
): item is { mapping: { kind: "oxlint"; name: string } } {
  return (
    record(item) &&
    record(item.mapping) &&
    item.mapping.kind === "oxlint" &&
    typeof item.mapping.name === "string"
  );
}

function parityNames(value: unknown) {
  const names = new Set<string>();
  if (!record(value) || !Array.isArray(value.rules)) return names;
  for (const item of value.rules)
    if (isOxlintMapped(item)) names.add(item.mapping.name);
  return names;
}

function baseline(ref: string) {
  const revision = git(
    "merge-base",
    "HEAD",
    git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`),
  );
  const parity = git("ls-tree", "--name-only", revision, "--", parityPath)
    ? parityNames(JSON.parse(git("show", `${revision}:${parityPath}`)))
    : new Set<string>();
  if (git("ls-tree", "--name-only", revision, "--", pendingPath))
    return {
      entries: parsePending(
        JSON.parse(git("show", `${revision}:${pendingPath}`)),
      ),
      parity,
    };
  return {
    entries: git("log", "-1", "--format=%H", revision, "--", pendingPath)
      ? []
      : undefined,
    parity,
  };
}

function writeCounts(content: string) {
  mkdirSync(path.dirname(countsFile), { recursive: true });
  const temporary = `${countsFile}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content, { flag: "wx" });
    renameSync(temporary, countsFile);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function isCountRow(row: unknown): row is Count {
  return (
    record(row) &&
    typeof row.rule === "string" &&
    typeof row.workspace === "string" &&
    typeof row.scope === "string" &&
    typeof row.count === "number" &&
    Number.isSafeInteger(row.count) &&
    row.count > 0
  );
}

function indexCounts(rows: unknown) {
  if (!Array.isArray(rows))
    throw new TypeError("Expected an array of count rows");
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (!isCountRow(row)) throw new Error("Malformed lint count row");
    const key = [row.rule, row.workspace, row.scope].join("\t");
    if (counts.has(key)) throw new Error(`Duplicate lint count row: ${key}`);
    counts.set(key, row.count);
  }
  return counts;
}

function checkCounts(rows: Count[]) {
  if (!existsSync(countsFile)) {
    throw new Error(`Missing ${countsFile}; run --write`);
  }
  const saved: unknown = JSON.parse(readFileSync(countsFile, "utf-8"));
  if (!record(saved)) throw new Error("Invalid lint-counts.json");
  const before = indexCounts(saved.counts);
  const after = indexCounts(rows);
  const changes = [...new Set([...before.keys(), ...after.keys()])]
    .sort()
    .filter((key) => before.get(key) !== after.get(key));
  if (changes.length) {
    const preview = changes
      .slice(0, 5)
      .map(
        (key) => `${key}: ${before.get(key) ?? 0} -> ${after.get(key) ?? 0}`,
      );
    console.error(
      [`lint-counts.json differs in ${changes.length} rows:`, ...preview].join(
        "\n",
      ),
    );
    return 1;
  }
  console.log(`lint-counts.json is current (${rows.length} rows).`);
  return 0;
}

function cleanRevision() {
  const revision = git("rev-parse", "HEAD");
  const recordPath = path.relative(root, countsFile).split(path.sep).join("/");
  const dirty = git(
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    "--untracked-files=no",
    "--",
    ".",
    `:(exclude)${recordPath}`,
  )
    .split("\0")
    .filter(Boolean)
    .map((entry) => entry.slice(3));
  if (dirty.length)
    throw new Error(
      `Cannot stamp a revision with dirty tracked files:\n${dirty.join("\n")}`,
    );
  return revision;
}

async function main(args: string[]) {
  const snapshot =
    args.length === 1 &&
    ["--counts", "--check", "--write"].includes(args[0] ?? "");
  if (
    args.length &&
    !snapshot &&
    !(args.length === 2 && args[0] === "--base" && args[1])
  )
    throw new Error(
      "Run: node scripts/verify/lint-pending.mts [--base <ref> | --counts | --check | --write]",
    );
  const revision =
    snapshot && args[0] !== "--check" ? cleanRevision() : undefined;
  process.env.CORE_LINT_AUDIT_PENDING = "1";
  const { policyRules, parityPaths } = await import("../../oxlint.config.mts");
  const entries = readPending();
  const base = snapshot
    ? undefined
    : baseline(
        args[1] ??
          (process.env.GITHUB_BASE_REF
            ? `origin/${process.env.GITHUB_BASE_REF}`
            : "origin/develop"),
      );
  const command = ["tooling/quality/lint.mts", "--typed", "--format", "json"];
  const audit = spawnSync(process.execPath, command, {
    cwd: root,
    encoding: "utf8",
    maxBuffer,
    shell: false,
  });
  if (audit.error) throw audit.error;
  if (audit.status !== 0 && audit.status !== 1)
    throw new Error(
      `Typed lint audit failed (${audit.signal ?? audit.status}): ${audit.stderr || audit.stdout.slice(0, 2000)}`,
    );
  const counts = countFindings(JSON.parse(audit.stdout));
  if ((audit.status === 1) !== counts.length > 0)
    throw new Error(
      "Inconsistent typed lint audit status and diagnostic count",
    );
  if (snapshot) {
    if (args[0] === "--check") return checkCounts(counts);
    if (revision !== cleanRevision())
      throw new Error("HEAD changed during the lint count audit");
    const snapshotJson = JSON.stringify(
      {
        command: `CORE_LINT_AUDIT_PENDING=1 node ${command.join(" ")}`,
        revision,
        counts,
      },
      null,
      2,
    );
    const content = `${snapshotJson}\n`;
    if (args[0] === "--write") {
      writeCounts(content);
      console.log(`Wrote lint-counts.json (${counts.length} rows).`);
    } else process.stdout.write(content);
    return 0;
  }
  const problems = pendingProblems(
    entries,
    policyRules,
    parityPaths,
    counts,
    base?.entries,
    base?.parity,
    oneTimeAdditions,
  );
  if (problems.length) {
    console.error(problems.join("\n"));
    return 1;
  }
  console.log(`${entries.length} pending scopes verified against typed lint`);
  return 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (status) => {
      process.exitCode = status;
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 2;
    },
  );
}
