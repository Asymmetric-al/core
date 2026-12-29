import { readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { copyProblems, readGlossary } from "../issue-2545/copy-rules";
import { ROOT, read } from "../issue-2545/harness";

const SCHEDULE_PATH = "docs/features/imports-migration/retention-schedule.md";
const MIGRATIONS_DIR = "supabase/migrations";

interface ScheduleRow {
  readonly retentionClass: string;
  readonly whatItIs: string;
  readonly whyItIsKept: string;
  readonly howLong: string;
  readonly clockStart: string;
}

interface DeletionRules {
  readonly branches: ReadonlyMap<string, string>;
  readonly tenantClosureClasses: readonly string[];
  readonly tenantClosureInterval: string;
}

function forwardMigrations(): readonly string[] {
  return readdirSync(path.join(ROOT, MIGRATIONS_DIR))
    .filter((name) => name.endsWith(".sql") && !name.startsWith("rollback_"))
    .toSorted()
    .map((name) => `${MIGRATIONS_DIR}/${name}`);
}

function readDatabaseRetentionClasses(): readonly string[] {
  const classes: string[] = [];

  for (const file of forwardMigrations()) {
    const sql = read(file);

    const created =
      /CREATE\s+TYPE\s+public\.imports_migration_retention_class\s+AS\s+ENUM\s*\(([\s\S]*?)\)\s*;/i.exec(
        sql,
      );

    if (created?.[1] !== undefined) {
      classes.length = 0;

      for (const match of created[1].matchAll(/'([^']+)'/g)) {
        if (match[1] !== undefined) {
          classes.push(match[1]);
        }
      }
    }

    for (const added of sql.matchAll(
      /ALTER\s+TYPE\s+public\.imports_migration_retention_class\s+ADD\s+VALUE(?:\s+IF\s+NOT\s+EXISTS)?\s+'([^']+)'/gi,
    )) {
      if (added[1] !== undefined && !classes.includes(added[1])) {
        classes.push(added[1]);
      }
    }

    for (const renamed of sql.matchAll(
      /ALTER\s+TYPE\s+public\.imports_migration_retention_class\s+RENAME\s+VALUE\s+'([^']+)'\s+TO\s+'([^']+)'/gi,
    )) {
      const index = classes.indexOf(renamed[1] ?? "");

      if (index !== -1 && renamed[2] !== undefined) {
        classes[index] = renamed[2];
      }
    }
  }

  return classes;
}

function readDeletionDateRules(): DeletionRules {
  let body: string | undefined;

  for (const file of forwardMigrations()) {
    const sql = read(file);

    const match =
      /CREATE(?:\s+OR\s+REPLACE)?\s+FUNCTION\s+private\.imports_deletion_date\s*\([\s\S]*?\)\s*RETURNS\s+timestamptz[\s\S]*?AS\s+\$\$([\s\S]*?)\$\$\s*;/i.exec(
        sql,
      );

    if (match?.[1] !== undefined) {
      body = match[1];
    }
  }

  if (body === undefined) {
    throw new Error(
      "Could not find private.imports_deletion_date in migrations",
    );
  }

  const caseMatch =
    /v_date\s*:=\s*CASE\s+p_class\b([\s\S]*?)\n\s*END\s*;/i.exec(body);

  if (caseMatch?.[1] === undefined) {
    throw new Error(
      "Could not parse CASE p_class in private.imports_deletion_date",
    );
  }

  const branches = new Map<string, string>();
  const caseBody = caseMatch[1];

  for (const match of caseBody.matchAll(
    /WHEN\s+'([^']+)'\s+THEN\s+([\s\S]*?)(?=\n\s*WHEN\s+'|$)/gi,
  )) {
    const className = match[1];
    const expression = match[2];

    if (className !== undefined && expression !== undefined) {
      branches.set(className, expression.trim());
    }
  }

  const closureMatch =
    /IF\s+p_class\s+IN\s*\(([^)]+)\)\s+THEN[\s\S]*?tenant_closed_at\s*\+\s*interval\s+'([^']+)'/i.exec(
      body,
    );

  if (closureMatch?.[1] === undefined || closureMatch[2] === undefined) {
    throw new Error(
      "Could not parse tenant_closed_at rule in private.imports_deletion_date",
    );
  }

  const tenantClosureClasses = [
    ...closureMatch[1].matchAll(/'([^']+)'/g),
  ].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));

  return {
    branches,
    tenantClosureClasses,
    tenantClosureInterval: closureMatch[2],
  };
}

function sectionBody(markdown: string, heading: string): string {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);

  if (start === -1) {
    throw new Error(`Missing section "## ${heading}" in ${SCHEDULE_PATH}`);
  }

  const end = lines.findIndex(
    (line, index) => index > start && /^##\s+/.test(line),
  );

  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

