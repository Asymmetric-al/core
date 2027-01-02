import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

const MIGRATION =
  "supabase/migrations/20270357366687_al1140_field_account_occurrences.sql";

const SETTLEMENT = "supabase/migrations/20270357366785_al1144_live_balance.sql";

const PUBLICATION =
  "supabase/migrations/20270357366789_al1153_support_publication.sql";

const UPDATES = "supabase/migrations/20270357366791_al1139_support_updates.sql";

const LATE_REFUND =
  "supabase/migrations/20270357366807_al3702_late_refund_excess.sql";

const EARLIER_ACTIVITY =
  "supabase/migrations/20270358101400_al3702_field_activity_lookup.sql";

const RESTORE_ACTIVITY =
  "supabase/migrations/rollback_20270358101400_al3702_field_activity_lookup.sql";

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
    "keeps %s private to occurrence, settlement, the scoped publication reader, the check for a waiting notice and the dates of a late refund and the check for earlier activity",
    (pattern) => {
      expect(filesNaming(pattern, "supabase")).toStrictEqual([
        MIGRATION,
        SETTLEMENT,
        ...(pattern.startsWith("append_") ? [] : [PUBLICATION, UPDATES]),
        ...(pattern.startsWith("field_account_")
          ? [LATE_REFUND, EARLIER_ACTIVITY]
          : []),
        ROLLBACK,
        ...(pattern.startsWith("field_account_")
          ? [
              "supabase/migrations/rollback_20270357366785_al1144_live_balance.sql",
              "supabase/migrations/rollback_20270357366807_al3702_late_refund_excess.sql",
              RESTORE_ACTIVITY,
            ]
          : []),
      ]);
      expect(filesNaming(pattern, "apps", "packages")).toStrictEqual([]);
    },
  );

  it.each([EARLIER_ACTIVITY, RESTORE_ACTIVITY])(
    "checks the dates of this entity’s earlier activity without changing its Field Accounts in %s",
    (file) => {
      const sql = readFileSync(path.resolve(ROOT, file), "utf-8");
      expect(sql).toContain("FUNCTION private.accounting_earlier_activity(");
      expect(sql).toMatch(
        /FROM private\.field_account_occurrences AS o\s+WHERE o\.tenant_id = p_tenant_id\s+AND o\.legal_entity_id = p_legal_entity_id/iu,
      );
      expect(sql).not.toMatch(
        /(?:INSERT INTO|UPDATE|DELETE FROM) private\.field_account_|FUNCTION private\.field_accounts_started_at|append_field_account_occurrence/iu,
      );
    },
  );

  it("publishes without creating an entry or changing the start boundary", () => {
    const sql = readFileSync(path.resolve(ROOT, PUBLICATION), "utf-8");
    expect(sql).not.toMatch(
      /(?:INSERT INTO|UPDATE|DELETE FROM) private\.field_account_(?:occurrences|entries|coverage)|FUNCTION private\.field_accounts_started_at|append_field_account_occurrence/iu,
    );
    expect(sql.match(/private\.field_account_live_balance\(/gu)).toHaveLength(
      1,
    );
  });

  it("checks a waiting notice without creating an entry or changing the start boundary", () => {
    expect(readFileSync(path.resolve(ROOT, UPDATES), "utf-8")).not.toMatch(
      /(?:INSERT INTO|UPDATE|DELETE FROM) private\.field_account_(?:occurrences|entries|coverage)|FUNCTION private\.field_accounts_started_at|append_field_account_occurrence/iu,
    );
  });

  it("reads the dates of a late refund without creating an entry or changing the start boundary", () => {
    expect(readFileSync(path.resolve(ROOT, LATE_REFUND), "utf-8")).not.toMatch(
      /(?:INSERT INTO|UPDATE|DELETE FROM) private\.field_account_(?:occurrences|entries|coverage)|FUNCTION private\.field_accounts_started_at|append_field_account_occurrence/iu,
    );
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
