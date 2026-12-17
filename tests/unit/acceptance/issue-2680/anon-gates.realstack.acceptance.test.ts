import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { isString } from "../../../../apps/admin/lib/value-guards";
import {
  readColumn,
  readRow,
  readRows,
  readStrings,
  readText,
} from "../../../fixtures/pg-results";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  catalogProblems,
  catalogSql,
  loadManifest,
} from "../../../../scripts/verify/field-policy-census.mjs";
import {
  ANON_DEFINER_ALLOWLIST_PATH,
  SESSION_CLAIM_REVIEW_PATH,
  TENANT_POLICY_EXCEPTIONS_PATH,
  TENANT_RLS_EXCEPTIONS_PATH,
  evaluateTenantRlsCatalog,
  queryTenantRlsCatalog,
} from "../../../../scripts/verify/tenant-rls-catalog.mjs";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

type Failure = { code: string; table?: string; detail?: string };

const json = (file: string) => readRow(JSON.parse(readFileSync(file, "utf-8")));

const CURRENCY_COLUMNS = [
  "code",
  "exponent",
  "stripe_charge_exponent",
  "stripe_payout_exponent",
  "stripe_charge_multiple",
  "stripe_payout_multiple",
];

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 4b NA-06: the gates hold anon to currency_metadata",
  () => {
    let db: Client;
    const manifest = readRow(loadManifest());

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      await db?.end();
    });

    async function inProbe<T>(sql: string, read: () => Promise<T>) {
      await db.query("begin");

      try {
        await db.query(sql);

        return await read();
      } finally {
        await db.query("rollback");
      }
    }

    const census = async () => {
      const result = await db.query<[string]>({
        text: catalogSql(manifest),
        rowMode: "array",
      });

      return readRow(JSON.parse(readText(result.rows[0]?.[0])));
    };

    const catalogGate = async (): Promise<Failure[]> => {
      const result: unknown = await queryTenantRlsCatalog(db, {
        rowMode: "array",
      });

      const rows = isRecord(result) ? result.rows : undefined;

      if (!Array.isArray(rows) || !Array.isArray(rows[0])) {
        throw new TypeError("No tenant catalog snapshot");
      }

      const snapshot: unknown = JSON.parse(String(rows[0][0]));

      const evaluated: unknown = evaluateTenantRlsCatalog(
        snapshot,
        json(TENANT_RLS_EXCEPTIONS_PATH),
        json(ANON_DEFINER_ALLOWLIST_PATH),
        json(TENANT_POLICY_EXCEPTIONS_PATH),
        undefined,
        undefined,
        undefined,
        undefined,
        json(SESSION_CLAIM_REVIEW_PATH),
      );

      const failures = readColumn(evaluated, "failures");

      if (!Array.isArray(failures)) {
        throw new TypeError("Expected catalog failures");
      }

      return readRows(failures).map((failure) => ({
        code: readText(failure.code),
        table: isString(failure.table) ? failure.table : undefined,
        detail: isString(failure.detail) ? failure.detail : undefined,
      }));
    };

    it("the field-policy census finds anon reading only currency_metadata's six columns, each classified public, and passes", async () => {
      const catalog = await census();
      expect(catalog.anon_readable).toEqual(
        CURRENCY_COLUMNS.map((field_key) => ({
          record_type: "currency_metadata",
          field_key,
        })),
      );
      expect(catalogProblems(manifest, catalog)).toEqual([]);
    });

    it("the census fails a column anon may read that the manifest keeps from the public surface (probe)", async () => {
      const problems = await inProbe(
        "grant select (host) on public.site_domains to anon",
        async () => readStrings(catalogProblems(manifest, await census())),
      );

      expect(
        problems.filter((problem: string) => problem.startsWith("ANON_READ")),
      ).toEqual([expect.stringMatching(/^ANON_READ site_domains\.host: /)]);
    });

    it("the tenant RLS catalog gate passes with the six tables closed", async () => {
      await expect(catalogGate()).resolves.toEqual([]);
    });

    it("the catalog gate fails when posts is given back to anon (probe)", async () => {
      const failures = await inProbe(
        `grant select on public.posts to anon;
         drop policy if exists "posts anonymous approved read" on public.posts;
         create policy "posts anonymous approved read" on public.posts
           for select to anon
           using (review_state = 'approved' and status = 'published' and visibility = 'public' and not worker_withheld)`,
        catalogGate,
      );

      expect(
        failures
          .filter((failure) => failure.table === "posts")
          .map((failure) => failure.code),
      ).toContain("TENANT_CONDITION_MISSING");
    });
  },
);