function parseMarkdownTable(section: string) {
  const lines = section
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("|") && line.endsWith("|"));

  if (lines.length < 3) {
    throw new Error(
      `Expected a Markdown table with data rows in ${SCHEDULE_PATH}`,
    );
  }

  const cells = (line: string) =>
    line
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim());

  const [headerLine, , ...dataLines] = lines;

  if (headerLine === undefined) {
    throw new Error(`Missing Markdown table header in ${SCHEDULE_PATH}`);
  }

  return {
    headers: cells(headerLine),
    rows: dataLines.map(cells),
  };
}

function readScheduleRows(markdown: string): readonly ScheduleRow[] {
  const table = parseMarkdownTable(sectionBody(markdown, "Retention classes"));

  expect(table.headers).toEqual([
    "Retention class",
    "What it is",
    "Why it is kept",
    "How long",
    "What starts its clock",
  ]);

  return table.rows.map((row) => {
    const [rawClass, whatItIs, whyItIsKept, howLong, clockStart] = row;

    if (
      rawClass === undefined ||
      whatItIs === undefined ||
      whyItIsKept === undefined ||
      howLong === undefined ||
      clockStart === undefined
    ) {
      throw new Error(
        `Malformed table row in ${SCHEDULE_PATH}: ${row.join(" | ")}`,
      );
    }

    return {
      retentionClass: rawClass.replaceAll(/^`|`$/g, "").trim(),
      whatItIs,
      whyItIsKept,
      howLong,
      clockStart,
    };
  });
}

function intervalsIn(sqlExpression: string): readonly string[] {
  return [...sqlExpression.matchAll(/interval\s+'([^']+)'/gi)].flatMap(
    (match) => (match[1] === undefined ? [] : [match[1]]),
  );
}

function clockProblems(
  rows: readonly ScheduleRow[],
  rules: DeletionRules,
): readonly string[] {
  const byClass = new Map(rows.map((row) => [row.retentionClass, row]));
  const problems: string[] = [];

  for (const [className, expression] of rules.branches) {
    const row = byClass.get(className);

    if (row === undefined) {
      problems.push(`Row missing for SQL branch ${className}`);
      continue;
    }

    for (const duration of intervalsIn(expression)) {
      if (!row.howLong.toLowerCase().includes(duration.toLowerCase())) {
        problems.push(
          `${className} row is missing SQL duration "${duration}" in How long`,
        );
      }
    }

    if (
      /\bc\.started_at\b/.test(expression) &&
      !/started_at|upload starts/i.test(row.clockStart)
    ) {
      problems.push(
        `${className} row must state that the clock starts at upload start (started_at)`,
      );
    }

    if (/\breversal_running\s+IS\s+FALSE\b/i.test(expression)) {
      const combined = `${row.howLong} ${row.clockStart}`;

      if (!/Import reversal window/i.test(combined)) {
        problems.push(`${className} row must name the Import reversal window`);
      }

      if (
        !/confirmed in time.*finished|in-progress import reversal/i.test(
          combined,
        )
      ) {
        problems.push(
          `${className} row must state that deletion waits for an in-progress import reversal`,
        );
      }
    } else if (/\breversal_window_ends_at\b/i.test(expression)) {
      if (!/Import reversal window/i.test(row.howLong)) {
        problems.push(`${className} row must name the Import reversal window`);
      }

      if (
        !/row, column, who,? and when remain/i.test(
          `${row.whatItIs} ${row.whyItIsKept} ${row.howLong}`,
        )
      ) {
        problems.push(
          `${className} row must state that row, column, who, and when remain`,
        );
      }
    }
  }

  for (const row of rows) {
    if (!rules.branches.has(row.retentionClass)) {
      if (!/life of the account/i.test(row.howLong)) {
        problems.push(
          `${row.retentionClass} has no deletion branch and must state life of the account`,
        );
      }

      if (
        !/no (?:donor or )?supporter(?: row)? content/i.test(
          `${row.whatItIs} ${row.whyItIsKept} ${row.howLong}`,
        )
      ) {
        problems.push(
          `${row.retentionClass} must state that it holds no supporter content`,
        );
      }
    }
  }

  return problems;
}

const SPEC_PHRASE_MASKS: readonly RegExp[] = [
  /\bdatabase backups?\b/gi,
  /\bnot in backups\b/gi,
  /\bper-run staging\b/gi,
  /\braw files and staging\b/gi,
  /\bSwitch files and staging\b/gi,
  /\brun evidence\b/gi,
  /\bSwitch runs?\b/gi,
  /\b(?:that|the final) run\b/gi,
  /\bdeleted\b/gi,
  /\bRun the Switch\b/g,
  /\bruns in\b/gi,
  /\bWhat runs today\b/g,
];

