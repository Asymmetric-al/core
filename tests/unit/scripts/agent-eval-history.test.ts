import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";

import { historyItems } from "../../../scripts/agent-eval/history.mjs";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), "agent-history-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function scan(...args: string[]) {
  return spawnSync(
    process.execPath,
    ["scripts/agent-eval/history.mjs", ...args],
    {
      encoding: "utf-8",
    },
  );
}

test("requires an explicit existing database and hides sensitive paths on errors", () => {
  const missing = path.join(directory, "private-name.db");
  const implicit = scan();
  expect(implicit.status).toBe(2);
  expect(implicit.stderr).toContain("Usage");
  const result = scan(missing);
  expect(result.status).toBe(2);
  expect(result.stderr).not.toContain(missing);
  expect(existsSync(missing)).toBe(false);
});

test("fails without revealing an incompatible database or modifying it", () => {
  const file = path.join(directory, "private-older.db");
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE private_content(private_name)");
  db.close();
  const before = readFileSync(file);
  const result = scan(file);
  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).not.toContain("private");
  expect(readFileSync(file)).toEqual(before);
});

test("counts tool diagnostics once per record, groups child retries and omits private content", () => {
  const file = path.join(directory, "private-test.db");
  const db = new DatabaseSync(file);

  try {
    db.exec(`
      CREATE TABLE orchestration_v2_projection_threads(thread_id,project_id,archived_at,payload_json);
      CREATE TABLE orchestration_v2_projection_turn_items(thread_id,updated_at,type,status,payload_json);
      INSERT INTO orchestration_v2_projection_threads VALUES
        ('private-parent','private-one',null,'{}'),
        ('private-child','private-one','2026-12-25','{"lineage":{"rootThreadId":"private-parent"}}'),
        ('private-other','private-two',null,'{}');
    `);

    const insert = db.prepare(
      "INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, ?, ?)",
    );

    const missing =
      "cat private/node_modules/next/dist/docs/01-app/page.md: No such file or directory";

    for (const thread of ["private-parent", "private-child", "private-other"]) {
      insert.run(
        thread,
        "2026-12-20",
        "command_execution",
        "completed",
        JSON.stringify({
          output: [missing, missing].join("\n"),
        }),
      );
    }

    insert.run(
      "private-child",
      "2026-12-25",
      "command_execution",
      "failed",
      JSON.stringify({
        input: missing,
        output: "No test files found, exiting with code 1",
      }),
    );
    insert.run(
      "private-other",
      "2026-12-23",
      "error",
      "failed",
      JSON.stringify({ failure: { class: "usage_limit" } }),
    );
    insert.run(
      "private-parent",
      "2026-12-21",
      "dynamic_tool",
      "failed",
      JSON.stringify({ toolName: "ci_logs", input: { tailLines: 5000 } }),
    );
    insert.run(
      "private-parent",
      "2026-12-22",
      "dynamic_tool",
      "completed",
      JSON.stringify({
        output: [
          { text: "Get-Content: app/[id]/SKILL.md does not exist" },
          { text: "Missing argument in parameter list." },
        ],
      }),
    );

    for (const [type, status] of [
      ["user_message", "completed"],
      ["command_execution", "running"],
    ] as const) {
      insert.run(
        "private-other",
        "2026-12-26",
        type,
        status,
        JSON.stringify({ output: missing }),
      );
    }
  } finally {
    db.close();
  }

  const result = scan(file);
  expect(result.status, result.stderr).toBe(0);
  expect([result.stdout, result.stderr].join("")).not.toContain("private");
  expect(JSON.parse(result.stdout)).toMatchObject({
    scope: {
      projects: 2,
      threads: 3,
      archived: 1,
      lineages: 2,
      records: 7,
      firstDay: "2026-12-20",
      lastDay: "2026-12-25",
    },
    candidates: {
      "numbered-next-path": { records: 3, lineages: 2 },
      "empty-test-selection": { records: 1, lineages: 1 },
      "usage-limit": { records: 1, lineages: 1 },
      "ci-log-window": { records: 1, lineages: 1 },
      "powershell-parser": { records: 1, lineages: 1 },
      "powershell-brackets": { records: 1, lineages: 1 },
      "missing-skill": { records: 1, lineages: 1 },
    },
  });
});

test("releases read locks between pages and excludes later inserts", () => {
  const file = path.join(directory, "live.db");
  const writer = new DatabaseSync(file);
  const reader = new DatabaseSync(file, { readOnly: true });

  try {
    writer.exec(`
      CREATE TABLE orchestration_v2_projection_turn_items(thread_id,updated_at,type,status,payload_json);
      WITH RECURSIVE numbers(i) AS (
        VALUES(1) UNION ALL SELECT i+1 FROM numbers WHERE i < 300
      )
      INSERT INTO orchestration_v2_projection_turn_items
        SELECT i,'2026-12-25','command_execution','completed','{}' FROM numbers;
    `);

    const items = historyItems(reader);

    expect(items.next().done).toBe(false);
    writer.exec(`INSERT INTO orchestration_v2_projection_turn_items
        VALUES (301,'2026-12-26','dynamic_tool','completed','{}')`);
    expect([...items]).toHaveLength(299);
  } finally {
    reader.close();
    writer.close();
  }
});
