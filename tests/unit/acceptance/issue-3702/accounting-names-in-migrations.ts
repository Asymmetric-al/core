import { readFileSync, readdirSync } from "node:fs";

import { isAccountingName } from "./accounting-names";

const MIGRATIONS = new URL("../../../../supabase/migrations/", import.meta.url);

const CREATED =
  /^\s*CREATE (?:OR REPLACE )?(?:TABLE|FUNCTION|PROCEDURE|VIEW|MATERIALIZED VIEW|TYPE|DOMAIN|SEQUENCE)\s+(?:IF NOT EXISTS\s+)?"?(?:private|public|tenant_guard|authz|platform)"?\."?([a-z_0-9]+)/gimu;

export function accountingNamesInMigrations() {
  const names = new Set<string>();

  for (const file of readdirSync(MIGRATIONS)) {
    if (!file.endsWith(".sql") || file.startsWith("rollback_")) {
      continue;
    }

    const sql = readFileSync(new URL(file, MIGRATIONS), "utf-8");

    for (const [, name = ""] of sql.matchAll(CREATED)) {
      if (isAccountingName(name)) {
        names.add(name);
      }
    }
  }

  return names;
}
