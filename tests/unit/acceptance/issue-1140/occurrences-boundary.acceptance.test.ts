import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

const MIGRATION =
  "supabase/migrations/20270357366687_al1140_field_account_occurrences.sql";

const SETTLEMENT = "supabase/migrations/20270357366785_al1144_live_balance.sql";

const PUBLICATION =
  "supabase/migrations/20270357366789_al1153_support_publication.sql";

const LATE_REFUND =
  "supabase/migrations/20270357366807_al3702_late_refund_excess.sql";

const CLOSE =
  "supabase/migrations/20270357366916_al1148_support_cycle_close.sql";

const INTEGRITY =
  "supabase/migrations/20270357366919_al1150_field_account_integrity.sql";

const RECORDS = "supabase/migrations/20270357366921_al1217_field_records.sql";

const OPENING =
  "supabase/migrations/20270357366922_al1218_opening_manifest.sql";

const OPENING_WORKER_FUNDS =
  "supabase/migrations/20270357366925_al1218_opening_worker_funds.sql";

const START =
  "supabase/migrations/20270357366917_al1144_gifts_at_the_start.sql";

const OPENING_SHADOW =
  "supabase/migrations/20270357366926_al1219_opening_shadow.sql";

const UPDATES = "supabase/migrations/20270357366791_al1139_support_updates.sql";

const OPENING_RECORDS =
  "supabase/migrations/20270357366927_al1217_opening_records.sql";

const READINESS =
  "supabase/migrations/20270357366929_al1220_field_account_readiness.sql";

const CORRECTION =
  "supabase/migrations/20270357366931_al1222_opening_corrections.sql";

const CUTOVER =
  "supabase/migrations/20270357366930_al1221_start_field_accounts.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270357366687_al1140_field_account_occurrences.sql";

const filesNaming = (pattern: string, ...folders: string[]) => {
  try {
    return execFileSync(
      "git",
      ["grep", "--untracked", "-lE", pattern, "--", ...folders],
      { cwd: ROOT, encoding: "utf-8" },
    )
      .trim()
      .split("\n")
      .toSorted();
  } catch (error) {
    if (error instanceof Error && "status" in error && error.status === 1) {
      return [];
    }

    throw error;
  }
};

const OUTSIDE_A_COMMENT = "^([^-]|-[^-])*";

const codeOf = (file: string) =>
  readFileSync(path.resolve(ROOT, file), "utf-8").replaceAll(
    /^\s*--.*$/gmu,
    "",
  );

const functionText = (name: string) => {
  const text = readFileSync(path.resolve(ROOT, MIGRATION), "utf-8");
  const start = text.indexOf(`FUNCTION ${name}(`);

  return text.slice(start, text.indexOf("\n$$;", start));
};

