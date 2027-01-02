import { readFile } from "node:fs/promises";

import { expect, test } from "vitest";

test.each(["up", "down"])(
  "limits lock waits before migrating page history %s",
  async (direction) => {
    const migration = await readFile(
      "apps/admin/src/migrations/20261229_034108_page_history.ts",
      "utf-8",
    );

    const [, body = ""] = migration.split(
      `export async function ${direction}(`,
    );

    const [, statements = ""] = body.split("sql`");

    expect(statements.trimStart().split("\n")[0]?.trimEnd()).toBe(
      "SET LOCAL lock_timeout = '5s';",
    );
  },
);
