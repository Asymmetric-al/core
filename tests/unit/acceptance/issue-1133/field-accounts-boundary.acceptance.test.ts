import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

const API = "packages/api/src/field-accounts";

const PAGE = "apps/admin/app/(app)/field-accounts";
const RECORDS_PAGE = "apps/admin/app/(app)/settings/records";

const DASHBOARD = "packages/missionary/components";

const MIGRATION =
  "supabase/migrations/20270313036000_al1134_field_accounts_doorway.sql";

const ASSIGNMENTS_MIGRATION =
  "supabase/migrations/20270357270000_al1136_support_assignments.sql";

const PEOPLE_MIGRATION =
  "supabase/migrations/20270357366653_al1137_people_and_access.sql";

const MISSIONARY_SUPPORT = [
  "apps/missionary/app/api/missionary/support/route.ts",
  "apps/missionary/app/support/page-client.tsx",
  "apps/missionary/app/support/recorded-support.tsx",
  "apps/missionary/components/own-support-data.ts",
];

const MISSIONARY_EXPENSES = "apps/missionary/app/expenses";

const isOfExpenses = (file: string) =>
  file === "apps/missionary/components/own-expenses-data.ts" ||
  /^apps\/missionary\/app\/(?:api\/missionary\/)?expenses\//u.test(file);

const ACCEPTED_WORDS = [
  '"Associated with this support balance"',
  '"Not associated with this support balance"',
  '"Not associated with this support balance yet"',
  /`\$\{name\} is associated with this support balance\.`/gu,
  /`\$\{name\} will be associated with this support balance from the time you chose\.`/gu,
  '"No balance moves. No closed history changes."',
  "<p> They can open this support account when they sign in, if your organization shows it to missionaries. Giving access doesn’t associate them with this support balance. </p>",
];

