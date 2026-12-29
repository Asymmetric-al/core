import { readFile } from "node:fs/promises";

import { expect, test } from "vitest";

test("does not wait without a limit for the tables that people are using", async () => {
  const migration = await readFile(
    "apps/admin/src/migrations/20261229_031500_al1376_content_library_folders.ts",
    "utf-8",
  );

  const [, up = ""] = migration.split("export async function up(");
  const [, statements = ""] = up.split("sql`");

  expect(statements.trimStart().split("\n")[0]?.trimEnd()).toBe(
    "SET LOCAL lock_timeout = '5s';",
  );
});