function proseLinesOf(markdown: string): readonly string[] {
  return markdown
    .split("\n")
    .filter((line) => !/^\s*\|[-\s|:]+\|\s*$/.test(line))
    .map((line) => {
      let clean = line
        .replaceAll(/`[^`]+`/g, " ")
        .replaceAll(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replaceAll(/^#+\s*/g, "")
        .replaceAll(/^[-*]\s+/g, "")
        .replaceAll("|", " ")
        .replaceAll("**", "")
        .replaceAll("_", "");

      for (const mask of SPEC_PHRASE_MASKS) {
        clean = clean.replaceAll(mask, " ");
      }

      return clean.trim();
    })
    .filter((line) => line.length > 0);
}

describe("#2596 published retention schedule", () => {
  it("matches the database Retention classes in both directions without duplicates or blank cells", () => {
    const markdown = read(SCHEDULE_PATH);
    const databaseClasses = readDatabaseRetentionClasses();
    const rows = readScheduleRows(markdown);
    const documentClasses = rows.map((row) => row.retentionClass);

    expect(databaseClasses.length).toBeGreaterThan(0);
    expect(new Set(documentClasses).size).toBe(documentClasses.length);
    expect(documentClasses.toSorted()).toEqual([...databaseClasses].toSorted());

    for (const row of rows) {
      expect(
        row.whatItIs.length,
        `${row.retentionClass}: What it is`,
      ).toBeGreaterThan(0);
      expect(
        row.whyItIsKept.length,
        `${row.retentionClass}: Why it is kept`,
      ).toBeGreaterThan(0);
      expect(
        row.howLong.length,
        `${row.retentionClass}: How long`,
      ).toBeGreaterThan(0);
      expect(
        row.clockStart.length,
        `${row.retentionClass}: What starts its clock`,
      ).toBeGreaterThan(0);
    }
  });

  it("matches every class clock against private.imports_deletion_date", () => {
    const markdown = read(SCHEDULE_PATH);
    const rows = readScheduleRows(markdown);
    const rules = readDeletionDateRules();

    expect(clockProblems(rows, rules)).toEqual([]);
    expect(rules.tenantClosureClasses.length).toBeGreaterThan(0);
    expect(markdown).toMatch(
      new RegExp(
        `within ${rules.tenantClosureInterval} of tenant closure`,
        "i",
      ),
    );
  });

  it("covers unfinished upload start, run evidence, Practice copies, Legal hold, closure, abandoned Switch, hosting region, backups and current status", () => {
    const markdown = read(SCHEDULE_PATH);

    expect(markdown).toMatch(
      /unfinished upload.*24-hour clock|24-hour clock.*unfinished upload/is,
    );
    expect(markdown).toMatch(/started_at/);
    expect(markdown).toMatch(/life of the account/i);
    expect(markdown).toMatch(/no (?:donor or )?supporter(?: row)? content/i);
    expect(markdown).toMatch(
      /Practice copies.*14 days.*one 14-day extension/is,
    );

    expect(markdown).toMatch(/Legal hold.*stops every deletion path/is);
    expect(markdown).toMatch(/never releases itself/i);
    expect(markdown).toMatch(/does not extend the Import reversal window/i);
    expect(markdown).toMatch(/within 30 days of tenant closure unless held/i);
    expect(markdown).toMatch(
      /abandoned Switch.*180 days without owner activity/is,
    );
    expect(markdown).toMatch(/150.*173 days/i);
    expect(markdown).toMatch(
      /raw files and staging stay in the tenant's hosting region/i,
    );

    const backupTable = parseMarkdownTable(
      sectionBody(markdown, "Database backups"),
    );

    const backupRow = backupTable.rows.find((row) =>
      /^database backups$/i.test(row[0] ?? ""),
    );

    expect(backupRow, "Database backups row").toBeDefined();

    const backupText = (backupRow ?? []).join(" ");

    expect(backupText).toMatch(/O71/);
    expect(backupText).toMatch(/not yet recorded/i);
    expect(backupText).toMatch(/stored files are not in backups/i);
    expect(backupText).toMatch(/deletion is final/i);

    expect(markdown).toMatch(/report-only mode/i);
    expect(markdown).toMatch(/file storage is not connected/i);
  });

  it("uses the glossary terms and none of the glossary Avoid words", () => {
    const markdown = read(SCHEDULE_PATH);

    for (const term of [
      "Retention class",
      "Retention sweep",
      "Legal hold",
      "Import reversal window",
      "import reversal",
      "Prepare reversal",
    ]) {
      expect(markdown, `Missing glossary term "${term}"`).toContain(term);
    }

    const glossary = readGlossary();
    const lines = proseLinesOf(markdown).map((text) => ({ text }));

    expect(copyProblems(lines, glossary)).toEqual([]);
  });
});
