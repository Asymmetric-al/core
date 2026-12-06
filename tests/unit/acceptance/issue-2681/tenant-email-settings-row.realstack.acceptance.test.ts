import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

const STORE = "packages/api/src/email/settings-store.ts";

const COLUMN_TYPES: Record<string, string> = {
  id: "uuid",
  tenant_id: "uuid",
  is_connected: "boolean",
  connection_verified_at: "timestamp with time zone",
  last_error: "text",
  inbound_domain_proven: "text",
  inbound_domain_proven_at: "timestamp with time zone",
  default_from_email: "text",
  default_from_name: "text",
  reply_to_email: "text",
  resend_api_key_encrypted: "text",
  resend_api_key_hint: "text",
  domain_authenticated: "boolean",
  dkim_verified: "boolean",
  spf_verified: "boolean",
  deliverability_score: "integer",
  webhook_url: "text",
  validation_snapshot: "jsonb",
  updated_at: "timestamp with time zone",
};

const SCRIPT_TYPES: Record<string, string> = {
  uuid: "string",
  text: "string",
  "timestamp with time zone": "string",
  boolean: "boolean",
  integer: "number",
  jsonb: "ResendValidationSnapshot",
};

function rowFields() {
  const body =
    readFileSync(STORE, "utf8").match(
      /export interface TenantEmailSettingsRow \{([\s\S]*?)\n\}/,
    )?.[1] ?? "";
  return [...body.matchAll(/^\s+(\w+): ([^;]+);$/gm)].map(([, name, type]) => ({
    name: name!,
    type: type!.replace(/\s*\|\s*null\b/, "").trim(),
    nullable: /\|\s*null\b/.test(type!),
  }));
}

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe("the store's own declared shape", () => {
  it("each field of TenantEmailSettingsRow has its column's type recorded here, and its TypeScript type is the one that column reads as", () => {
    const fields = rowFields();
    expect(fields.map((f) => f.name).sort()).toEqual(
      Object.keys(COLUMN_TYPES).sort(),
    );
    expect(fields.map((f) => [f.name, f.type])).toEqual(
      fields.map((f) => [f.name, SCRIPT_TYPES[COLUMN_TYPES[f.name]!]]),
    );
  });
});

describe.skipIf(!ADMIN_URL)(
  "AL-2681 PR 2959 review, guard (passes on the base): the tenant email settings row the store reads states each column's existence, type and nullability as the database does (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());
    afterAll(() => db.end());

    it("every field of TenantEmailSettingsRow is a column of public.tenant_email_settings with the type recorded for it, nullable exactly when the column is, the stored key among them", async () => {
      const columns = new Map(
        (
          await db.query(
            `SELECT column_name, data_type, is_nullable
               FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'tenant_email_settings'`,
          )
        ).rows.map(
          (r: {
            column_name: string;
            data_type: string;
            is_nullable: string;
          }) => [
            r.column_name,
            { type: r.data_type, nullable: r.is_nullable === "YES" },
          ],
        ),
      );
      const fields = rowFields();
      expect(fields.map((f) => f.name)).toContain("resend_api_key_encrypted");
      expect(fields.length).toBeGreaterThan(10);
      expect(fields.map((f) => [f.name, columns.get(f.name) ?? null])).toEqual(
        fields.map((f) => [
          f.name,
          { type: COLUMN_TYPES[f.name], nullable: f.nullable },
        ]),
      );
    });
  },
);