const MONEY_WORDS =
  /current_funding|current_amount|donations?\b|posted_gift|amount|balance|\bsum\(|\btotal/iu;

function pageShowsMoney(text: string) {
  let remaining = text.replaceAll(/\s+/gu, " ");

  for (const label of ACCEPTED_WORDS) {
    remaining = remaining.replaceAll(label, "");
  }

  return MONEY_WORDS.test(remaining) || /\p{Sc}\s*\d/u.test(remaining);
}

const SOURCES_MIGRATION =
  "supabase/migrations/20270357365582_al1144_support_sources.sql";

const EXPENSES_MIGRATION =
  "supabase/migrations/20270357366768_al1184_expense_program.sql";

const CLOSE_MIGRATION =
  "supabase/migrations/20270357366928_al1148_support_cycle_close.sql";

const read = (file: string) => readFileSync(path.resolve(ROOT, file), "utf-8");

const sourcesOf = (folder: string) =>
  readdirSync(path.resolve(ROOT, folder), { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map(({ name }) => read(`${folder}/${name}`))
    .join("\n");

const filesNaming = (pattern: string) =>
  execFileSync(
    "git",
    ["grep", "--untracked", "-liE", pattern, "--", "apps", "packages"],
    { cwd: ROOT, encoding: "utf-8" },
  )
    .trim()
    .split("\n")
    .toSorted();

const assignments = (() => {
  const migration = read(ASSIGNMENTS_MIGRATION);

  return migration.slice(
    migration.indexOf(
      "CREATE FUNCTION tenant_guard.read_field_support_assignments",
    ),
    migration.indexOf("CREATE OR REPLACE FUNCTION authz."),
  );
})();

const people = (() => {
  const migration = read(PEOPLE_MIGRATION);

  return migration.slice(
    migration.indexOf("CREATE FUNCTION tenant_guard.read_field_support_people"),
    migration.indexOf("CREATE OR REPLACE FUNCTION authz."),
  );
})();

const sources = (() => {
  const migration = read(SOURCES_MIGRATION);

  return migration.slice(
    migration.indexOf("CREATE TABLE private.field_support_sources"),
  );
})();

describe("AL-1134, AL-1136, AL-1137 and AL-1144: one way in to Field Accounts", () => {
  it("names the database functions in the service alone, besides the generated types", () => {
    expect(
      filesNaming(
        "read_field_accounts_doorway|field_support_(assignment|pe|participant)|read_own_support_accounts",
      ),
    ).toStrictEqual([
      `${API}/service.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
  });

  it("names the database functions of AL-1144 in their own part of the service alone", () => {
    expect(filesNaming("field_support_(source|target)")).toStrictEqual([
      `${API}/support-source-operations.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
    expect(
      [
        ...read(`${API}/support-source-operations.ts`).matchAll(
          /\.rpc\(\s*"([a-z_]+)"/gu,
        ),
      ].map(([, name]) => name),
    ).toStrictEqual(["read_field_support_sources", "set_field_support_source"]);
    expect(
      read(
        "apps/admin/app/api/admin/field-accounts/support-sources/route.ts",
      ).trim(),
    ).toBe(
      'export { GET, POST } from "@asym/api/field-accounts/support-sources";',
    );
  });

  it("has four queries, two commands and no table read", () => {
    const service = read(`${API}/service.ts`);
    expect(
      [...service.matchAll(/\.rpc\(\s*"([a-z_]+)"/gu)].map(([, name]) => name),
    ).toStrictEqual([
      "read_field_accounts_doorway",
      "read_field_support_assignments",
      "create_field_support_assignment",
      "read_field_support_people",
      "save_field_support_person",
      "read_own_support_accounts",
    ]);
    expect(service.match(/\.rpc\(/gu)).toHaveLength(6);
    expect(
      [...service.matchAll(/^ {4}async (\w+)/gmu)].map(([, name]) => name),
    ).toStrictEqual([
      "getDoorway",
      "listSupportAssignments",
      "createSupportAssignment",
      "listSupportPeople",
      "saveSupportPerson",
      "listOwnSupportAccounts",
    ]);
    expect(sourcesOf(API)).not.toContain(".from(");
    expect(sourcesOf(API).match(/\.rpc\(/gu)).toHaveLength(8);
    expect(
      read("apps/admin/app/api/admin/field-accounts/route.ts").trim(),
    ).toBe('export { GET } from "@asym/api/field-accounts";');
    expect(
      read(
        "apps/admin/app/api/admin/field-accounts/support-assignments/route.ts",
      ).trim(),
    ).toBe(
      'export { GET, POST } from "@asym/api/field-accounts/support-assignments";',
    );
    expect(
      read("apps/admin/app/api/admin/field-accounts/people/route.ts").trim(),
    ).toBe('export { GET, POST } from "@asym/api/field-accounts/people";');
    expect(
      read("apps/missionary/app/api/missionary/support/route.ts").trim(),
    ).toBe('export { GET } from "@asym/api/field-accounts/own-accounts";');
  });

  it("names publication commands only in FieldAccountOperationsService and its generated types", () => {
    const publication = `${API}/publication`;
    expect(filesNaming("(read|save)_field_account_publication")).toStrictEqual([
      `${publication}/operations.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
    expect(
      [...sourcesOf(publication).matchAll(/\.rpc\(\s*"([a-z_]+)"/gu)].map(
        ([, name]) => name,
      ),
    ).toStrictEqual([
      "read_field_account_publication",
      "save_field_account_publication",
    ]);
    expect(sourcesOf(publication)).not.toContain(".from(");
    expect(
      read(
        "apps/admin/app/api/admin/field-accounts/publication/route.ts",
      ).trim(),
    ).toBe('export { GET, POST } from "@asym/api/field-accounts/publication";');
  });

  it("keeps AL-1222 behind the review and correction operations", () => {
    const corrections = `${API}/opening-corrections`;

    expect(
      filesNaming(
        "read_field_account_opening_corrections|correct_field_account_opening",
      ),
    ).toStrictEqual([
      `${corrections}/operations.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
    expect(
      [...sourcesOf(corrections).matchAll(/\.rpc\(\s*"([a-z_]+)"/gu)].map(
        ([, name]) => name,
      ),
    ).toStrictEqual([
      "read_field_account_opening_corrections",
      "correct_field_account_opening",
    ]);
    expect(sourcesOf(corrections)).not.toMatch(
      /\.from\(|stripe|payout|fetch\(|inngest|resend/iu,
    );
    expect(
      read(
        "apps/admin/app/api/admin/field-accounts/opening-corrections/route.ts",
      ).trim(),
    ).toBe(
      'export { GET, POST } from "@asym/api/field-accounts/opening-corrections";',
    );
  });

  it("keeps AL-1221 behind one start command and one private receipt lookup", () => {
    const start = `${API}/start`;

    expect(
      filesNaming("read_field_account_start|start_field_accounts"),
    ).toStrictEqual([
      `${start}/operations.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
    expect(
      [...sourcesOf(start).matchAll(/\.rpc\(\s*"([a-z_]+)"/gu)].map(
        ([, name]) => name,
      ),
    ).toStrictEqual(["start_field_accounts", "read_field_account_start"]);
    expect(sourcesOf(start)).not.toMatch(
      /\.from\(|stripe|payout|fetch\(|inngest|resend/iu,
    );
    expect(
      read("apps/admin/app/api/admin/field-accounts/start/route.ts").trim(),
    ).toBe('export { GET, POST } from "@asym/api/field-accounts/start";');
  });

  it("names the database functions of AL-1219 in their own part of the service alone", () => {
    const shadow = `${API}/opening-shadow`;
    const routes = "apps/admin/app/api/admin/field-accounts/opening-shadow";

    expect(
      filesNaming("(read|start|continue)_field_account_opening_shadow"),
    ).toStrictEqual([
      `${shadow}/operations.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
    expect(
      [...sourcesOf(shadow).matchAll(/\.rpc\(\s*"([a-z_]+)"/gu)].map(
        ([, name]) => name,
      ),
    ).toStrictEqual([
      "read_field_account_opening_shadow",
      "start_field_account_opening_shadow",
      "continue_field_account_opening_shadow",
    ]);
    expect(sourcesOf(shadow)).not.toContain(".from(");
    expect(sourcesOf(shadow)).not.toMatch(
      /stripe|transfer|payout|fetch\(|inngest|resend/iu,
    );
    expect(read(`${routes}/route.ts`).trim()).toBe(
      'export { GET, POST } from "@asym/api/field-accounts/opening-shadow";',
    );
    expect(read(`${routes}/continue/route.ts`).trim()).toBe(
      'export { POST } from "@asym/api/field-accounts/opening-shadow/continue";',
    );
  });

  it("names the database functions of AL-1139 in their own part of the service alone, and gives the page its answer shapes", () => {
    const updates = `${API}/support-updates`;

    expect(filesNaming("(read|save)_field_support_updates")).toStrictEqual([
      `${updates}/operations.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
    expect(
      [...sourcesOf(updates).matchAll(/\.rpc\(\s*"([a-z_]+)"/gu)].map(
        ([, name]) => name,
      ),
    ).toStrictEqual([
      "read_field_support_updates",
      "save_field_support_updates",
    ]);
    expect(sourcesOf(updates)).not.toContain(".from(");
    expect(
      read(
        "apps/admin/app/api/admin/field-accounts/support-updates/route.ts",
      ).trim(),
    ).toBe(
      'export { GET, POST } from "@asym/api/field-accounts/support-updates";',
    );
    expect(
      new Set(
        sourcesOf(`${PAGE}/support-updates`).match(/@asym\/api\/[a-z/-]+/gu),
      ),
    ).toStrictEqual(
      new Set([
        "@asym/api/field-accounts/answer",
        "@asym/api/field-accounts/support-updates/answer",
      ]),
    );
  });

  it("reads no amount or balance for who gets updates, and hands none of them to a sender (AL-1139)", () => {
    const updates =
      sourcesOf(`${API}/support-updates`) +
      sourcesOf(`${PAGE}/support-updates`);

    expect(pageShowsMoney(updates)).toBe(false);
    expect(updates).not.toMatch(
      /inngest|resend|sendgrid|twilio|web-push|step\.run|communication_events|\bfetch\(/iu,
    );
  });

  it("names the database functions of AL-1184 in their own part of the service alone", () => {
    const expenses = `${API}/expenses`;

    expect(filesNaming("(read|save)_expense_program")).toStrictEqual([
      `${expenses}/program-operations.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
    expect(
      filesNaming(
        "read_own_expenses|read_submitted_expenses|(save|submit|decide)_expense_claim|close_expense_draft|record_expense_card_payment",
      ),
    ).toStrictEqual([
      `${expenses}/claim-operations.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
    expect(
      [
        ...new Set(
          [
            ...sourcesOf(expenses).matchAll(
              /"((?:read|save|submit|close|decide|record)_[a-z_]+)"/gu,
            ),
          ].map(([, name]) => String(name)),
        ),
      ].toSorted(),
    ).toStrictEqual([
      "close_expense_draft",
      "decide_expense_claim",
      "read_expense_program",
      "read_own_expenses",
      "read_submitted_expenses",
      "record_expense_card_payment",
      "save_expense_claim",
      "save_expense_program",
      "submit_expense_claim",
    ]);
    expect(sourcesOf(expenses).match(/\.rpc\(/gu)).toHaveLength(8);
    expect(sourcesOf(expenses)).not.toContain(".from(");
    expect(
      read(
        "apps/admin/app/api/admin/field-accounts/expense-program/route.ts",
      ).trim(),
    ).toBe(
      'export { GET, POST } from "@asym/api/field-accounts/expenses/program";',
    );
    expect(
      read("apps/admin/app/api/admin/field-accounts/expenses/route.ts").trim(),
    ).toBe(
      'export { GET, POST } from "@asym/api/field-accounts/expenses/submitted";',
    );
    expect(
      read("apps/missionary/app/api/missionary/expenses/route.ts").trim(),
    ).toBe(
      'export { GET, POST } from "@asym/api/field-accounts/expenses/own-expenses";',
    );
  });

  it("names the database functions of AL-1212 in their own part of the service alone", () => {
    const reimbursements = `${API}/reimbursements`;
    const pages = "apps/admin/app/api/admin/field-accounts/reimbursements";

    expect(
      filesNaming(
        "read_reimbursements|read_reimbursement_packages|(prepare|release)_reimbursement_package|record_reimbursement_payment",
      ),
    ).toStrictEqual([
      `${reimbursements}/operations.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
    expect(sourcesOf(reimbursements).match(/\.rpc\(/gu)).toHaveLength(5);
    expect(sourcesOf(reimbursements)).not.toContain(".from(");

    for (const [route, words] of [
      [
        "route.ts",
        'export { GET, POST } from "@asym/api/field-accounts/reimbursements";',
      ],
      [
        "packages/route.ts",
        'export { GET, POST } from "@asym/api/field-accounts/reimbursements/packages";',
      ],
      [
        "packages/release/route.ts",
        'export { POST } from "@asym/api/field-accounts/reimbursements/release";',
      ],
      [
        "packages/download/route.ts",
        'export { GET } from "@asym/api/field-accounts/reimbursements/download";',
      ],
    ] as const) {
      expect(read(`${pages}/${route}`).trim()).toBe(words);
    }
  });

  it("names the database functions of AL-1218 in their own part of the service alone", () => {
    const opening = `${API}/opening`;
    const pages = "apps/admin/app/api/admin/field-accounts/opening";

    expect(
      filesNaming(
        "read_field_account_openings|(review|save)_field_account_opening",
      ),
    ).toStrictEqual([
      `${opening}/operations.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
    expect(sourcesOf(opening).match(/\.rpc\(/gu)).toHaveLength(3);
    expect(sourcesOf(opening)).not.toContain(".from(");

    for (const [route, words] of [
      [
        "route.ts",
        'export { GET, POST } from "@asym/api/field-accounts/opening";',
      ],
      [
        "review/route.ts",
        'export { GET } from "@asym/api/field-accounts/opening/review";',
      ],
      [
        "withdraw/route.ts",
        'export { POST } from "@asym/api/field-accounts/opening/withdraw";',
      ],
    ] as const) {
      expect(read(`${pages}/${route}`).trim()).toBe(words);
    }
  });

  it("hands over and records reimbursements without touching a support balance, the books or a provider", () => {
    const migration = read(
      "supabase/migrations/20270357366854_al1212_claim_payment.sql",
    ).replaceAll(/^\s*--.*$/gmu, "");

    expect(migration).not.toMatch(
      /private\.(?:field_account|accounting|settlement|native)_|posted_gift|donations?\b|stripe/iu,
    );
    expect(sourcesOf(`${API}/reimbursements`)).not.toMatch(
      /stripe|transfer|payout|fetch\(|inngest|resend/iu,
    );
  });

  it("names the database functions of AL-1149 in their own part of the service alone", () => {
    const cycles = `${API}/cycles`;
    const pages = "apps/admin/app/api/admin/field-accounts/cycles";

    expect(
      filesNaming(
        "read_field_account_(cycles|close)|close_field_account_cycle|choose_field_account_cadence",
      ),
    ).toStrictEqual([
      `${cycles}/operations.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
    expect(
      [...sourcesOf(cycles).matchAll(/\.rpc\(\s*"([a-z_]+)"/gu)].map(
        ([, name]) => name,
      ),
    ).toStrictEqual([
      "read_field_account_cycles",
      "read_field_account_close",
      "close_field_account_cycle",
      "choose_field_account_cadence",
    ]);
    expect(sourcesOf(cycles).match(/\.rpc\(/gu)).toHaveLength(4);
    expect(sourcesOf(cycles)).not.toContain(".from(");

    for (const [route, words] of [
      ["route.ts", 'export { GET } from "@asym/api/field-accounts/cycles";'],
      [
        "statements/route.ts",
        'export { GET } from "@asym/api/field-accounts/cycles/statements";',
      ],
      [
        "close/route.ts",
        'export { POST } from "@asym/api/field-accounts/cycles/close";',
      ],
      [
        "cadence/route.ts",
        'export { POST } from "@asym/api/field-accounts/cycles/cadence";',
      ],
    ] as const) {
      expect(read(`${pages}/${route}`).trim()).toBe(words);
    }
  });

  it("closes a support cycle by adding its own records and the audit alone, with no change to a gift, a balance or the books and no call to a provider", () => {
    const migration = read(CLOSE_MIGRATION).replaceAll(/^\s*--.*$/gmu, "");

    expect(
      new Set(
        [
          ...migration.matchAll(
            /\b(INSERT INTO|UPDATE|DELETE FROM|MERGE INTO)\s+((?:public|private|authz|platform)\.[a-z_]+)/gu,
          ),
        ].map(([, change, table]) => `${change} ${table}`),
      ),
    ).toStrictEqual(
      new Set([
        "INSERT INTO private.field_account_ingestion",
        "INSERT INTO private.field_account_cadences",
        "INSERT INTO private.field_account_closes",
        "INSERT INTO private.field_account_close_lines",
        "INSERT INTO private.field_account_close_items",
        "INSERT INTO private.field_account_assessment_determinations",
        "INSERT INTO public.audit_logs",
      ]),
    );
    expect(migration).not.toMatch(
      /process_field_account_gift|private\.(?:accounting|native|bank)_|quickbooks|xero|net\.http|inngest|resend/iu,
    );
    expect(sourcesOf(`${API}/cycles`)).not.toMatch(
      /stripe|quickbooks|xero|fetch\(|inngest|resend/iu,
    );
  });

  it("names the database functions of AL-1150 in their own part of the service alone, those of staff apart from those of the job", () => {
    const checks = `${API}/checks`;
    const pages = "apps/admin/app/api/admin/field-accounts/checks";

    expect(filesNaming("(read|repair)_field_account_integrity")).toStrictEqual([
      `${checks}/operations.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
    expect(
      filesNaming(
        "due_field_account_integrity|[^_]check_field_account_integrity",
      ),
    ).toStrictEqual([
      `${checks}/worker.ts`,
      `${API}/gift-recovery.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
    expect(
      [...sourcesOf(checks).matchAll(/\.rpc\(\s*"([a-z_]+)"/gu)].map(
        ([, name]) => name,
      ),
    ).toStrictEqual([
      "read_field_account_integrity",
      "repair_field_account_integrity_case",
    ]);
    expect(sourcesOf(checks).match(/\.rpc\(/gu)).toHaveLength(2);
    expect(sourcesOf(checks)).not.toMatch(
      /\.from\(|stripe|quickbooks|xero|fetch\(|inngest|resend/iu,
    );

    for (const [route, words] of [
      ["route.ts", 'export { GET } from "@asym/api/field-accounts/checks";'],
      [
        "repair/route.ts",
        'export { POST } from "@asym/api/field-accounts/checks/repair";',
      ],
    ] as const) {
      expect(read(`${pages}/${route}`).trim()).toBe(words);
    }
  });

  it("names the database functions of AL-1217 in their own part of the service alone", () => {
    const records = `${API}/records`;
    const pages = "apps/admin/app/api/admin/field-accounts/records";

    expect(
      filesNaming(
        "read_field_record|save_field_records|(place|release)_field_records|record_field_record",
      ),
    ).toStrictEqual([
      `${records}/operations.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
    expect(
      [...sourcesOf(records).matchAll(/\.rpc\(\s*"([a-z_]+)"/gu)].map(
        ([, name]) => name,
      ),
    ).toStrictEqual([
      "read_field_records",
      "read_field_record_list",
      "save_field_records_period",
      "place_field_records_hold",
      "release_field_records_hold",
      "record_field_record_results",
    ]);
    expect(sourcesOf(records).match(/\.rpc\(/gu)).toHaveLength(6);
    expect(sourcesOf(records)).not.toContain(".from(");
    expect(sourcesOf(records)).not.toMatch(
      /fetch\(|inngest|resend|stripe|storage/iu,
    );

    for (const [route, words] of [
      ["route.ts", 'export { GET } from "@asym/api/field-accounts/records";'],
      [
        "list/route.ts",
        'export { GET } from "@asym/api/field-accounts/records/list";',
      ],
      [
        "period/route.ts",
        'export { POST } from "@asym/api/field-accounts/records/period";',
      ],
      [
        "holds/route.ts",
        'export { POST } from "@asym/api/field-accounts/records/holds";',
      ],
      [
        "holds/release/route.ts",
        'export { POST } from "@asym/api/field-accounts/records/release";',
      ],
      [
        "results/route.ts",
        'export { POST } from "@asym/api/field-accounts/records/results";',
      ],
    ] as const) {
      expect(read(`${pages}/${route}`).trim()).toBe(words);
    }
  });

  it("sets up expenses without a gift, a Field Account, an accounting record or a support assignment's lock", () => {
    const migration = read(EXPENSES_MIGRATION);

    const program = migration.slice(
      migration.indexOf("BEGIN;"),
      migration.indexOf("CREATE OR REPLACE FUNCTION authz."),
    );

    expect(
      new Set(program.match(/\b(?:public|private|authz|platform)\.[a-z_]+/gu)),
    ).toStrictEqual(
      new Set([
        "private.expense_program_versions",
        "private.expense_program_version_on",
        "private.expense_program_time_zone",
        "private.expense_program_can_start",
        "private.expense_reviewer_problem",
        "private.environment_kind",
        "private.field_account_default_currencies",
        "private.field_support_participants",
        "private.field_support_effective_end",
        "private.profile_display_name",
        "private.refuse_posted_fact_mutation",
        "authz.assignment_capabilities",
        "authz.assignment_legal_entities",
        "authz.memberships",
        "public.account_links",
        "public.audit_logs",
        "public.legal_entities",
        "public.parties",
        "public.read_expense_program",
        "public.save_expense_program",
        "public.tenants",
      ]),
    );
    expect(program.match(/hashtextextended\(\s*'[a-z_]+/gu)).toStrictEqual([
      expect.stringContaining("'expense_program"),
    ]);
  });

  it("leaves no word of expenses in the donor app, and keeps them to their own files in the missionary app", () => {
    expect(
      filesNaming("expense[ _-]?(program|claim|report)|expenses").filter(
        (file) =>
          /^(?:apps\/(?:missionary|donor)|packages\/missionary)\//u.test(
            file,
          ) && !isOfExpenses(file),
      ),
    ).toStrictEqual([
      "apps/missionary/components/app-shell.tsx",
      "apps/missionary/components/app-sidebar.tsx",
      "apps/missionary/components/navigation-items.ts",
      "apps/missionary/components/navigation-search.tsx",
    ]);
  });

  it("rejects a balance amount even when it borrows an association label", () => {
    expect(pageShowsMoney("<p>this support balance</p>")).toBe(true);
    expect(pageShowsMoney("<p>this support balance: $100</p>")).toBe(true);
    expect(pageShowsMoney('"Associated with this support balance: $100"')).toBe(
      true,
    );
    expect(
      pageShowsMoney('<p>{"Associated with this support balance"}</p>'),
    ).toBe(false);
    expect(
      pageShowsMoney('<p>{"Associated with this support balance"}: $100</p>'),
    ).toBe(true);
    expect(pageShowsMoney(`Page \${page} of 100`)).toBe(false);
  });

  it("reads no gift, fund or stored balance on the way to its answer", () => {
    const migration = read(MIGRATION);

    const reader = migration.slice(
      migration.indexOf(
        "CREATE FUNCTION tenant_guard.read_field_accounts_doorway",
      ),
      migration.indexOf("CREATE OR REPLACE FUNCTION authz."),
    );

    expect(
      new Set(reader.match(/\b(?:public|private|authz|platform)\.[a-z_]+/gu)),
    ).toStrictEqual(
      new Set([
        "public.legal_entities",
        "authz.assignment_legal_entities",
        "public.read_field_accounts_doorway",
      ]),
    );

    expect(reader).not.toMatch(/currency/iu);
    expect(pageShowsMoney(sourcesOf(PAGE))).toBe(false);

    for (const text of [
      reader,
      assignments,
      people,
      sourcesOf(API).replace(read(`${API}/own-answer.ts`), ""),
      MISSIONARY_SUPPORT.flatMap((file) =>
        file.endsWith("/recorded-support.tsx") ? [] : [read(file)],
      ).join("\n"),
    ]) {
      expect(text).not.toMatch(MONEY_WORDS);
    }
  });

  it("reads and writes its own tables, and Support Hub's nowhere", () => {
    expect(
      new Set(
        assignments.match(/\b(?:public|private|authz|platform)\.[a-z_]+/gu),
      ),
    ).toStrictEqual(
      new Set([
        "private.field_support_assignments",
        "private.normalize_fund_text",
        "private.field_accounts",
        "private.field_account_default_currencies",
        "public.legal_entities",
        "public.audit_logs",
        "authz.assignment_legal_entities",
        "public.read_field_support_assignments",
        "public.create_field_support_assignment",
      ]),
    );
  });

  it("resolves support access from memberships and grants alone", () => {
    const helper =
      /CREATE FUNCTION authz\.assignment_support_assignments\([^;]*?AS \$\$([^$]*)\$\$;/u.exec(
        read(PEOPLE_MIGRATION),
      );

    expect.assert(helper?.[1]);

    const objects = helper[1].match(
      /\b(?:public|private|authz|platform|tenant_guard)\.[a-z_][a-z_0-9]*/giu,
    );

    expect(new Set(objects)).toStrictEqual(
      new Set(["authz.memberships", "authz.assignment_support_grants"]),
    );
  });

  it("asks for access in one place, and reads no team, role name, contact detail or Support Hub record for it", () => {
    expect(
      new Set(people.match(/\b(?:public|private|authz|platform)\.[a-z_]+/gu)),
    ).toStrictEqual(
      new Set([
        "private.field_support_assignments",
        "private.field_support_participants",
        "private.field_support_participant_ends",
        "private.field_support_effective_end",
        "private.field_accounts",
        "private.require_fresh_staff_proof",
        "private.caller_profile_id",
        "authz.assignment_legal_entities",
        "authz.assignment_support_grants",
        "authz.assignment_support_assignments",
        "authz.memberships",
        "public.account_links",
        "public.audit_logs",
        "public.crm_command_logs",
        "public.legal_entities",
        "public.missionaries",
        "public.parties",
        "public.read_field_support_people",
        "public.save_field_support_person",
        "public.read_own_support_accounts",
      ]),
    );

    const own = people.slice(
      people.indexOf("CREATE FUNCTION tenant_guard.read_own_support_accounts"),
      people.indexOf("CREATE FUNCTION public."),
    );

    expect(
      new Set(own.match(/\b(?:public|private|authz|platform)\.[a-z_]+/gu)),
    ).toStrictEqual(
      new Set([
        "authz.assignment_support_assignments",
        "private.field_accounts",
        "public.legal_entities",
      ]),
    );
  });

  it("links missionaries and funds to assignments without reading a gift or an amount", () => {
    expect(
      new Set(sources.match(/\b(?:public|private|authz|platform)\.[a-z_]+/gu)),
    ).toStrictEqual(
      new Set([
        "private.field_support_sources",
        "private.field_support_target_link",
        "private.field_support_assignments",
        "private.refuse_posted_fact_mutation",
        "private.import_person_touch",
        "private.worker_public_name_in_tenant",
        "public.funds",
        "public.missionaries",
        "public.parties",
        "public.audit_logs",
        "public.tenants",
        "authz.assignment_legal_entities",
        "public.read_field_support_sources",
        "public.set_field_support_source",
      ]),
    );
    expect(sources).not.toMatch(
      /current_funding|current_amount|donations?\b|posted_gift|amount|balance|\bsum\(|\btotal/iu,
    );
  });

  it("gives the page the answer shapes only, never the service", () => {
    expect(
      new Set(
        (sourcesOf(PAGE) + sourcesOf(`${PAGE}/publication`)).match(
          /@asym\/api\/[a-z/-]+/gu,
        ),
      ),
    ).toStrictEqual(
      new Set([
        "@asym/api/field-accounts/answer",
        "@asym/api/field-accounts/publication/answer",
        "@asym/api/field-accounts/support-source-answer",
      ]),
    );
    expect(
      new Set(
        (
          sourcesOf(`${PAGE}/expenses`) +
          sourcesOf(MISSIONARY_EXPENSES) +
          read("apps/missionary/components/own-expenses-data.ts")
        ).match(/@asym\/api\/[a-z/-]+/gu),
      ),
    ).toStrictEqual(
      new Set([
        "@asym/api/field-accounts/expenses/claim-answer",
        "@asym/api/money",
      ]),
    );
    expect(
      new Set(
        sourcesOf(`${PAGE}/reimbursements`).match(/@asym\/api\/[a-z/-]+/gu),
      ),
    ).toStrictEqual(
      new Set([
        "@asym/api/field-accounts/reimbursements/answer",
        "@asym/api/money",
      ]),
    );
    expect(
      new Set(sourcesOf(`${PAGE}/checks`).match(/@asym\/api\/[a-z/-]+/gu)),
    ).toStrictEqual(new Set(["@asym/api/field-accounts/checks/answer"]));
    expect(
      new Set(sourcesOf(`${PAGE}/cycles`).match(/@asym\/api\/[a-z/-]+/gu)),
    ).toStrictEqual(
      new Set(["@asym/api/field-accounts/cycles/answer", "@asym/api/money"]),
    );
    expect(
      new Set(sourcesOf(RECORDS_PAGE).match(/@asym\/api\/[a-z/-]+/gu)),
    ).toStrictEqual(new Set(["@asym/api/field-accounts/records/answer"]));
    expect(
      new Set(sourcesOf(`${PAGE}/set-up`).match(/@asym\/api\/[a-z/-]+/gu)),
    ).toStrictEqual(
      new Set([
        "@asym/api/field-accounts/opening/answer",
        "@asym/api/field-accounts/opening-corrections/answer",
        "@asym/api/field-accounts/opening-shadow/answer",
        "@asym/api/field-accounts/readiness/answer",
        "@asym/api/field-accounts/start/answer",
        "@asym/api/money",
      ]),
    );
  });

  it("never says on the set-up page that support is ready to use, or that the start is done (AL-1218)", () => {
    const besideTheFixedSentence = sourcesOf(`${PAGE}/set-up`).split(
      "Read-only comparison - no balances, reservations, obligations, statements, messages, accounting releases, payroll drafts, reimbursements, provider writes, or external feeds will be created.",
    );

    expect(besideTheFixedSentence).toHaveLength(2);
    expect(besideTheFixedSentence.join("")).not.toMatch(
      /\bavailable\b|(?<!\{ROUTE\}\/)withdraw(?!n")|\bpayable\b|\bpayroll\b|\breconciled\b|\bsettled\b|\bcomplete[ds]?\b|everything (?:is )?connected|all clear|\d%|your money/iu,
    );
  });

  it("never says on the account checks page that money can be spent, was paid out or is reconciled, and promises no time", () => {
    expect(sourcesOf(`${PAGE}/checks`)).not.toMatch(
      /\bavailable\b|withdraw|\bpayable\b|\bpaid\b|\bposted\b|reconciled|\bcomplete\b|\bwithin (?:an?|\d+)\b|\bhours?\b|\bminutes\b/iu,
    );
  });

  it("never offers to pay, or calls a payment settled, on the reimbursements page", () => {
    expect(sourcesOf(`${PAGE}/reimbursements`)).not.toMatch(
      /(?<!doesn’t )send money|retry payment|mark(?:ed)? (?:as )?paid|\bsync\b|\bsettled\b|\breconciled\b|>\s*pay\b|"pay\b/iu,
    );
  });

  it("promises no archive, removal or legal safety on the records page", () => {
    expect(sourcesOf(RECORDS_PAGE)).not.toMatch(
      /safely archived|\barchived?\b|deleted everywhere|transferred|\bcomplian(?:t|ce)\b|legally safe|guaranteed/iu,
    );
  });

  it("keeps portal, giving analytics and checkout projections out of Field Accounts (AL-1135)", () => {
    for (const folder of [API, PAGE]) {
      expect(sourcesOf(folder), folder).not.toMatch(
        /missionary-portal|missionary\/portal|missionaries\/metrics|useMissionaryPortal|useDonationMetrics|analytics-model|giving-summary|dashboard-view|checkout-words|recipientLine|raisedCents/iu,
      );
    }
  });

  it("keeps the retired wallet and direct gift promises out of the money views (AL-1135)", () => {
    expect(existsSync(path.join(ROOT, DASHBOARD, "balance-card.tsx"))).toBe(
      false,
    );

    const views = [
      [API, sourcesOf(API)],
      ["Missionary support", MISSIONARY_SUPPORT.map(read).join("\n")],
      [
        "Publication",
        sourcesOf(`${API}/publication`) + sourcesOf(`${PAGE}/publication`),
      ],
      [
        PAGE,
        sourcesOf(PAGE).replaceAll(/Withdraw access|kind: "withdraw"/gu, ""),
      ],
      ["Workspace", read("packages/api/src/missionary-portal/service.ts")],
      ["Snapshot", read("packages/api/src/missionary-portal/model.ts")],
      ["Portal", read("packages/database/hooks/missionary-portal.ts")],
      ["Gift metrics", read("packages/lib/hooks/use-donation-metrics.ts")],
      ["Analytics", sourcesOf("apps/missionary/app/analytics")],
      ["Home", sourcesOf(`${DASHBOARD}/home`)],
      ["Dashboard", read(`${DASHBOARD}/dashboard-home.tsx`)],
      ["Support", read(`${DASHBOARD}/dashboard-view.ts`)],
      ["Giving", read(`${DASHBOARD}/giving-breakdown-chart.tsx`)],
      [
        "Chart",
        read("packages/missionary/internal/charts/giving-breakdown-view.tsx"),
      ],
    ] as const;

    for (const [name, source] of views) {
      expect(source, name).not.toMatch(
        /current_?funding|current_?amount|available\s+funds|\bwithdraw(?:able)?\b|\byour\s+money\b/iu,
      );
      expect(source, name).not.toMatch(
        /100%\s+direct|full\s+control|(?:directly|(?:gift|donation)s?\s+go(?:es)?)\s+(?:to|into)\s+(?:(?:the|a|your)\s+)?(?:\$\{|(?:worker|missionary|field account|you)\b)/iu,
      );
    }
  });

  it("leaves no trace in the donor app, and in the missionary app only a person's own support and expenses", () => {
    expect(
      filesNaming("field[ _-]?account").filter(
        (file) =>
          /^(?:apps\/(?:missionary|donor)|packages\/missionary)\//u.test(
            file,
          ) && !isOfExpenses(file),
      ),
    ).toStrictEqual(MISSIONARY_SUPPORT);
  });
});
