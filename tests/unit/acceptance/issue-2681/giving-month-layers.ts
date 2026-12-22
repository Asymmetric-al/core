import { readFileSync } from "node:fs";

import type { Client } from "pg";

const LAYERS = [
  {
    up: "supabase/migrations/20270270008000_al2671_giving_month_designated_count.sql",
    down: "supabase/migrations/rollback_20270270008000_al2671_giving_month_designated_count.sql",
  },
  {
    up: "supabase/migrations/20270270010000_al2671_kept_giving_readers.sql",
    down: "supabase/migrations/rollback_20270270010000_al2671_kept_giving_readers.sql",
  },
] as const;

export const MONTH_LAYER_FILES = LAYERS.flatMap((layer) => [
  layer.up,
  layer.down,
]);

export function transactionBody(file: string) {
  const sql = readFileSync(file, "utf-8");
  const start = sql.indexOf("\nBEGIN;\n");
  const end = sql.lastIndexOf("\nCOMMIT;");

  if (start === -1 || end <= start) {
    throw new Error(`${file} has no transaction`);
  }

  return sql.slice(start + "\nBEGIN;\n".length, end);
}

export async function unwindMonthLayers(db: Pick<Client, "query">) {
  for (const layer of LAYERS.toReversed()) {
    await db.query(transactionBody(layer.down));
  }
}

export async function restoreMonthLayers(db: Pick<Client, "query">) {
  for (const layer of LAYERS) {
    await db.query(transactionBody(layer.up));
  }
}
