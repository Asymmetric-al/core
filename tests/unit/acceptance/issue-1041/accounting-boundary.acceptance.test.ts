import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

const SERVICE = "packages/api/src/admin/accounting/service.ts";

const BANK_SERVICES = [
  "packages/api/src/admin/accounting/bank-service.ts",
  "packages/api/src/admin/accounting/bank-statement-service.ts",
];

const CORRECTION_CAUSES =
  "packages/api/src/admin/accounting/corrections-answer.ts";

const CORRECTIONS_SERVICE =
  "packages/api/src/admin/accounting/corrections-service.ts";

const OPENING_SERVICE = "packages/api/src/admin/accounting/opening-service.ts";

const DATABASE_NAMES =
  /accounting_roots|accounting_source_|accounting_policy|accounting_gift_|accounting_books_position|accounting_posting_intent|accounting_effect_line|accounting_coverage_unit|admit_posted_gift_to_accounting|read_accounting_doorway|start_accounting_setup|accounting_destinations|accounting_native_|accounting_books_state|read_accounting_books|(prepare|abandon|approve)_native_books|native_books_can_start|accounting_accounts|accounting_account_commands|accounting_board_designations|accounting_designations_on|native_posting_admission|native_policy_|read_accounting_chart|change_accounting_account|record_board_designation|accounting_period_changes|native_period|accounting_entry_(lines|closed|complete)|native_entry|(read|preview|post)_accounting_entr|read_accounting_report|accounting_gifts_not_released|accounting_posted_gifts_changed|accounting_report_figure|read_accounting_periods|change_accounting_period|accounting_mapping_|(read|activate)_accounting_fund_mapping|accounting_connection_attempts|accounting_provider_grants|accounting_grant_credentials|accounting_destination_connections|(read|begin|consume|stage|reject|confirm)_accounting_connection|outside_books_can_connect|accounting_release|accounting_evidence_artifacts|accounting_terms_|accounting_line_terms|(read|decide)_accounting_donor_terms|native_expense_problems|native_shared_cost_left|accounting_connection_candidates|place_accounting_login|tenant_bank_accounts|bank_statements|bank_statement_(withdrawals|repeats)|bank_evidence_observations|read_bank_evidence|add_bank_account|(check|import|withdraw)_bank_statement|(start|pending|open)_bank_statement_file|(confirm|withdraw)_bank_evidence|accounting_opening_|(read_opening_package|(keep|start|pending|open)_opening_file)/u;

const read = (file: string) => readFileSync(path.resolve(ROOT, file), "utf-8");

function filesNamingTheDatabase() {
  return execFileSync(
    "git",
    [
      "grep",
      "--untracked",
      "-lE",
      DATABASE_NAMES.source,
      "--",
      "apps",
      "packages",
    ],
    { cwd: ROOT, encoding: "utf-8" },
  )
    .trim()
    .split("\n")
    .toSorted();
}

