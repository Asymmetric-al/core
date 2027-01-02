const ACCOUNTING_NAME = new RegExp(
  [
    "accounting",
    "^undo_20270357366921_before_20270357366909$",
    "^undo_20270357366922_before_20270357366921$",
    "(?:^|_)native_(?!updated_at)",
    "(?:^|_)books(?:_|$)",
    "(?:^|_)bank_",
    "(?:^|_)shadow_",
    "board_designation",
    "\\bclose_(?:bank_accounts|books_check|designations|due_releases|earlier_periods|ended_disputes|errors|expenses|gift_changes|gifts|outside_record|payouts|period|provider_messages|release_evidence|released_too_much|releases_due|restrictions_short|shared_costs|subledgers)\\b",
    "correction_(?:answer|causes|policy|preview)",
    "fund_transfer",
    "opening_(?:file|package)",
    "posted_gifts_contract",
    "processor_(?:money|payout)",
    "(?:close|keep|read|settled?)_payout",
    "payout_destination",
    "reconciled_(?:balance|through)",
    "restriction_(?:release|evidence)",
    "(?:^|_)settlement_(?!(?:at|currency|required)(?:_|$))",
    "quickbooks",
    "xero",
    "year_end_exception",
  ].join("|"),
  "u",
);

const SQL_TEXT_OR_COMMENT = /'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//gu;

export const WHAT_TO_DO =
  "Giving, receipts, Field Accounts, the CRM, the portals, imports and care never ask accounting: take the call out, or, if the new thing is itself part of accounting, give it a name that ACCOUNTING_NAME in tests/unit/acceptance/issue-3702/accounting-names.ts finds, such as one that starts with accounting_.";

export const WHAT_TO_DO_ABOUT_AN_IMPORT =
  "No other part of Core imports the Accounting area: move what both need to a shared folder, such as apps/admin/app/(app)/_lib, and import it from there. A schedule in packages/api/src/workflows/functions that belongs to accounting may import it: name the file with its reason in ACCOUNTING_SCHEDULES in tests/unit/acceptance/issue-3702/accounting-imports.ts.";

const FIELD_ACCOUNTS_NAME = /^field_(?:accounts?|records?)_/u;

export const isAccountingName = (name: string) =>
  !FIELD_ACCOUNTS_NAME.test(name) && ACCOUNTING_NAME.test(name);

export const wordsOf = (text: string) =>
  new Set(text.toLowerCase().match(/[a-z_][a-z_0-9]*/gu));

export const sqlWordsOf = (sql: string) =>
  wordsOf(
    sql.replaceAll(SQL_TEXT_OR_COMMENT, (part) =>
      part.startsWith("'") ? part : " ",
    ),
  );
