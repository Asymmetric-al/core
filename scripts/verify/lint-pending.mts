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
const parityPath = "tooling/quality/parity-rules.json";
const legacyParityPath = "tooling/quality/eslint-parity.json";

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

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isRuleName(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][\w-]*\/[a-z][\w-]*$/u.test(value);
}

const pendingKeys = new Set(["rule", "workspace", "task", "count"]);

function isPendingEntry(item: unknown): item is Pending {
  return (
    isObject(item) &&
    Object.keys(item).every((key) => pendingKeys.has(key)) &&
    "rule" in item &&
    isRuleName(item.rule) &&
    "task" in item &&
    typeof item.task === "string" &&
    /^RS-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.task) &&
    "count" in item &&
    typeof item.count === "number" &&
    Number.isSafeInteger(item.count) &&
    item.count > 0 &&
    (!("workspace" in item) ||
      item.workspace === undefined ||
      (typeof item.workspace === "string" &&
        /^(?:\(root\)|\.?[a-z0-9][\w-]*|(?:apps|packages|tooling)\/[a-z0-9][\w-]*)$/.test(
          item.workspace,
        )))
  );
}

export function parsePending(value: unknown): Pending[] {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected an array of pending rules");
  }

  const scopes = new Map<string, Set<string>>();

  return value.map((item: unknown, index) => {
    if (!isObject(item)) {
      throw new Error(`Invalid pending entry ${index + 1}`);
    }

    if (!isPendingEntry(item)) {
      throw new Error(
        `Malformed pending entry ${index + 1}: ${JSON.stringify(item)}`,
      );
    }

    const { rule, workspace, task, count } = item;

    const seen = scopes.get(rule) ?? new Set<string>();
    const key = workspace ?? "*";

    if (seen.has(key) || seen.has("*") || (key === "*" && seen.size > 0)) {
      throw new Error(`Overlapping entry: ${rule} ${key}`);
    }

    seen.add(key);
    scopes.set(rule, seen);

    const entry: Pending =
      workspace === undefined
        ? { rule, task, count }
        : { rule, workspace, task, count };

    return entry;
  });
}

export function overlapsParity(
  workspace: string | undefined,
  globs: readonly string[],
): boolean {
  return globs.some((glob) => {
    const head = glob.slice(0, glob.search(/[*?[{]|$/));

    if (workspace === undefined) {
      return true;
    }

    if (workspace === "(root)") {
      return !head.includes("/");
    }

    const scope = `${workspace}/`;

    return head.startsWith(scope) || scope.startsWith(head);
  });
}

export const oneTimeAdditions: readonly Pending[] = [
  {
    rule: "eslint/no-unused-vars",
    workspace: "tests",
    task: "RS-tests",
    count: 57,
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
      JSON.parse(readFileSync(path.join(root, pendingPath), "utf-8")),
    );
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return [];
    }

    throw error;
  }
}

type OxlintReport = {
  number_of_files: number;
  diagnostics: unknown[];
};

type OxlintDiagnostic = {
  code: string;
  filename: string;
};

function isNonemptyReport(report: unknown): report is OxlintReport {
  return (
    isObject(report) &&
    "number_of_files" in report &&
    typeof report.number_of_files === "number" &&
    report.number_of_files >= 1 &&
    "diagnostics" in report &&
    Array.isArray(report.diagnostics)
  );
}

function isOxlintDiagnostic(item: unknown): item is OxlintDiagnostic {
  return (
    isObject(item) &&
    "code" in item &&
    typeof item.code === "string" &&
    "filename" in item &&
    typeof item.filename === "string"
  );
}

function ruleUrl(item: OxlintDiagnostic): string | undefined {
  return "url" in item && isString(item.url) ? item.url : undefined;
}

function workspaceOf(first: string, second: string | undefined): string {
  if (!second) {
    return "(root)";
  }

  return ["apps", "packages", "tooling"].includes(first)
    ? `${first}/${second}`
    : first;
}

function scopeOf(file: string, first: string): string {
  if (/(?:^|\/)(?:tests|__tests__)\/|\.(?:test|spec)\./.test(file)) {
    return "tests";
  }

  return first === "apps" || first === "packages" ? "product" : "scripts";
}

function compareKeys(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  return left > right ? 1 : 0;
}

