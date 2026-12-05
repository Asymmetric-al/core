import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

const STORE = "packages/api/src/email/settings-store.ts";

function rowFields() {
  const body =
    readFileSync(STORE, "utf8").match(
      /export interface TenantEmailSettingsRow \{([\s\S]*?)\n\}/,
    )?.[1] ?? "";
  return [...body.matchAll(/^\s+(\w+): ([^;]+);$/gm)].map(([, name, type]) => ({
    name: name!,
    nullable: /\|\s*null\b/.test(type!),
  }));
}

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 PR 2959 review, guard (passes on the base): the tenant email settings row the store reads states each column's nullability as the database does (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());
    afterAll(() => db.end());

    it("every field of TenantEmailSettingsRow is a column of public.tenant_email_settings, nullable exactly when the column is, the stored key among them", async () => {
      const columns = new Map(
        (
          await db.query(
            `SELECT column_name, is_nullable
               FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'tenant_email_settings'`,
          )
        ).rows.map((r: { column_name: string; is_nullable: string }) => [
          r.column_name,
          r.is_nullable === "YES",
        ]),
      );
      const fields = rowFields();
      expect(fields.map((f) => f.name)).toContain("resend_api_key_encrypted");
      expect(fields.length).toBeGreaterThan(10);
      expect(fields.map((f) => [f.name, columns.get(f.name)])).toEqual(
        fields.map((f) => [f.name, f.nullable]),
      );
    });
  },
);
