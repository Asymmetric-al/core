import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { wordsOf } from "../issue-3702/accounting-names";
import { accountingNamesInMigrations } from "../issue-3702/accounting-names-in-migrations";
import {
  ACCOUNTING_SCHEDULES,
  appSources,
} from "../issue-3702/accounting-imports";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

const SERVICE = "packages/api/src/admin/accounting/service.ts";

const AGENTS_READS = "packages/api/src/agents/database.ts";

const BANK_SERVICES = [
  "packages/api/src/admin/accounting/bank-service.ts",
  "packages/api/src/admin/accounting/bank-statement-service.ts",
];

const CHANGES_SERVICE =
  "packages/api/src/admin/accounting/book-changes-service.ts";

const CORRECTION_CAUSES = [
  "packages/api/src/admin/accounting/corrections-answer.ts",
  "packages/api/src/admin/accounting/corrections-rows.ts",
];

const CORRECTIONS_SERVICE =
  "packages/api/src/admin/accounting/corrections-service.ts";

const COSTS_SERVICE =
  "packages/api/src/admin/accounting/cost-releases-service.ts";

const PAYOUT_RELEASES_SERVICE =
  "packages/api/src/admin/accounting/payout-releases-service.ts";

const BY_HAND_SERVICE =
  "packages/api/src/admin/accounting/payouts-by-hand-service.ts";

const AUDITOR_SERVICE =
  "packages/api/src/admin/accounting/auditor-export-service.ts";

const CLOSE_SERVICE = "packages/api/src/admin/accounting/close-service.ts";

const DESTINATIONS_SERVICE =
  "packages/api/src/admin/accounting/payout-destinations-service.ts";

const OPENING_SERVICE = "packages/api/src/admin/accounting/opening-service.ts";

const MONEY_SERVICE =
  "packages/api/src/admin/accounting/processor-money-service.ts";

const PLACED_GIFTS_SERVICE =
  "packages/api/src/admin/accounting/placed-gifts-service.ts";

const RECONCILIATION_SERVICE =
  "packages/api/src/admin/accounting/reconciliation-service.ts";

const PAYOUTS_SERVICE = "packages/api/src/admin/accounting/payouts-service.ts";

const SETTLEMENT_SERVICE =
  "packages/api/src/admin/accounting/settlement-schedule.ts";

const REFUNDS_SERVICE =
  "packages/api/src/admin/accounting/refund-releases-service.ts";

const RESTRICTIONS_SERVICE =
  "packages/api/src/admin/accounting/restrictions-service.ts";

const SETTLE_MONEY_SERVICE =
  "packages/api/src/admin/accounting/settle-money-service.ts";

const TRANSFERS_SERVICE =
  "packages/api/src/admin/accounting/fund-transfers-service.ts";

const NAMED_SERVICE =
  "packages/api/src/admin/accounting/named-entries-service.ts";

const read = (file: string) => readFileSync(path.resolve(ROOT, file), "utf-8");

function filesNamingTheDatabase() {
  const names = accountingNamesInMigrations();
  names.add("take_agent_request");

  return appSources().filter(
    (file) =>
      !Object.hasOwn(ACCOUNTING_SCHEDULES, file) &&
      [...wordsOf(read(file))].some((word) => names.has(word)),
  );
}