describe("AL-1140 and AL-1143: one way to write under a field account", () => {
  it.each([
    "append_field_account_occurrence",
    "field_accounts_started_at",
    "field_account_(occurrences|entries|coverage|assessment_policies)",
  ])(
    "keeps %s private to occurrence, settlement, the scoped publication reader, the close, the records schedule, the opening, the seam for the start, its comparison, the check of the accounts, the check for a waiting notice, the review, the cutover and its corrections",
    (pattern) => {
      const reads = !pattern.startsWith("append_");

      expect(
        filesNaming(`${OUTSIDE_A_COMMENT}(${pattern})`, "supabase"),
      ).toStrictEqual([
        MIGRATION,
        SETTLEMENT,
        ...(reads
          ? [
              PUBLICATION,
              UPDATES,
              ...(pattern.startsWith("field_account_") ? [LATE_REFUND] : []),
              CLOSE,
              START,
              INTEGRITY,
            ]
          : []),
        ...(pattern.startsWith("field_account_") ? [RECORDS] : []),
        ...(reads ? [OPENING, OPENING_WORKER_FUNDS, OPENING_SHADOW] : []),
        ...(pattern.startsWith("field_accounts_") ? [OPENING_RECORDS] : []),
        ...(reads ? [READINESS] : []),
        ...(pattern.startsWith("field_accounts_") ? [CUTOVER] : [CORRECTION]),
        ROLLBACK,
        ...(pattern.startsWith("field_account_")
          ? [
              "supabase/migrations/rollback_20270357366785_al1144_live_balance.sql",
              "supabase/migrations/rollback_20270357366807_al3702_late_refund_excess.sql",
              "supabase/migrations/rollback_20270357366916_al1148_support_cycle_close.sql",
            ]
          : []),
        ...(reads
          ? [
              "supabase/migrations/rollback_20270357366917_al1144_gifts_at_the_start.sql",
              "supabase/migrations/rollback_20270357366925_al1218_opening_worker_funds.sql",
            ]
          : []),
        ...(pattern.startsWith("field_accounts_")
          ? [CUTOVER.replace("migrations/", "migrations/rollback_")]
          : []),
      ]);
      expect(filesNaming(pattern, "apps", "packages")).toStrictEqual([]);
    },
  );

  it.each([PUBLICATION, START])(
    "creates no entry and changes no start boundary in %s",
    (file) => {
      expect(readFileSync(path.resolve(ROOT, file), "utf-8")).not.toMatch(
        /(?:INSERT INTO|UPDATE|DELETE FROM) private\.field_account_(?:occurrences|entries|coverage)|FUNCTION private\.field_accounts_started_at|append_field_account_occurrence/iu,
      );
    },
  );

  it("asks for the live balance once when it publishes", () => {
    const sql = readFileSync(path.resolve(ROOT, PUBLICATION), "utf-8");
    expect(sql.match(/private\.field_account_live_balance\(/gu)).toHaveLength(
      1,
    );
  });

  it("closes a cycle in its own tables: no occurrence, gift or start is written, and accounting is not asked", () => {
    const sql = codeOf(CLOSE);

    expect(
      new Set(
        [
          ...sql.matchAll(
            /(?:INSERT INTO|UPDATE(?= [a-z])|DELETE FROM) ([a-z_.]+)/gu,
          ),
        ].map(([, table]) => table),
      ),
    ).toStrictEqual(
      new Set([
        "private.field_account_ingestion",
        "private.field_account_close_items",
        "private.field_account_close_lines",
        "private.field_account_assessment_determinations",
        "private.field_account_closes",
        "private.field_account_cadences",
        "public.audit_logs",
      ]),
    );
    expect(sql).not.toMatch(
      /private\.(?:accounting_|native_)|append_field_account_occurrence|process_field_account_gift|FUNCTION private\.field_accounts_started_at|workflow_dispatch|pg_net|net\.http/iu,
    );
    expect(sql.match(/private\.field_account_live_balance\(/gu)).toHaveLength(
      1,
    );
  });

  it("checks and repairs in its own tables: what was posted is only read, and a missing gift goes through its own posting", () => {
    const sql = readFileSync(path.resolve(ROOT, INTEGRITY), "utf-8").replaceAll(
      /^\s*--.*$/gmu,
      "",
    );

    expect(
      new Set(
        [
          ...sql.matchAll(
            /(?:INSERT INTO|UPDATE(?= [a-z])|DELETE FROM|MERGE INTO) ([a-z_.]+)/gu,
          ),
        ].map(([, table]) => table),
      ),
    ).toStrictEqual(
      new Set([
        "private.field_account_integrity_cases",
        "private.field_account_integrity_events",
        "private.field_account_integrity_checkpoints",
        "public.audit_logs",
      ]),
    );
    expect(sql.match(/private\.process_field_account_gift\(/gu)).toHaveLength(
      1,
    );
    expect(sql).not.toMatch(
      /private\.(?:accounting_|native_)|append_field_account_occurrence|FUNCTION private\.(?:field_accounts_started_at|field_account_opening|field_account_cycle_review)|close_field_account_cycle|capture_field_account_ingestion|workflow_dispatch|pg_net|net\.http/iu,
    );
  });

  it("starts no cycle: an entity without a verified opening has no answer to go on from", () => {
    const sql = readFileSync(path.resolve(ROOT, CLOSE), "utf-8");

    for (const [name, nothing] of [
      [
        "field_account_opening",
        "SELECT NULL::TEXT, NULL::DATE, NULL::BIGINT, NULL::UUID, NULL::TEXT WHERE FALSE;",
      ],
      [
        "field_account_opening_positions",
        "SELECT NULL::UUID, NULL::BIGINT WHERE FALSE;",
      ],
    ] as const) {
      const start = sql.indexOf(`CREATE FUNCTION private.${name}(`);
      expect(sql.slice(start, sql.indexOf("\n$$;", start))).toContain(
        `AS $$\n  ${nothing}`,
      );
    }
  });

  it("says how long an occurrence is kept without writing one, reading an amount or asking whether anything started", () => {
    const sql = codeOf(RECORDS);

    expect(
      new Set(
        [
          ...sql.matchAll(
            /(?:INSERT INTO|UPDATE(?= [a-z])|DELETE FROM) ([a-z_.]+)/gu,
          ),
        ].map(([, table]) => table),
      ),
    ).toStrictEqual(
      new Set([
        "private.field_records_purposes",
        "private.field_records_choices",
        "private.field_records_impacts",
        "private.field_records_results",
        "private.field_records_holds",
        "private.field_records_hold_releases",
        "public.audit_logs",
      ]),
    );
    expect(sql).not.toMatch(
      /private\.(?:accounting_|native_)|append_field_account_occurrence|field_accounts_started_at|_minor\b|pg_net|net\.http/iu,
    );
  });

  it.each([
    ["compares an opening with the gifts", OPENING_SHADOW],
    ["checks a waiting notice", UPDATES],
    ["reads the dates of a late refund", LATE_REFUND],
    ["keeps the records of an opening", OPENING_RECORDS],
    ["reviews a first start", READINESS],
  ])(
    "%s without creating an entry or changing the start boundary",
    (_, migration) => {
      expect(codeOf(migration)).not.toMatch(
        /(?:INSERT INTO|UPDATE|DELETE FROM) private\.field_account_(?:occurrences|entries|coverage)|FUNCTION private\.field_accounts_started_at|append_field_account_occurrence/iu,
      );
    },
  );

  it("prepares an opening without creating an entry or changing the start boundary", () => {
    const folder = path.resolve(ROOT, "supabase/migrations");

    const files = readdirSync(folder).filter((name) =>
      name.includes("_al1218_opening_"),
    );

    expect(files).toEqual(
      expect.arrayContaining(
        [OPENING, OPENING_WORKER_FUNDS].map((file) => path.basename(file)),
      ),
    );

    for (const file of files) {
      expect(
        readFileSync(path.resolve(folder, file), "utf-8"),
        file,
      ).not.toMatch(
        /(?:INSERT INTO|UPDATE|DELETE FROM) private\.field_account_(?:occurrences|entries|coverage)|FUNCTION private\.field_accounts_started_at|append_field_account_occurrence/iu,
      );
    }
  });

  it("settles through the existing append alone, independent of accounting and the start decision", () => {
    const sql = readFileSync(path.resolve(ROOT, SETTLEMENT), "utf-8");
    expect(sql).not.toMatch(
      /private\.(?:accounting_|native_)|CREATE (?:OR REPLACE )?FUNCTION private\.field_accounts_started_at/iu,
    );
    expect(sql).not.toMatch(
      /(?:INSERT INTO|UPDATE|DELETE FROM) private\.field_account_(?:occurrences|entries|coverage)/iu,
    );
    expect(
      sql.match(
        /CREATE CONSTRAINT TRIGGER [a-z_]+\s+AFTER INSERT ON public\.posted_gift[a-z_]*\s+DEFERRABLE INITIALLY DEFERRED/gu,
      ),
    ).toHaveLength(4);
  });

  it("answers not started for every entity, from no table", () => {
    expect(functionText("private.field_accounts_started_at")).toMatch(
      /AS \$\$\s+SELECT NULL::TIMESTAMPTZ, NULL::TEXT WHERE FALSE;$/u,
    );
  });

  it("opens an assignment without reading a gift, an amount or a balance", () => {
    const command = functionText(
      "tenant_guard.create_field_support_assignment",
    );

    expect(
      new Set(command.match(/\b(?:public|private|authz|platform)\.[a-z_]+/gu)),
    ).toStrictEqual(
      new Set([
        "private.field_support_assignments",
        "private.normalize_fund_text",
        "private.field_accounts",
        "private.field_account_default_currencies",
        "private.field_account_assessment_policies",
        "public.legal_entities",
        "public.audit_logs",
        "authz.assignment_legal_entities",
      ]),
    );
    expect(command).not.toMatch(
      /donation|posted_gift|amount|balance|\bsum\(/iu,
    );
  });
});