export function countFindings(report: unknown): Count[] {
  if (!isNonemptyReport(report)) {
    throw new Error("Expected a nonempty Oxlint JSON audit");
  }

  const counts = new Map<string, Count>();

  for (const item of report.diagnostics) {
    if (!isOxlintDiagnostic(item)) {
      throw new Error(
        `Unclassified Oxlint diagnostic: ${JSON.stringify(item)}`,
      );
    }

    const url = ruleUrl(item);

    const native =
      url === undefined
        ? null
        : /^https:\/\/oxc\.rs\/docs\/guide\/usage\/linter\/rules\/([\w-]+)\/([\w-]+)\.html$/.exec(
            url,
          );

    const names = native ?? /^([\w-]+)\(([\w-]+)\)$/.exec(item.code);

    if (!names?.[1] || !names[2]) {
      throw new Error(`Unclassified Oxlint rule: ${item.code}`);
    }

    const rule = `${names[1].replaceAll("_", "-")}/${names[2]}`;
    const file = item.filename.replaceAll("\\", "/").replace(/^\.\//, "");
    const [first, second] = file.split("/");

    if (
      !first ||
      path.posix.isAbsolute(file) ||
      /^(?:[a-z]:|\.\.(?:\/|$))/i.test(file)
    ) {
      throw new Error(`Expected repository-relative path: ${file}`);
    }

    const workspace = workspaceOf(first, second);
    const scope = scopeOf(file, first);

    const key = `${rule}\t${workspace}\t${scope}`;
    const row = counts.get(key) ?? { rule, workspace, scope, count: 0 };
    row.count += 1;
    counts.set(key, row);
  }

  return [...counts]
    .sort(([left], [right]) => compareKeys(left, right))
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

    if (paths && overlapsParity(entry.workspace, paths)) {
      problems.push(
        `Parity rule cannot be pending on its parity paths: ${label}`,
      );
    } else if (!policy.has(entry.rule)) {
      problems.push(`Rule not in the policy: ${label}`);
    } else if (
      !counts.some(
        (row) =>
          row.rule === entry.rule &&
          (!entry.workspace || row.workspace === entry.workspace),
      )
    ) {
      problems.push(`Delete clean pending entry: ${label}`);
    }

    if (
      !base ||
      base.some(
        (old) =>
          old.rule === entry.rule &&
          (!old.workspace || old.workspace === entry.workspace),
      )
    ) {
      continue;
    }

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

    if (entry.count > addition.count || measured > addition.count) {
      problems.push(
        `One-time pending entry exceeds its ceiling of ${addition.count}: ${label}`,
      );
    }
  }

  for (const row of additions) {
    if (
      !entries.some(
        (entry) =>
          entry.rule === row.rule &&
          entry.workspace === row.workspace &&
          entry.task === row.task,
      )
    ) {
      problems.push(
        `Delete the one-time row whose entry is gone: ${row.rule} (${row.workspace ?? "all workspaces"}) ${row.task}`,
      );
    }
  }

  return problems;
}

function git(...args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf-8",
    maxBuffer,
    shell: false,
  }).trimEnd();
}

function isOxlintMapped(
  item: unknown,
): item is { mapping: { kind: "oxlint"; name: string } } {
  return (
    isObject(item) &&
    "mapping" in item &&
    isObject(item.mapping) &&
    "kind" in item.mapping &&
    item.mapping.kind === "oxlint" &&
    "name" in item.mapping &&
    typeof item.mapping.name === "string"
  );
}

function parityNames(value: unknown) {
  const names = new Set<string>();

  if (!isObject(value) || !("rules" in value) || !Array.isArray(value.rules)) {
    return names;
  }

  for (const item of value.rules) {
    if (isOxlintMapped(item)) {
      names.add(item.mapping.name);
    }
  }

  return names;
}

function readBaseParity(revision: string) {
  if (!git("ls-tree", "--name-only", revision, "--", parityPath)) {
    return git("ls-tree", "--name-only", revision, "--", legacyParityPath)
      ? parityNames(JSON.parse(git("show", `${revision}:${legacyParityPath}`)))
      : new Set<string>();
  }

  const groups: unknown = JSON.parse(git("show", `${revision}:${parityPath}`));

  if (!Array.isArray(groups)) {
    throw new TypeError("Expected parity groups at the merge base");
  }

  const names = new Set<string>();

  for (const group of groups) {
    if (
      !isObject(group) ||
      !("rules" in group) ||
      !Array.isArray(group.rules) ||
      !("files" in group) ||
      !Array.isArray(group.files) ||
      group.files.length === 0
    ) {
      throw new Error("Invalid parity scope at the merge base");
    }

    for (const name of group.rules) {
      if (!isRuleName(name) || names.has(name)) {
        throw new Error("Invalid parity rule at the merge base");
      }

      names.add(name);
    }
  }

  return names;
}

