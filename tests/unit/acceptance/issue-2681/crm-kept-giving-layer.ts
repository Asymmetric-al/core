import { readFileSync } from "node:fs";

const NAME = "20270275010000_al2671_crm_kept_giving_list.sql";

const transactionOf = (file: string) => {
  const sql = readFileSync(`supabase/migrations/${file}`, "utf-8");
  const start = sql.indexOf("\nBEGIN;\n");
  const end = sql.lastIndexOf("\nCOMMIT;");

  if (start === -1 || end < start) {
    throw new Error(`${file} has no BEGIN; ... COMMIT; block`);
  }

  return sql.slice(start + "\nBEGIN;\n".length, end);
};

export const KEPT_GIVING = {
  up: transactionOf(NAME),
  down: transactionOf(`rollback_${NAME}`),
} as const;
