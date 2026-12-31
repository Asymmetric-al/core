import { z } from "zod";

import type { Database, Table } from "./database.mts";

const record = z.object({ key: z.string(), hash: z.string() });

async function hashes(
  db: Database,
  { name, owner, key }: Table,
  columns: string[],
  organization: string,
) {
  const found = await db.rows(
    record,
    `SELECT ROW(${(key.length > 0 ? key : columns).join(", ")})::text AS key,
            md5(ROW(${columns.join(", ")})::text) AS hash
       FROM ${name} WHERE ${owner} = $1`,
    [organization],
  );

  return new Map(found.map((row) => [row.key, row.hash]));
}

export async function compareOrganization(
  copy: Database,
  live: Database,
  organization: string,
) {
  const copied = new Map(
    (await copy.tables()).map((table) => [table.name, table]),
  );

  const tables = await live.tables();
  const lines: string[] = [];

  for (const table of tables) {
    const before = copied.get(table.name);
    copied.delete(table.name);

    if (!before) {
      lines.push(`- ${table.name}: not in the copy`);
      continue;
    }

    const columns = table.columns.filter((column) =>
      before.columns.includes(column),
    );

    const [then, now] = await Promise.all([
      hashes(copy, table, columns, organization),
      hashes(live, table, columns, organization),
    ]);

    const kept = [...then].filter(([key]) => now.has(key));
    const missing = then.size - kept.length;
    const changed = kept.filter(([key, hash]) => now.get(key) !== hash).length;
    const added = now.size - kept.length;

    if (missing + changed + added > 0) {
      lines.push(
        `- ${table.name}: ${missing} missing, ${changed} changed, ${added} new`,
      );
    }
  }

  return [
    `Compared: ${tables.length} tables, without the website's pages and check-ins`,
    ...(lines.length + copied.size === 0 ? ["No difference."] : lines),
    ...[...copied.keys()].map((name) => `- ${name}: only in the copy`),
  ];
}