function baseline(ref: string) {
  const revision = git(
    "merge-base",
    "HEAD",
    git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`),
  );

  const parity = readBaseParity(revision);

  if (git("ls-tree", "--name-only", revision, "--", pendingPath)) {
    return {
      entries: parsePending(
        JSON.parse(git("show", `${revision}:${pendingPath}`)),
      ),
      parity,
    };
  }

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
    isObject(row) &&
    "rule" in row &&
    typeof row.rule === "string" &&
    "workspace" in row &&
    typeof row.workspace === "string" &&
    "scope" in row &&
    typeof row.scope === "string" &&
    "count" in row &&
    typeof row.count === "number" &&
    Number.isSafeInteger(row.count) &&
    row.count > 0
  );
}

function indexCounts(rows: unknown) {
  if (!Array.isArray(rows)) {
    throw new TypeError("Expected an array of count rows");
  }

  const counts = new Map<string, number>();

  for (const row of rows) {
    if (!isCountRow(row)) {
      throw new Error("Malformed lint count row");
    }

    const key = [row.rule, row.workspace, row.scope].join("\t");

    if (counts.has(key)) {
      throw new Error(`Duplicate lint count row: ${key}`);
    }

    counts.set(key, row.count);
  }

  return counts;
}

function checkCounts(rows: Count[]) {
  if (!existsSync(countsFile)) {
    throw new Error(`Missing ${countsFile}; run --write`);
  }

  const saved: unknown = JSON.parse(readFileSync(countsFile, "utf-8"));

  if (!isObject(saved)) {
    throw new Error("Invalid lint-counts.json");
  }

  const before = indexCounts("counts" in saved ? saved.counts : undefined);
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
    "--untracked-files=all",
    "--",
    ".",
    `:(exclude)${recordPath}`,
  )
    .split("\0")
    .filter(Boolean)
    .map((entry) => entry.slice(3));

  if (dirty.length) {
    throw new Error(
      `Cannot stamp a revision with uncommitted files:\n${dirty.join("\n")}`,
    );
  }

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
  ) {
    throw new Error(
      "Run: node scripts/verify/lint-pending.mts [--base <ref> | --counts | --check | --write]",
    );
  }

  const revision =
    snapshot && args[0] !== "--check" ? cleanRevision() : undefined;

  process.env.CORE_LINT_AUDIT_PENDING = "1";
  const { policyRules, parityPaths } = await import("../../oxlint.config.mts");
  const entries = readPending();

  const base = snapshot
    ? undefined
    : baseline(
        args[1] ??
          (process.env.LINT_PENDING_BASE ||
            (process.env.GITHUB_BASE_REF
              ? `origin/${process.env.GITHUB_BASE_REF}`
              : "origin/develop")),
      );

  const command = ["tooling/quality/lint.mts", "--typed", "--format", "json"];

  const audit = spawnSync(process.execPath, command, {
    cwd: root,
    encoding: "utf-8",
    maxBuffer,
    shell: false,
  });

  if (audit.error) {
    throw audit.error;
  }

  if (audit.status !== 0 && audit.status !== 1) {
    throw new Error(
      `Typed lint audit failed (${audit.signal ?? audit.status}): ${audit.stderr || audit.stdout.slice(0, 2000)}`,
    );
  }

  const counts = countFindings(JSON.parse(audit.stdout));

  if ((audit.status === 1) !== counts.length > 0) {
    throw new Error(
      "Inconsistent typed lint audit status and diagnostic count",
    );
  }

  if (snapshot) {
    if (args[0] === "--check") {
      return checkCounts(counts);
    }

    if (revision !== cleanRevision()) {
      throw new Error("HEAD changed during the lint count audit");
    }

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
    } else {
      process.stdout.write(content);
    }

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

async function run(args: string[]): Promise<void> {
  process.exitCode = await main(args);
}

function reportCrash(error: unknown): void {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}

if (import.meta.main) {
  run(process.argv.slice(2)).catch(reportCrash);
}
