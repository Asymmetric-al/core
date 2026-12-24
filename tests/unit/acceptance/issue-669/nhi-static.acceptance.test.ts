import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { stripCommentsAndLiteralsFromSql } from "../../../../scripts/lib/migration-sql.mjs";
import * as principal from "../../../../packages/api/src/principal";
import { CAPABILITY_KEY_PATTERN } from "../../../../packages/auth/capabilities/registry";
import { MIGRATION, forward, migrationText } from "./nhi-harness";

const MODULE = "packages/api/src/principal/service-account.ts";

const sources = [
  [MODULE, readFileSync(MODULE, "utf-8")],
  [MIGRATION, migrationText()],
] as const;

describe("AL-2310: static rules of the service account slice", () => {
  it.each(sources)(
    "%s reads no profile, no token claim, no default organization and no role name",
    (_file, text) => {
      for (const word of [
        "profiles",
        "profileRole",
        "app_metadata",
        "DEMO_TENANT_ID",
        "DEFAULT_TENANT_ID",
        "is_super_admin(",
        "has_membership(",
        "current_tenant_id",
        "supabase/admin",
        "getAdminClient",
      ]) {
        expect([word, text.includes(word)]).toEqual([word, false]);
      }
    },
  );

  it("checks a stored key with the registry's own pattern", () => {
    const [, stored] = /CHECK \(capability ~ '([^']+)'\)/.exec(
      migrationText(),
    ) ?? [undefined, undefined];

    expect(stored).toBe(CAPABILITY_KEY_PATTERN.source);
  });

  it("writes no row and gives nobody a privilege", () => {
    const sql = stripCommentsAndLiteralsFromSql(migrationText());
    expect(sql).toContain("REVOKE ALL ON TABLE");
    expect(sql).not.toMatch(
      /\bGRANT\b|\bPOLICY\b|\bINSERT\b|\bDELETE FROM\b|\bUPDATE (?:ONLY )?\w+\./,
    );
  });

  it("checks the owner before it makes anything", () => {
    const sql = forward();
    const check = sql.indexOf("r.rolsuper OR r.rolbypassrls");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(sql.indexOf("CREATE TABLE"));
  });

  it("exports the two resolvers and no reader: the ports have no implementation yet", () => {
    expect(
      Object.keys(principal)
        .filter((name) => /serviceaccount|owner/i.test(name))
        .sort(),
    ).toEqual(["resolveServiceAccountCeiling", "resolveServiceAccountContext"]);
  });
});
