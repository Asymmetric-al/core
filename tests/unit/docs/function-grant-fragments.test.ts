import { execFileSync, spawnSync } from "node:child_process";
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
import { expect, test } from "vitest";

import { requiredItem } from "../helpers/required-item";

const folder = "docs/security/function-execute-grants";
const header = ["Function", "Security", "EXECUTE grantees (exact)"] as const;

const cells = (line: string) =>
  line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());

function prose(text: string) {
  let marker = "";

  return text.split(/\r?\n/).map((line) => {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];

    if (marker) {
      if (fence?.startsWith(marker) && line.trim() === fence) {
        marker = "";
      }

      return "";
    }

    if (fence) {
      marker = fence;

      return "";
    }

    return line;
  });
}

function signature(cell: string) {
  const match = /^\s*`?([\w".]+\s*\([^)]*\))`?(?:\s|$)/.exec(cell);

  return match?.[1]?.replaceAll(/\s*([(),])\s*/g, "$1");
}

function grants(cell: string) {
  return cell
    .replaceAll("`", "")
    .replaceAll(/\s*\(owner\)/gi, "")
    .split(",")
    .map((role) => role.trim())
    .sort()
    .join(",");
}

function standingRecords(text: string) {
  const records = new Map<string, string>();
  const lines = prose(text);
  const heading = lines.findIndex((line) => /^## Contract\s*$/.test(line));
  const section = lines.slice(heading + 1);
  const nextHeading = section.findIndex((line) => /^#{1,2}\s/.test(line));

  const contract = section.slice(
    0,
    nextHeading === -1 ? undefined : nextHeading,
  );

  const table = contract.findIndex(
    (line) => cells(line).join("|") === header.join("|"),
  );

  if (heading === -1 || table === -1) {
    throw new Error("Missing Contract grants table");
  }

  for (const line of contract.slice(table + 2)) {
    if (!/^\s*\|.*\|\s*$/.test(line)) {
      break;
    }

    const [fn, security, roles] = cells(line);
    const id = signature(fn ?? "");

    if (id && roles && security && /^(DEFINER|INVOKER)$/.test(security)) {
      records.set(id, `${security}:${grants(roles)}`);
    }
  }

  return records;
}

function problems(
  name: string,
  text: string,
  observed = new Map<string, Set<string>>(),
) {
  const result: string[] = [];
  const slug = /^(al-\d+)-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/.exec(name);

  if (
    !slug?.[2] ||
    /(?:^|-)(?:\d{8,}|\d{4}-\d{2}-\d{2})(?:-|$)/.test(slug[2])
  ) {
    result.push("use an issue and work-package slug");
  }

  const lines = prose(text);

  const table = lines.findIndex(
    (line) =>
      /^\s*\|.*\|\s*$/.test(line) && cells(line).join("|") === header.join("|"),
  );

  const heading = lines
    .slice(0, table === -1 ? undefined : table)
    .find((line) => /^##\s+\S/.test(line));

  if (
    !heading ||
    (slug?.[2] &&
      (!new RegExp(`\\b${slug[1]}\\b`, "i").test(heading) ||
        !heading.toLowerCase().includes(requiredItem(slug[2].split("-"), 0))))
  ) {
    result.push("missing section heading");
  }

  if (table === -1) {
    return [...result, "missing three-column grants table"];
  }

  const delimiters = lines.filter((line) =>
    /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line),
  );

  const divider = lines[table + 1] ?? "";

  if (
    delimiters.length !== 1 ||
    !/^\s*\|.*\|\s*$/.test(divider) ||
    cells(divider).length !== 3 ||
    !cells(divider).every((c) => /^:?-{3,}:?$/.test(c))
  ) {
    result.push("expected one table with outer pipes and three columns");
  }

  let end = table + 2;

  for (; lines[end]?.trim().includes("|"); end++) {
    const line = requiredItem(lines, end);
    const [fn, mode, roles, ...extra] = cells(line);
    const id = signature(fn ?? "");

    if (
      !/^\s*\|.*\|\s*$/.test(line) ||
      extra.length ||
      !id ||
      !/^(DEFINER|INVOKER)$/.test(mode ?? "") ||
      !roles ||
      /^[\s`–—-]*$/.test(roles)
    ) {
      result.push("invalid function, security mode or grantees");
    } else {
      const values = observed.get(id) ?? new Set<string>();
      values.add(`${mode}:${grants(roles)}`);
      observed.set(id, values);
    }
  }

  if (
    [...lines.slice(0, table), ...lines.slice(end)].some((line) =>
      line.trimStart().startsWith("|"),
    )
  ) {
    result.push("grant rows must belong to the single grants table");
  }

  if (end === table + 2) {
    result.push("missing function row");
  }

  const paragraphs = lines
    .slice(end)
    .join("\n")
    .split(/\n\s*\n/);

  if (
    !paragraphs.some(
      (p) =>
        /[\w.-]+\.sql\b/.test(p) &&
        /[a-z]{2,}/i.test(
          p
            .replaceAll(/[`\w./-]+\.sql`?/g, "")
            .replaceAll(/\bmigrations?\b/gi, ""),
        ),
    )
  ) {
    result.push("explain the named migration below the table");
  }

  return result;
}

const goodName = "al-2681-wp8d-1-org-funds.md";

const example =
  "## Functions changed by AL-2681 (WP8d part 1, org funds)\n\n| Function | Security | EXECUTE grantees (exact) |\n| --- | --- | --- |\n| example() | INVOKER | owner |\n\nMigration `example.sql` introduces the function.";

test("accepts a work-package slug with a complete grant record", () =>
  expect(problems(goodName, example)).toEqual([]));

test.each([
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
  const directory = path.join(securityDir, "function-execute-grants");
  const records = standingRecords(readFileSync(`${directory}.md`, "utf-8"));
  const failures: string[] = [];
  const observed = new Map<string, Set<string>>();

  function inspect(root: string) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const file = path.join(root, entry.name);

      if (root === directory) {
        if (entry.name === "README.md" && entry.isFile()) {
          continue;
        }

        const issues = entry.isFile()
          ? problems(entry.name, readFileSync(file, "utf-8"), observed)
          : ["expected a fragment file"];

        failures.push(...issues.map((issue) => `${entry.name}: ${issue}`));
      } else if (entry.isDirectory()) {
        inspect(file);
      } else if (
        file !== `${directory}.md` &&
        entry.isFile() &&
        entry.name.endsWith(".md") &&
        (/^al-\d+-/.test(entry.name) ||
          readFileSync(file, "utf-8").includes("EXECUTE grantees (exact)"))
      ) {
        failures.push(`${file}: place grant fragments in ${directory}`);
      }
    }
  }

  const repository = path.resolve(securityDir, "../..");

  const stray = spawnSync(
    "git",
    [
      "grep",
      "--untracked",
      "-Ilz",
      "-E",
      "-e",
      "^[[:space:]]*\\|?[[:space:]]*Function[[:space:]]*\\|[[:space:]]*Security[[:space:]]*\\|[[:space:]]*EXECUTE grantees",
      "--",
      "*.md",
      ":(exclude)docs/security/**",
    ],
    { cwd: repository, encoding: "utf-8" },
  );

  if (stray.status !== 0 && stray.status !== 1) {
    throw new Error("Could not inventory grant records");
  }

  for (const file of stray.stdout.split("\0").filter(Boolean)) {
    if (
      prose(readFileSync(path.join(repository, file), "utf-8")).some(
        (line) => line.includes(header[2]) && line.includes("|"),
      )
    ) {
      failures.push(`${file}: place grant fragments in ${directory}`);
    }
  }

  inspect(securityDir);

  for (const [id, values] of observed) {
    const standing = records.get(id);

    if (standing !== undefined && !values.has(standing)) {
      failures.push(`${id}: no fragment agrees with the Contract row`);
    }
  }

  return failures;
}

test("validates every ledger fragment on disk", () => {
  expect(ledgerProblems("docs/security")).toEqual([]);
  const entries = readdirSync(folder, { withFileTypes: true });
  expect(
    entries.some((entry) => entry.name === "README.md" && entry.isFile()),
  ).toBe(true);
});

const oldRecord = "| `example()` | INVOKER | owner |";

const oldLedger = `## Contract\n\n| Function | Security | EXECUTE grantees (exact) |\n| --- | --- | --- |\n${
  oldRecord
}`;

function planted(
  name: string,
  contents: string,
  ledger = oldLedger,
  other: Record<string, string> = {},
) {
  const root = mkdtempSync(path.join(tmpdir(), "grant-fragment-"));

  try {
    execFileSync("git", ["init", "-q", root]);
    const directory = path.join(root, folder);
    mkdirSync(directory, { recursive: true });
    writeFileSync(`${directory}.md`, ledger);

    for (const [file, content] of Object.entries(other)) {
      writeFileSync(path.join(directory, file), content);
    }

    writeFileSync(path.join(directory, "README.md"), "Fragment guide");
    const target = path.join(directory, name);

    if (path.relative(root, target).startsWith("..")) {
      throw new Error("outside fixture");
    }

    writeFileSync(target, contents);

    return ledgerProblems(path.dirname(directory));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test.each([
  ["al-2681-20261202120000-wp8d.md", example],
  [goodName, requiredItem(example.split("\n\nMigration"), 0)],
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
  [goodName, `${example}\n\n| Other | Table |\n| --- | --- |\n| a | b |`],
  [`../${goodName}`, example],
  [`../../../${goodName}`, example],
  [goodName, `${example}\n\n| stray | INVOKER | owner |`],
  [goodName, example.replace("INVOKER", "DEFINER")],
  [goodName, example.replace("owner |", "owner, anonymous |")],
])(
  "rejects a planted malformed or conflicting record (%#)",
  (name, contents) => {
    expect(planted(name, contents)).not.toEqual([]);
  },
);

test("accepts the ledger's matching standing record", () =>
  expect(planted(goodName, example)).toEqual([]));

test("compares a fragment with Contract even when a historical section records different grants", () => {
  const ledger = `${oldLedger}\n\n## History\n\n${oldRecord.replace("INVOKER", "DEFINER")}`;

  expect(planted(goodName, example, ledger)).toEqual([]);
});

test("allows an older grant record when another fragment agrees with Contract", () => {
  const previous = {
    "al-2681-wp8d-previous.md": example.replace("INVOKER", "DEFINER"),
  };

  expect(planted(goodName, example, oldLedger, previous)).toEqual([]);
  expect(
    planted(
      goodName,
      example,
      oldLedger.replace("owner |", "extra |"),
      previous,
    ),
  ).not.toEqual([]);
});

test("requires the full issue key in the fragment heading", () => {
  expect(planted(goodName, example.replace("AL-2681", "AL-26810"))).not.toEqual(
    [],
  );
});