describe("AL-1041: one way in to Accounting", () => {
  it("names the accounting tables and commands in the services, schedules and agents' reads alone, besides the kinds of its files, the list of causes in the answer of the correction rules and the generated types", () => {
    expect(filesNamingTheDatabase()).toStrictEqual([
      AUDITOR_SERVICE,
      ...BANK_SERVICES,
      CHANGES_SERVICE,
      CLOSE_SERVICE,
      ...CORRECTION_CAUSES,
      CORRECTIONS_SERVICE,
      COSTS_SERVICE,
      TRANSFERS_SERVICE,
      NAMED_SERVICE,
      OPENING_SERVICE,
      DESTINATIONS_SERVICE,
      PAYOUT_RELEASES_SERVICE,
      BY_HAND_SERVICE,
      PAYOUTS_SERVICE,
      PLACED_GIFTS_SERVICE,
      MONEY_SERVICE,
      RECONCILIATION_SERVICE,
      REFUNDS_SERVICE,
      RESTRICTIONS_SERVICE,
      SERVICE,
      SETTLE_MONEY_SERVICE,
      SETTLEMENT_SERVICE,
      AGENTS_READS,
      "packages/api/src/files/kinds.ts",
      "packages/database/types/supabase.generated.ts",
    ]);
  });

  it("never touches the accounting table from the service, only its commands", () => {
    const service = read(SERVICE);

    expect(service).not.toMatch(
      /accounting_roots|accounting_policy_versions|accounting_destinations|accounting_native_|accounting_accounts|accounting_account_commands|accounting_board_designations|accounting_period_changes|accounting_book_checks|accounting_book_check_parts|private\.accounting_entr|accounting_entry_lines|accounting_mapping_|accounting_connection_attempts|accounting_provider_grants|accounting_grant_credentials|accounting_release_gifts|accounting_evidence_artifacts|accounting_terms_|accounting_connection_candidates|accounting_opening_files/u,
    );
    expect(service).not.toContain(".from(");
    expect(
      service
        .match(/\.rpc\(\s*"[a-z_]+"/gu)
        ?.map((call) => call.replace(/\s+/u, "")),
    ).toStrictEqual([
      '.rpc("reject_accounting_connection"',
      '.rpc("place_accounting_login"',
      '.rpc("read_accounting_doorway"',
      '.rpc("start_accounting_setup"',
      '.rpc("read_accounting_policy"',
      '.rpc("confirm_accounting_policy"',
      '.rpc("read_accounting_books"',
      '.rpc("prepare_native_books"',
      '.rpc("abandon_native_books"',
      '.rpc("approve_native_books"',
      '.rpc("read_accounting_chart"',
      '.rpc("change_accounting_account"',
      '.rpc("record_board_designation"',
      '.rpc("read_accounting_fund_mapping"',
      '.rpc("activate_accounting_fund_mapping"',
      '.rpc("read_accounting_periods"',
      '.rpc("change_accounting_period"',
      '.rpc("read_accounting_book_check"',
      '.rpc("check_accounting_books"',
      '.rpc("confirm_accounting_book_check"',
      '.rpc("read_accounting_release_review"',
      '.rpc("read_accounting_releases"',
      '.rpc("read_accounting_release"',
      '.rpc("create_accounting_release"',
      '.rpc("read_accounting_entries"',
      '.rpc("read_accounting_report"',
      '.rpc("read_accounting_report_lines"',
      '.rpc("read_accounting_report_gaps"',
      '.rpc("read_accounting_entry"',
      '.rpc("preview_accounting_entry"',
      '.rpc("post_accounting_entry"',
      '.rpc("import_accounting_journals"',
      '.rpc("read_accounting_connection"',
      '.rpc("begin_accounting_connection"',
      '.rpc("consume_accounting_connection"',
      '.rpc("stage_accounting_connection"',
      '.rpc("confirm_accounting_connection"',
      '.rpc("read_accounting_donor_terms"',
      '.rpc("decide_accounting_donor_terms"',
    ]);
  });

  it("never touches a bank table from the bank services, only their seven commands", () => {
    const services = BANK_SERVICES.map(read).join("\n");

    expect(services).not.toMatch(
      /tenant_bank_accounts|bank_statements|bank_statement_(withdrawals|repeats)|bank_evidence_observations/u,
    );
    expect(services).not.toContain(".from(");
    expect(
      services
        .match(/\.rpc\(\s*"[a-z_]+"/gu)
        ?.map((call) => call.replace(/\s+/u, "")),
    ).toStrictEqual([
      '.rpc("read_bank_evidence"',
      '.rpc("add_bank_account"',
      '.rpc("withdraw_bank_statement"',
      '.rpc("confirm_bank_evidence"',
      '.rpc("withdraw_bank_evidence"',
      '.rpc("check_bank_statement"',
      '.rpc("import_bank_statement"',
    ]);
  });

  it("reads payouts through their two commands and writes nothing", () => {
    const service = read(PAYOUTS_SERVICE);

    expect(service).not.toMatch(
      /processor_payouts|settlement_[a-z]+|\.from\(/u,
    );
    expect(service.match(/\.rpc\(\s*"[a-z_]+"/gu)).toStrictEqual([
      '.rpc("read_payouts"',
      '.rpc("read_payout"',
    ]);
  });

  it.each([
    [
      "the books an entity moved between",
      CHANGES_SERVICE,
      "read_accounting_book_changes",
    ],
    [
      "the money at the payment processor",
      MONEY_SERVICE,
      "read_processor_money",
    ],
  ])(
    "reads %s through their one command and writes nothing",
    (_what, file, command) => {
      const service = read(file);

      expect(service).not.toMatch(/private\.|\.from\(/u);
      expect(service.match(/\.rpc\(\s*"[a-z_]+"/gu)).toStrictEqual([
        `.rpc("${command}"`,
      ]);
    },
  );

  it("asks for the correction rules through the two commands of the policy alone", () => {
    const service = read(CORRECTIONS_SERVICE);

    expect(service).not.toMatch(/accounting_policy_versions|\.from\(/u);
    expect(service.match(/\.rpc\(\s*"[a-z_]+"/gu)).toStrictEqual([
      '.rpc("read_accounting_policy"',
      '.rpc("confirm_accounting_policy"',
    ]);
  });

  it("never touches a table of the opening from its service, only its two commands", () => {
    const service = read(OPENING_SERVICE);

    expect(service).not.toMatch(/accounting_opening_|accounting_native_/u);
    expect(service).not.toContain(".from(");
    expect(
      service
        .match(/\.rpc\(\s*"[a-z_]+"/gu)
        ?.map((call) => call.replace(/\s+/u, "")),
    ).toStrictEqual([
      '.rpc("read_opening_package"',
      '.rpc("keep_opening_file"',
    ]);
  });

  it("never touches a table of a bank reconciliation from its service, only its ten commands", () => {
    const service = read(RECONCILIATION_SERVICE);

    expect(service).not.toMatch(
      /bank_ledger_links|bank_reconciliation_(open_items|members|events)|tenant_bank_accounts|bank_statements|bank_evidence_observations|accounting_entr/u,
    );
    expect(service).not.toContain(".from(");
    expect(
      service
        .match(/\.rpc\(\s*"[a-z_]+"/gu)
        ?.map((call) => call.replace(/\s+/u, "")),
    ).toStrictEqual([
      '.rpc("read_bank_reconciliations"',
      '.rpc("read_bank_reconciliation"',
      '.rpc("read_bank_reconciliation_list"',
      '.rpc("read_finished_bank_reconciliation"',
      '.rpc("read_bank_evidence_changes"',
      '.rpc("accept_bank_evidence_change"',
      '.rpc("link_bank_ledger"',
      '.rpc("save_bank_reconciliation"',
      '.rpc("change_bank_matches"',
      '.rpc("settle_bank_reconciliation"',
    ]);
  });

  it.each([
    ["refunds", REFUNDS_SERVICE, "read_accounting_refund_review"],
    [
      "the payment processor's fees",
      COSTS_SERVICE,
      "read_accounting_cost_review",
    ],
    [
      "the payment processor's payouts",
      PAYOUT_RELEASES_SERVICE,
      "read_accounting_payout_review",
    ],
  ])(
    "releases %s through the two commands of such a release alone",
    (_what, file, review) => {
      const service = read(file);

      expect(service).not.toMatch(/private\.|\.from\(/u);
      expect(
        service
          .match(/\.rpc\(\s*"[a-z_]+"/gu)
          ?.map((call) => call.replace(/\s+/u, "")),
      ).toStrictEqual([`.rpc("${review}"`, '.rpc("create_accounting_release"']);
    },
  );

  it("reads and decides the gifts staff placed through two commands alone", () => {
    const service = read(PLACED_GIFTS_SERVICE);

    expect(service).not.toMatch(/private\.|\.from\(/u);
    expect(
      service
        .match(/\.rpc\(\s*"[a-z_]+"/gu)
        ?.map((call) => call.replace(/\s+/u, "")),
    ).toStrictEqual([
      '.rpc("read_accounting_placed_gifts"',
      '.rpc("decide_accounting_placed_gifts"',
    ]);
  });

  it("checks and posts a payout a person settles through two commands alone", () => {
    const service = read(BY_HAND_SERVICE);

    expect(service).not.toMatch(/private\.|\.from\(/u);
    expect(
      service
        .match(/\.rpc\(\s*"[a-z_]+"/gu)
        ?.map((call) => call.replace(/\s+/u, "")),
    ).toStrictEqual(['.rpc("preview_settled_payout"', '.rpc("settle_payout"']);
  });

  it("lists, checks and posts money that no gift explains through three commands alone", () => {
    const service = read(SETTLE_MONEY_SERVICE);

    expect(service).not.toMatch(/private\.|\.from\(/u);
    expect(
      service
        .match(/\.rpc\(\s*"[a-z_]+"/gu)
        ?.map((call) => call.replace(/\s+/u, "")),
    ).toStrictEqual([
      '.rpc("read_money_to_settle"',
      '.rpc("preview_settled_money"',
      '.rpc("settle_processor_money"',
    ]);
    expect(
      read("packages/api/src/admin/accounting/settle-money.ts").match(
        /capability: "[a-z._]+"/gu,
      ),
    ).toStrictEqual([
      'capability: "accounting.view"',
      'capability: "accounting.manage_setup"',
      'capability: "accounting.manage_setup"',
    ]);
  });

  it("reads what a month needs and closes it through two commands alone", () => {
    const service = read(CLOSE_SERVICE);

    expect(service).not.toMatch(/private\.|\.from\(/u);
    expect(
      service
        .match(/\.rpc\(\s*"[a-z_]+"/gu)
        ?.map((call) => call.replace(/\s+/u, "")),
    ).toStrictEqual([
      '.rpc("read_accounting_close"',
      '.rpc("hard_close_accounting_period"',
    ]);
  });

  it("reads and links the bank accounts of the payouts through two commands alone", () => {
    const service = read(DESTINATIONS_SERVICE);

    expect(service).not.toMatch(/private\.|\.from\(/u);
    expect(
      service
        .match(/\.rpc\(\s*"[a-z_]+"/gu)
        ?.map((call) => call.replace(/\s+/u, "")),
    ).toStrictEqual([
      '.rpc("read_payout_destinations"',
      '.rpc("link_payout_destination"',
    ]);
  });

  it("never touches a table of the restrictions from their service, only its five commands", () => {
    const service = read(RESTRICTIONS_SERVICE);

    expect(service).not.toMatch(
      /accounting_release_reviews|accounting_entry_lines|accounting_terms_decisions/u,
    );
    expect(service).not.toContain(".from(");
    expect(
      service
        .match(/\.rpc\(\s*"[a-z_]+"/gu)
        ?.map((call) => call.replace(/\s+/u, "")),
    ).toStrictEqual([
      '.rpc("read_accounting_restrictions"',
      '.rpc("read_restriction_evidence"',
      '.rpc("preview_restriction_release"',
      '.rpc("post_restriction_release"',
      '.rpc("review_restriction_evidence"',
    ]);
  });

  it("never touches a table of the books from transfers and loans, only their four commands", () => {
    const service = read(TRANSFERS_SERVICE);

    expect(service).not.toMatch(/private\.|\.from\(/u);
    expect(
      service
        .match(/\.rpc\(\s*"[a-z_]+"/gu)
        ?.map((call) => call.replace(/\s+/u, "")),
    ).toStrictEqual([
      '.rpc("read_fund_loans"',
      '.rpc("record_opening_fund_loan"',
      '.rpc("preview_fund_transfer"',
      '.rpc("post_fund_transfer"',
    ]);
  });

  it("never touches a table of the books from the entries that name a gift, only their three commands", () => {
    const service = read(NAMED_SERVICE);

    expect(service).not.toMatch(/private\.|\.from\(/u);
    expect(
      service
        .match(/\.rpc\(\s*"[a-z_]+"/gu)
        ?.map((call) => call.replace(/\s+/u, "")),
    ).toStrictEqual([
      '.rpc("read_named_entry_choices"',
      '.rpc("preview_named_entry"',
      '.rpc("post_named_entry"',
    ]);
  });

  it("keeps the app route a re-export and the route's own code free of database calls", () => {
    expect(read("apps/admin/app/api/admin/accounting/route.ts").trim()).toBe(
      'export { GET, POST } from "@asym/api/admin/accounting";',
    );
    expect(
      read("apps/admin/app/api/admin/accounting/policy/route.ts").trim(),
    ).toBe('export { GET, POST } from "@asym/api/admin/accounting/policy";');
    expect(
      read(
        "apps/admin/app/api/admin/accounting/policy/corrections/route.ts",
      ).trim(),
    ).toBe(
      'export { GET, POST } from "@asym/api/admin/accounting/corrections";',
    );
    expect(
      read("apps/admin/app/api/admin/accounting/periods/route.ts").trim(),
    ).toBe('export { GET, POST } from "@asym/api/admin/accounting/periods";');

    expect(
      read("apps/admin/app/api/admin/accounting/mapping/route.ts").trim(),
    ).toBe('export { GET, POST } from "@asym/api/admin/accounting/mapping";');

    expect(
      read("apps/admin/app/api/admin/accounting/terms/route.ts").trim(),
    ).toBe('export { GET, POST } from "@asym/api/admin/accounting/terms";');

    for (const [route, exported] of [
      ["books", "GET, POST"],
      ["books/abandon", "ABANDON as POST"],
      ["books/approve", "APPROVE as POST"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(`export { ${exported} } from "@asym/api/admin/accounting/books";`);
    }

    for (const [route, exported] of [
      ["", "GET"],
      ["files/", "FILE as POST"],
      ["files/[fileId]/", "FILE_DOWNLOAD as GET"],
      ["files/check/", "FILE_CHECK as POST"],
      ["files/keep/", "FILE_KEEP as POST"],
    ]) {
      expect(
        read(
          `apps/admin/app/api/admin/accounting/books/opening/${route}route.ts`,
        ).trim(),
      ).toBe(
        `export { ${exported} } from "@asym/api/admin/accounting/openings";`,
      );
    }

    for (const [route, exported] of [
      ["chart", "GET"],
      ["chart/accounts", "ACCOUNT as POST"],
      ["chart/designations", "DESIGNATION as POST"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(`export { ${exported} } from "@asym/api/admin/accounting/chart";`);
    }

    for (const [route, exported] of [
      ["book-check", "GET"],
      ["book-check/parts", "PART as POST"],
      ["book-check/confirm", "CONFIRMATION as POST"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(
        `export { ${exported} } from "@asym/api/admin/accounting/book-check";`,
      );
    }

    for (const [route, exported, module] of [
      ["close", "GET, POST", "close"],
      ["releases", "GET, POST", "releases"],
      ["releases/costs", "POST", "cost-releases"],
      ["releases/costs/review", "REVIEW as POST", "cost-releases"],
      ["releases/payouts", "POST", "payout-releases"],
      ["releases/payouts/review", "REVIEW as POST", "payout-releases"],
      ["releases/payouts/by-hand", "POST", "payouts-by-hand"],
      [
        "releases/payouts/by-hand/preview",
        "PREVIEW as POST",
        "payouts-by-hand",
      ],
      ["payout-destinations", "GET, POST", "payout-destinations"],
      ["processor-money", "GET", "processor-money"],
      ["terms/placed", "GET, POST", "placed-gifts"],
      ["releases/refunds", "POST", "refund-releases"],
      ["releases/refunds/review", "REVIEW as POST", "refund-releases"],
      ["settle-money", "GET, POST", "settle-money"],
      ["settle-money/preview", "PREVIEW as POST", "settle-money"],
      ["releases/release", "GET", "release"],
      ["releases/review", "GET", "release-review"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(
        `export { ${exported} } from "@asym/api/admin/accounting/${module}";`,
      );
    }

    for (const file of [
      "cost-releases.ts",
      "payout-releases.ts",
      "refund-releases.ts",
    ]) {
      expect(read(`packages/api/src/admin/accounting/${file}`)).toContain(
        '{ capability: "accounting.release", roleClasses: ["staff"] }',
      );
    }

    for (const file of [
      "close.ts",
      "payout-destinations.ts",
      "payouts-by-hand.ts",
    ]) {
      expect(read(`packages/api/src/admin/accounting/${file}`)).toContain(
        '{ capability: "accounting.manage_setup", roleClasses: ["staff"] }',
      );
    }

    for (const [route, exported] of [
      ["bank", "GET"],
      ["bank/accounts", "ACCOUNT as POST"],
      ["bank/confirmations", "CONFIRMATION as POST"],
      ["bank/confirmations/withdraw", "WITHDRAWAL as POST"],
      ["bank/statements/withdraw", "STATEMENT_WITHDRAWAL as POST"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(`export { ${exported} } from "@asym/api/admin/accounting/bank";`);
    }

    for (const [route, exported] of [
      ["bank/files", "FILE as POST"],
      ["bank/files/check", "FILE_CHECK as POST"],
      ["bank/files/[fileId]", "FILE_DOWNLOAD as GET"],
      ["bank/statements", "STATEMENT as POST"],
      ["bank/statements/check", "CHECK as POST"],
      ["bank/statements/columns", "COLUMNS as POST"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(
        `export { ${exported} } from "@asym/api/admin/accounting/bank-statements";`,
      );
    }

    expect(
      read(
        "apps/admin/app/api/admin/accounting/reconciliation/evidence/route.ts",
      ),
    ).toBe(
      'export {\n  ACCEPTANCE as POST,\n  EVIDENCE as GET,\n} from "@asym/api/admin/accounting/reconciliation";\n',
    );

    for (const [route, exported] of [
      ["reconciliation", "GET"],
      ["reconciliation/finished", "FINISHED as GET"],
      ["reconciliation/links", "LINK as POST"],
      ["reconciliation/list", "LIST as GET"],
      ["reconciliation/matches", "MATCHES as POST"],
      ["reconciliation/one", "ONE as GET"],
      ["reconciliation/settlements", "SETTLEMENT as POST"],
      ["reconciliation/statements", "STATEMENT as POST"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(
        `export { ${exported} } from "@asym/api/admin/accounting/reconciliation";`,
      );
    }

    for (const [route, exported] of [
      ["payouts", "GET"],
      ["payouts/[payoutId]", "PAYOUT as GET"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(
        `export { ${exported} } from "@asym/api/admin/accounting/payouts";`,
      );
    }

    for (const [route, exported] of [
      ["entries", "GET, POST"],
      ["entries/import", "IMPORT as POST"],
      ["entries/preview", "PREVIEW as POST"],
      ["entries/[entryId]", "ENTRY as GET"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(
        `export { ${exported} } from "@asym/api/admin/accounting/entries";`,
      );
    }

    for (const [route, exported] of [
      ["restrictions", "GET"],
      ["restrictions/evidence", "EVIDENCE as GET"],
      ["restrictions/releases", "POST"],
      ["restrictions/releases/preview", "PREVIEW as POST"],
      ["restrictions/reviews", "REVIEW as POST"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(
        `export { ${exported} } from "@asym/api/admin/accounting/restrictions";`,
      );
    }

    for (const [route, exported] of [
      ["fund-transfers", "GET, POST, PUT"],
      ["fund-transfers/preview", "PREVIEW as POST"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(
        `export { ${exported} } from "@asym/api/admin/accounting/fund-transfers";`,
      );
    }

    for (const [route, exported] of [
      ["named-entries", "GET, POST"],
      ["named-entries/preview", "PREVIEW as POST"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(
        `export { ${exported} } from "@asym/api/admin/accounting/named-entries";`,
      );
    }

    for (const [route, exported] of [
      ["reports", "GET"],
      ["reports/lines", "LINES as GET"],
      ["reports/gaps", "GAPS as GET"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(
        `export { ${exported} } from "@asym/api/admin/accounting/reports";`,
      );
    }

    for (const [route, exported] of [
      ["connection", "GET"],
      ["connection/begin", "BEGIN as POST"],
      ["connection/confirm", "CONFIRM as POST"],
      ["connection/quickbooks/callback", "CALLBACK as GET"],
      ["connection/xero/callback", "CALLBACK as GET"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(
        `export { ${exported} } from "@asym/api/admin/accounting/connection";`,
      );
    }

    expect(
      read(
        "apps/admin/app/api/admin/accounting/connection/changes/route.ts",
      ).trim(),
    ).toBe('export { GET } from "@asym/api/admin/accounting/book-changes";');

    expect(
      read(
        "apps/admin/app/api/admin/accounting/auditor-export/route.ts",
      ).trim(),
    ).toBe('export { GET } from "@asym/api/admin/accounting/auditor-export";');

    for (const file of [
      "auditor-export-answer.ts",
      "auditor-export-checks.ts",
      "auditor-export-csv.ts",
      "auditor-export-files.ts",
      "auditor-export-policy.ts",
      "auditor-export-rows.ts",
      "auditor-export.ts",
      "bank.ts",
      "bank-reading.ts",
      "bank-answer.ts",
      "bank-rows.ts",
      "bank-statements.ts",
      "bank-words.ts",
      "entries.ts",
      "entries-rows.ts",
      "expense-answers.ts",
      "journal-answer.ts",
      "file-values.ts",
      "index.ts",
      "policy.ts",
      "policy-responses.ts",
      "corrections.ts",
      "corrections-answer.ts",
      "corrections-rows.ts",
      "book-changes.ts",
      "book-changes-answer.ts",
      "book-changes-rows.ts",
      "book-check.ts",
      "book-check-answer.ts",
      "book-check-rows.ts",
      "books.ts",
      "chart.ts",
      "connection.ts",
      "connection-answer.ts",
      "connection-return.ts",
      "connection-rows.ts",
      "connection-setup.ts",
      "close-answer.ts",
      "close-rows.ts",
      "close.ts",
      "cost-releases-answer.ts",
      "cost-releases-rows.ts",
      "evidence-review-answer.ts",
      "evidence-review-rows.ts",
      "cost-releases.ts",
      "fund-transfers.ts",
      "fund-transfers-answer.ts",
      "mapping.ts",
      "payout-destinations-answer.ts",
      "payout-destinations-rows.ts",
      "payout-destinations.ts",
      "payout-releases-answer.ts",
      "payout-releases-rows.ts",
      "payout-releases.ts",
      "payouts.ts",
      "payouts-answer.ts",
      "payouts-by-hand-answer.ts",
      "payouts-by-hand-rows.ts",
      "payouts-by-hand.ts",
      "payouts-rows.ts",
      "periods.ts",
      "placed-gifts-answer.ts",
      "placed-gifts-rows.ts",
      "placed-gifts.ts",
      "provider.ts",
      "processor-costs.ts",
      "processor-money-answer.ts",
      "processor-money-rows.ts",
      "processor-money.ts",
      "processor-payouts.ts",
      "reconciled-balance.ts",
      "reconciliation.ts",
      "reconciliation-answer.ts",
      "reconciliation-rows.ts",
      "refund-releases-answer.ts",
      "refund-releases-rows.ts",
      "refund-releases.ts",
      "release-review.ts",
      "release.ts",
      "releases.ts",
      "reports-figures.ts",
      "reports-results.ts",
      "reports-rows.ts",
      "reports.ts",
      "restrictions.ts",
      "restrictions-answer.ts",
      "restrictions-rows.ts",
      "settle-money-answer.ts",
      "settle-money-facts.ts",
      "settle-money-rows.ts",
      "settle-money.ts",
      "terms.ts",
      "responses.ts",
    ]) {
      expect(read(`packages/api/src/admin/accounting/${file}`)).not.toMatch(
        /\.rpc\(|\.from\(/u,
      );
    }

    for (const file of [
      "auditor-export-book.ts",
      "auditor-export-manifest.ts",
      "credential-seal.ts",
      "quickbooks.ts",
      "xero.ts",
    ]) {
      expect(read(`packages/api/src/admin/accounting/${file}`)).not.toMatch(
        /\.rpc\(|(?<!\bBuffer)\.from\(|supabase/u,
      );
    }
  });

  it("gives the page the answer shapes only, never the service", () => {
    const page = appSources()
      .filter((file) => file.startsWith("apps/admin/app/(app)/accounting/"))
      .map(read)
      .join("\n");

    expect(new Set(page.match(/@asym\/api\/[a-z/-]+/gu))).toStrictEqual(
      new Set([
        "@asym/api/admin/accounting/answer",
        "@asym/api/admin/accounting/auditor-export-answer",
        "@asym/api/admin/accounting/bank-answer",
        "@asym/api/admin/accounting/book-changes-answer",
        "@asym/api/admin/accounting/book-check-answer",
        "@asym/api/admin/accounting/chart-answer",
        "@asym/api/admin/accounting/close-answer",
        "@asym/api/admin/accounting/corrections-answer",
        "@asym/api/admin/accounting/connection-answer",
        "@asym/api/admin/accounting/cost-releases-answer",
        "@asym/api/admin/accounting/entries-answer",
        "@asym/api/admin/accounting/expense-answers",
        "@asym/api/admin/accounting/evidence-review-answer",
        "@asym/api/admin/accounting/file-values",
        "@asym/api/admin/accounting/journal-answer",
        "@asym/api/admin/accounting/named-entries-answer",
        "@asym/api/admin/accounting/named-facts",
        "@asym/api/admin/accounting/payout-destinations-answer",
        "@asym/api/admin/accounting/payout-releases-answer",
        "@asym/api/admin/accounting/payouts-by-hand-answer",
        "@asym/api/admin/accounting/placed-gifts-answer",
        "@asym/api/admin/accounting/processor-money-answer",
        "@asym/api/admin/accounting/processor-payouts",
        "@asym/api/admin/accounting/processor-costs",
        "@asym/api/admin/accounting/fund-transfers-answer",
        "@asym/api/admin/accounting/native-choices",
        "@asym/api/admin/accounting/mapping-answer",
        "@asym/api/admin/accounting/opening-answer",
        "@asym/api/admin/accounting/opening-package",
        "@asym/api/admin/accounting/terms-answer",
        "@asym/api/admin/accounting/payouts-answer",
        "@asym/api/admin/accounting/periods-answer",
        "@asym/api/files/uploads-closed",
        "@asym/api/money",
        "@asym/api/admin/accounting/reconciliation-answer",
        "@asym/api/admin/accounting/refund-releases-answer",
        "@asym/api/admin/accounting/releases-answer",
        "@asym/api/admin/accounting/reports-answer",
        "@asym/api/admin/accounting/reports-figures",
        "@asym/api/admin/accounting/restrictions-answer",
        "@asym/api/admin/accounting/settle-money-answer",
        "@asym/api/admin/accounting/settle-money-facts",
      ]),
    );
  });
});
