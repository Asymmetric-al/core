import { readFileSync, readdirSync } from "node:fs";

const MIGRATIONS = new URL("../../../../supabase/migrations/", import.meta.url);

const ACCOUNTING_NAME = new RegExp(
  [
    "accounting",
    "(?:^|_)native_(?!updated_at)",
    "(?:^|_)books(?:_|$)",
    "(?:^|_)bank_",
    "(?:^|_)shadow_",
    "board_designation",
    "correction_(?:answer|causes|policy|preview)",
    "opening_(?:file|package)",
    "processor_payout",
    "reconciled_(?:balance|through)",
    "restriction_(?:release|evidence)",
    "(?:^|_)settlement_(?!(?:at|currency|required)(?:_|$))",
    "quickbooks",
    "xero",
  ].join("|"),
  "u",
);

const CREATED =
  /^\s*CREATE (?:OR REPLACE )?(?:TABLE|FUNCTION|PROCEDURE|VIEW|MATERIALIZED VIEW|TYPE|DOMAIN|SEQUENCE)\s+(?:IF NOT EXISTS\s+)?"?(?:private|public|tenant_guard|authz|platform)"?\."?([a-z_0-9]+)/gimu;

const SQL_TEXT_OR_COMMENT = /'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//gu;

export const WHAT_TO_DO =
  "Giving, receipts, Field Accounts, the CRM, the portals, imports and care never ask accounting: take the call out, or, if the new thing is itself part of accounting, give it a name that ACCOUNTING_NAME in tests/unit/acceptance/issue-3702/accounting-names.ts finds, such as one that starts with accounting_.";

export const WHAT_TO_DO_ABOUT_AN_IMPORT =
  "No other part of Core imports the Accounting area: move what both need to a shared folder, such as apps/admin/app/(app)/_lib, and import it from there. A schedule in packages/api/src/workflows/functions that belongs to accounting may import it: name the file with its reason in ACCOUNTING_SCHEDULES in tests/unit/acceptance/issue-3702/accounting-imports.ts.";

export const isAccountingName = (name: string) => ACCOUNTING_NAME.test(name);

export const wordsOf = (text: string) =>
  new Set(text.toLowerCase().match(/[a-z_][a-z_0-9]*/gu));

export const sqlWordsOf = (sql: string) =>
  wordsOf(
    sql.replaceAll(SQL_TEXT_OR_COMMENT, (part) =>
      part.startsWith("'") ? part : " ",
    ),
  );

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
