import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

const MIGRATION =
  "supabase/migrations/20270357366687_al1140_field_account_occurrences.sql";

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
  ])("has %s in its own migration and rollback alone", (pattern) => {
    expect(filesNaming(pattern, "supabase")).toStrictEqual([
      MIGRATION,
      ROLLBACK,
    ]);
    expect(filesNaming(pattern, "apps", "packages")).toStrictEqual([]);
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
