import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

const STORE = "packages/api/src/email/settings-store.ts";

const COLUMN_TYPES = {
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
  resend_api_key_hint: "text",
  domain_authenticated: "boolean",
  dkim_verified: "boolean",
  spf_verified: "boolean",
  deliverability_score: "integer",
  webhook_url: "text",
  validation_snapshot: "jsonb",
  updated_at: "timestamp with time zone",
} satisfies Record<string, keyof typeof SCRIPT_TYPES>;

const SCRIPT_TYPES = {
  uuid: "string",
  text: "string",
  "timestamp with time zone": "string",
  boolean: "boolean",
  integer: "number",
  jsonb: "ResendValidationSnapshot",
};

const columnTypes = new Map(Object.entries(COLUMN_TYPES));

function rowFields() {
  const body =
    /export interface TenantEmailSettingsRow \{([\s\S]*?)\n\}/.exec(
      readFileSync(STORE, "utf-8"),
    )?.[1] ?? "";

  return [...body.matchAll(/^\s+(\w+): ([^;]+);$/gm)].map(([, name, type]) => {
    if (name === undefined || type === undefined) {
      throw new TypeError("Incomplete email settings field");
    }

    return {
      name,
      type: type.replace(/\s*\|\s*null\b/, "").trim(),
      nullable: /\|\s*null\b/.test(type),
    };
  });
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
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
      fields.map((f) => {
        const sqlType = columnTypes.get(f.name);

        return [
          f.name,
          sqlType === undefined ? undefined : SCRIPT_TYPES[sqlType],
        ];
      }),
    );
  });
});

describe.skipIf(!ADMIN_URL)(
  "AL-2681 PR 2959 review, guard (passes on the base): the tenant email settings row the store reads states each column's existence, type and nullability as the database does (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("every field of TenantEmailSettingsRow is a column of public.tenant_email_settings with the type recorded for it, nullable exactly when the column is, the stored key not among them and the fields exactly the columns a signed-in reader may select (D-18, AL-2677 WP4b Wave 3: Ruling 3 makes the mail hub the stored key's only reader, so the store reads the row through the caller's token and authenticated holds no SELECT on the key)", async () => {
      const { rows } = await db.query(
        `SELECT column_name, data_type, is_nullable,
                has_column_privilege('authenticated', 'public.tenant_email_settings',
                  column_name, 'SELECT') AS signed_in
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'tenant_email_settings'`,
      );

      const columns = new Map(
        rows.map(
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
      expect(fields.map((f) => f.name)).not.toContain(
        "resend_api_key_encrypted",
      );
      expect(columns.get("resend_api_key_encrypted")).toEqual({
        type: "text",
        nullable: true,
      });
      expect(
        rows
          .filter((r: { signed_in: boolean }) => r.signed_in)
          .map((r: { column_name: string }) => r.column_name)
          .sort(),
      ).toEqual(fields.map((f) => f.name).sort());
      expect(fields.length).toBeGreaterThan(10);
      expect(fields.map((f) => [f.name, columns.get(f.name) ?? null])).toEqual(
        fields.map((f) => [
          f.name,
          { type: columnTypes.get(f.name), nullable: f.nullable },
        ]),
      );
    });
  },
);