describe("AL-1041: one way in to Accounting", () => {
  it("names the accounting tables and commands in the services alone, besides the kinds of its files, the cause named after a policy and the generated types", () => {
    expect(filesNamingTheDatabase()).toStrictEqual([
      ...BANK_SERVICES,
      CORRECTION_CAUSES,
      CORRECTIONS_SERVICE,
      OPENING_SERVICE,
      SERVICE,
      "packages/api/src/files/kinds.ts",
      "packages/database/types/supabase.generated.ts",
    ]);
  });

  it("never touches the accounting table from the service, only its commands", () => {
    const service = read(SERVICE);

    expect(service).not.toMatch(
      /accounting_roots|accounting_policy_versions|accounting_destinations|accounting_native_|accounting_accounts|accounting_account_commands|accounting_board_designations|accounting_period_changes|private\.accounting_entr|accounting_entry_lines|accounting_mapping_|accounting_connection_attempts|accounting_provider_grants|accounting_grant_credentials|accounting_release_gifts|accounting_evidence_artifacts|accounting_terms_|accounting_connection_candidates|accounting_opening_files/u,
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

    for (const [route, exported, module] of [
      ["releases", "GET, POST", "releases"],
      ["releases/release", "GET", "release"],
      ["releases/review", "GET", "release-review"],
    ]) {
      expect(
        read(`apps/admin/app/api/admin/accounting/${route}/route.ts`).trim(),
      ).toBe(
        `export { ${exported} } from "@asym/api/admin/accounting/${module}";`,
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

    for (const [route, exported] of [
      ["entries", "GET, POST"],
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

    for (const file of [
      "bank.ts",
      "bank-reading.ts",
      "bank-answer.ts",
      "bank-rows.ts",
      "bank-statements.ts",
      "bank-words.ts",
      "entries.ts",
      "entries-rows.ts",
      "index.ts",
      "policy.ts",
      "policy-responses.ts",
      "corrections.ts",
      "corrections-answer.ts",
      "corrections-rows.ts",
      "books.ts",
      "chart.ts",
      "connection.ts",
      "connection-answer.ts",
      "connection-return.ts",
      "connection-rows.ts",
      "connection-setup.ts",
      "mapping.ts",
      "periods.ts",
      "provider.ts",
      "release-review.ts",
      "release.ts",
      "releases.ts",
      "reports-figures.ts",
      "reports-rows.ts",
      "reports.ts",
      "terms.ts",
      "responses.ts",
    ]) {
      expect(read(`packages/api/src/admin/accounting/${file}`)).not.toMatch(
        /\.rpc\(|\.from\(/u,
      );
    }

    for (const file of ["credential-seal.ts", "quickbooks.ts", "xero.ts"]) {
      expect(read(`packages/api/src/admin/accounting/${file}`)).not.toMatch(
        /\.rpc\(|(?<!\bBuffer)\.from\(|supabase/u,
      );
    }
  });

  it("gives the page the answer shapes only, never the service", () => {
    const page = [
      "accounting-api.ts",
      "accounts.tsx",
      "amounts.ts",
      "bank-api.ts",
      "bank-forms.tsx",
      "bank-import-columns.tsx",
      "bank-import-look.tsx",
      "bank-import.tsx",
      "bank-reading-words.ts",
      "bank-rows.tsx",
      "bank-statements.tsx",
      "bank-words.ts",
      "bank.tsx",
      "books-form.tsx",
      "books-funds.tsx",
      "books-preparation.tsx",
      "books-words.ts",
      "books.tsx",
      "change-form.tsx",
      "chart-fields.tsx",
      "chart-list.tsx",
      "chart-words.ts",
      "choice-field.tsx",
      "connection-api.ts",
      "connection-words.ts",
      "connection.tsx",
      "correction-rules-form.tsx",
      "correction-rules-preview.tsx",
      "correction-rules-words.ts",
      "correction-rules.tsx",
      "designations.tsx",
      "donor-terms-api.ts",
      "donor-terms-form.tsx",
      "donor-terms-item.tsx",
      "donor-terms-words.ts",
      "donor-terms.tsx",
      "doorway-states.tsx",
      "entries-words.ts",
      "entries.tsx",
      "entry-form.tsx",
      "entry-lines.tsx",
      "entry-page.tsx",
      "entry-writer.tsx",
      "fund-mapping-api.ts",
      "fund-mapping-list.tsx",
      "fund-mapping-review.tsx",
      "fund-mapping-words.ts",
      "fund-mapping.tsx",
      "gift-rules-form.tsx",
      "gift-rules-words.ts",
      "gift-rules.tsx",
      "moment.tsx",
      "native-fields.tsx",
      "native-words.ts",
      "opening-answers.tsx",
      "opening-api.ts",
      "opening-between.tsx",
      "opening-file.ts",
      "opening-files.tsx",
      "opening-import.tsx",
      "opening-line-form.tsx",
      "opening-lines.tsx",
      "opening-look.tsx",
      "opening-merge.ts",
      "opening-missing.tsx",
      "opening-words.ts",
      "opening.tsx",
      "page-client.tsx",
      "page.tsx",
      "periods-words.ts",
      "periods.tsx",
      "reading-failed.tsx",
      "release-lines.tsx",
      "release-list.tsx",
      "release-review.tsx",
      "release-words.ts",
      "releases-api.ts",
      "releases.tsx",
      "reports/activities.tsx",
      "reports/figure-lines.tsx",
      "reports/financial-position.tsx",
      "reports/page-client.tsx",
      "reports/page.tsx",
      "reports/report-address.ts",
      "reports/report-choices.tsx",
      "reports/report-state.tsx",
      "reports/report-table.tsx",
      "reports/report-words.ts",
      "reports/reports-api.ts",
      "reports/trial-balance.tsx",
      "reports/use-reports.ts",
      "rule-list.tsx",
      "started-books.tsx",
      "text-field.tsx",
      "use-bank.ts",
      "use-change.tsx",
      "use-chart-change.tsx",
      "use-chart.tsx",
      "use-connection.ts",
      "use-donor-terms.ts",
      "use-entries.tsx",
      "use-fund-mapping.ts",
      "use-periods.tsx",
      "use-releases.ts",
    ]
      .map((file) => read(`apps/admin/app/(app)/accounting/${file}`))
      .join("\n");

    expect(new Set(page.match(/@asym\/api\/[a-z/-]+/gu))).toStrictEqual(
      new Set([
        "@asym/api/admin/accounting/answer",
        "@asym/api/admin/accounting/bank-answer",
        "@asym/api/admin/accounting/chart-answer",
        "@asym/api/admin/accounting/corrections-answer",
        "@asym/api/admin/accounting/connection-answer",
        "@asym/api/admin/accounting/entries-answer",
        "@asym/api/admin/accounting/native-choices",
        "@asym/api/admin/accounting/mapping-answer",
        "@asym/api/admin/accounting/opening-answer",
        "@asym/api/admin/accounting/opening-package",
        "@asym/api/admin/accounting/terms-answer",
        "@asym/api/admin/accounting/periods-answer",
        "@asym/api/money",
        "@asym/api/admin/accounting/native-choices",
        "@asym/api/admin/accounting/releases-answer",
        "@asym/api/admin/accounting/reports-answer",
        "@asym/api/admin/accounting/reports-figures",
      ]),
    );
  });
});
