import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

const folder = "docs/security/function-execute-grants";
const header = ["Function", "Security", "EXECUTE grantees (exact)"];
const cells = (line: string) =>
  line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());

function problems(name: string, text: string) {
  const result: string[] = [];
  if (!/^al-\d+-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name))
    result.push("use an issue and work-package slug");
  if (!/^##\s+\S.*$/m.test(text)) result.push("missing section heading");
  const lines = text.split(/\r?\n/);
  const table = lines.findIndex(
    (line) =>
      /^\s*\|.*\|\s*$/.test(line) &&
      JSON.stringify(cells(line)) === JSON.stringify(header),
  );
  if (table < 0) return [...result, "missing three-column grants table"];
  const separator = cells(lines[table + 1] ?? "");
  if (
    separator.length !== 3 ||
    !separator.every((cell) => /^:?-{3,}:?$/.test(cell))
  )
    result.push("missing table delimiter");
  let rows = 0;
  for (const line of lines.slice(table + 2)) {
    if (!line.trim().startsWith("|")) break;
    rows++;
    const [fn, security, grantees, ...extra] = cells(line);
    if (
      !fn ||
      !/^\s*\|.*\|\s*$/.test(line) ||
      extra.length ||
      !/^(DEFINER|INVOKER)$/.test(security ?? "") ||
      !grantees
    )
      result.push("invalid function, security mode or grantees");
  }
  if (!rows) result.push("missing function row");
  return result;
}

const goodName = "al-2681-wp8d-1-org-funds.md";
const example =
  "## Functions changed by AL-2681 (WP8d part 1, org funds)\n\n| Function | Security | EXECUTE grantees (exact) |\n| --- | --- | --- |\n| example() | INVOKER | owner |\n\nMigration `example.sql` introduces the function.";
it("accepts a work-package slug with a complete grant record", () =>
  expect(problems(goodName, example)).toEqual([]));
it.each([
  ["bad-name.md", example, "use an issue and work-package slug"],
  [
    goodName,
    example.replace("## Functions", "Functions"),
    "missing section heading",
  ],
  [
    goodName,
    example.replace("EXECUTE grantees (exact)", "Roles"),
    "missing three-column grants table",
  ],
  [
    goodName,
    example.replace("INVOKER", "OTHER"),
    "invalid function, security mode or grantees",
  ],
  [
    goodName,
    example.replace("owner |", " |"),
    "invalid function, security mode or grantees",
  ],
])("rejects malformed grant fragments (%s, %s)", (name, text, reason) => {
  expect(problems(name, text)).toContain(reason);
});

function ledgerProblems(securityDir: string) {
  const folder = path.join(securityDir, "function-execute-grants");
  const entries = readdirSync(folder, { withFileTypes: true });
  const failures = entries
    .filter((entry) => entry.name !== "README.md")
    .flatMap((entry) => {
      const issues = entry.isFile()
        ? problems(
            entry.name,
            readFileSync(path.join(folder, entry.name), "utf8"),
          )
        : ["expected a fragment file"];
      return issues.map((issue) => entry.name + ": " + issue);
    });
  return failures;
}

it("validates every ledger fragment on disk", () => {
  expect(ledgerProblems("docs/security")).toEqual([]);
  const entries = readdirSync(folder, { withFileTypes: true });
  expect(
    entries.some((entry) => entry.name === "README.md" && entry.isFile()),
  ).toBe(true);
});

const oldRecord = "| `example()` | INVOKER | owner |";
const oldLedger =
  "## Contract\n\n| Function | Security | EXECUTE grantees (exact) |\n| --- | --- | --- |\n" +
  oldRecord;
function planted(name: string, contents: string) {
  const root = mkdtempSync(path.join(tmpdir(), "grant-fragment-"));
  try {
    mkdirSync(path.join(root, "function-execute-grants"));
    writeFileSync(path.join(root, "function-execute-grants.md"), oldLedger);
    writeFileSync(
      path.join(root, "function-execute-grants/README.md"),
      "Fragment guide",
    );
    writeFileSync(path.join(root, "function-execute-grants", name), contents);
    return ledgerProblems(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
it.each([
  ["al-2681-20261202120000-wp8d.md", example],
  [goodName, example.split("\n\nMigration")[0]],
  [
    goodName,
    example
      .replace("## Functions", "```md\n## Functions")
      .replace("\n\n| Function", "\n```\n\n| Function"),
  ],
  [goodName, example.replace(/##[^\n]+/, "## Notes")],
  [goodName, example.replace("| --- | --- | --- |", " --- | --- | --- ")],
  [goodName, example.replace("example() |", "- |")],
  [goodName, example.replace("owner |", "--- |")],
  [goodName, example + "\n\n| Other | Table |\n| --- | --- |\n| a | b |"],
  ["../" + goodName, example],
  [goodName, example.replace("INVOKER", "DEFINER")],
  [goodName, example.replace("owner |", "owner, anonymous |")],
])(
  "rejects a planted malformed or conflicting record (%#)",
  (name, contents) => {
    expect(planted(name, contents)).not.toEqual([]);
  },
);
it("accepts the ledger's matching standing record", () =>
  expect(planted(goodName, example)).toEqual([]));
