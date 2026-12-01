import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Replay } from "../issue-2674/privileges-harness";
import { ADMIN_URL, IN_MIGRATE_JOB, migration } from "./harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

function blockOf(text: string, marker: "Check" | "Down") {
  const lines = text.split("\n");
  const start = lines.indexOf(`-- ${marker} begins`);
  const end = lines.indexOf(`-- ${marker} ends`);
  if (start < 0 || end < start) {
    throw new Error(`missing ${marker} block in migration header`);
  }
  return lines
    .slice(start + 1, end)
    .map((line) => line.replace(/^-- ?/, ""))
    .join("\n")
    .trim();
}

function stripTx(sql: string) {
  return sql
    .replace(/^\s*BEGIN;\s*/i, "")
    .replace(/\s*COMMIT;\s*(SELECT\s+pg_notify\([^)]*\);\s*)?$/i, "")
    .trim();
}

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 pull request 3: publish migrations replay, Recovery checks, second-run failure and Down round-trip (real stack)",
  () => {
    let replay: Replay;
    let tablesSql: string;
    let commandsSql: string;

    beforeAll(async () => {
      const tablesFile = migration("_wp7_3_publish_tables");
      const commandsFile = migration("_wp7_3_publish_commands");
      tablesSql = readFileSync(tablesFile, "utf8");
      commandsSql = readFileSync(commandsFile, "utf8");
      const version = /(\d{14})_/.exec(tablesFile)![1]!;
      replay = new Replay(ADMIN_URL!, false);
      await replay.build((file) => file >= version);
    }, 600_000);

    afterAll(async () => {
      await replay?.close();
    });

    it("Recovery checks return false before and true after applying both migrations, second runs fail cleanly, and Down restores prior state inside a rolled-back transaction", async () => {
      const tablesCheck = blockOf(tablesSql, "Check");
      const commandsCheck = blockOf(commandsSql, "Check");
      const tablesDown = stripTx(blockOf(tablesSql, "Down"));
      const commandsDown = stripTx(blockOf(commandsSql, "Down"));

      const db = await replay.db();

      expect((await db.query(tablesCheck)).rows[0].committed).toBe(false);
      expect((await db.query(commandsCheck)).rows[0].committed).toBe(false);

      await db.query(tablesSql);
      expect((await db.query(tablesCheck)).rows[0].committed).toBe(true);
      expect((await db.query(commandsCheck)).rows[0].committed).toBe(false);

      await expect(db.query(tablesSql)).rejects.toMatchObject({
        code: "42P07",
      });
      await db.query("rollback").catch(() => undefined);

      await db.query(commandsSql);
      expect((await db.query(commandsCheck)).rows[0].committed).toBe(true);

      await expect(db.query(commandsSql)).rejects.toMatchObject({
        code: "42723",
      });
      await db.query("rollback").catch(() => undefined);

      const tx = new pg.Client({ connectionString: replay.url });
      await tx.connect();
      try {
        await tx.query("begin");
        await tx.query(commandsDown);
        expect((await tx.query(commandsCheck)).rows[0].committed).toBe(false);
        expect((await tx.query(tablesCheck)).rows[0].committed).toBe(true);
        await tx.query(tablesDown);
        expect((await tx.query(tablesCheck)).rows[0].committed).toBe(false);
        await tx.query("rollback");
      } finally {
        await tx.end().catch(() => undefined);
      }

      expect((await db.query(tablesCheck)).rows[0].committed).toBe(true);
      expect((await db.query(commandsCheck)).rows[0].committed).toBe(true);
    }, 120_000);
  },
);
