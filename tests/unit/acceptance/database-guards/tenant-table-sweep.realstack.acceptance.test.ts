import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { DEFINER_CALLER_CHECK_EXCEPTIONS_PATH } from "../../../../scripts/lib/catalog-definer-and-storage.mjs";
import {
  ANON_DEFINER_ALLOWLIST_PATH,
  AUTHENTICATED_DEFINERS,
  queryTenantRlsCatalog,
  evaluateTenantRlsCatalog,
  SESSION_CLAIM_REVIEW_PATH,
  TENANT_POLICY_EXCEPTIONS_PATH,
  TENANT_RLS_EXCEPTIONS_PATH,
} from "../../../../scripts/verify/tenant-rls-catalog.mjs";
import { leftovers } from "../issue-2681/money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  seeded,
} from "../issue-2681/wp8a-rest1-harness";
import {
  checkTableIsolation,
  prepareTableSweep,
  requireDisposable,
} from "./tenant-table-sweep";

import type { TableSweep } from "./tenant-table-sweep";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const faults = [
  {
    table: "public.donors",
    sql: `ALTER POLICY "donors owner or staff select" ON public.donors
          USING ((SELECT authz.staff_read()) OR
            ((SELECT authz.assignment_is('donor')) AND party_id IN
              (SELECT party_id FROM public.account_links
                WHERE tenant_id = (SELECT authz.current_tenant_id())
                  AND user_id = (SELECT authz.current_user_id()))))`,
    problem: "staff SELECT saw",
  },
  {
    table: "public.parties",
    sql: "ALTER POLICY tenant_guard_isolation ON public.parties USING (true)",
    problem: "entered SELECT saw",
  },
  {
    table: "public.parties",
    sql: "CREATE POLICY unrestricted_update ON public.parties FOR UPDATE TO authenticated USING (true)",
    profile: "wide",
    problem: "staff UPDATE unfiltered changed the foreign digest",
  },
  {
    table: "public.parties",
    sql: "CREATE POLICY unrestricted_delete ON public.parties FOR DELETE TO anon USING (true)",
    profile: "wide",
    problem: "anon DELETE unfiltered changed the foreign digest",
  },
  {
    table: "public.parties",
    sql: "CREATE POLICY unrestricted_insert ON public.parties FOR INSERT TO anon WITH CHECK (true)",
    profile: "wide",
    problem: "anon INSERT changed the foreign digest",
  },
  {
    table: "private.donor_giving",
    sql: "ALTER TABLE private.donor_giving DISABLE ROW LEVEL SECURITY",
    profile: "wide",
    problem: "anon SELECT saw",
  },
  {
    table: "public.sweep_new_table",
    sql: `CREATE TABLE public.sweep_new_table (tenant_id uuid);
          GRANT ALL ON public.sweep_new_table TO anon, authenticated, tenant_guard`,
    problem: "anon SELECT saw",
  },
  {
    table: "public.account_links",
    sql: `CREATE POLICY unscoped_owner ON public.account_links FOR SELECT TO authenticated
          USING (user_id = (SELECT auth.uid()))`,
    problem: "donor SELECT saw",
  },
  {
    table: "public.donor_feed_preferences",
    sql: `CREATE POLICY unscoped_donor ON public.donor_feed_preferences FOR SELECT TO authenticated
          USING (donor_id IN (SELECT authz.caller_donor_ids()))`,
    problem: "donor SELECT saw",
  },
];

describe.skipIf(!ADMIN_URL)(
  "AL-2275 tenant tables on the migrated database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let sweep: TableSweep;

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");
      sweep = await prepareTableSweep(db);
    });

    afterAll(async () => {
      try {
        await db.query("ROLLBACK");
        assert.deepEqual(await leftovers(db, seeded), {});
      } finally {
        await db.end();
      }
    });

    it("isolates every tenant table in both directions with migrated and wide grants", async () => {
      const result = await checkTableIsolation(db, sweep);

      console.info(
        `${result.tables} tenant tables, ${result.named} cases with a caller ID. No caller saw an own row with migrated grants (${result.closed.length}): ${result.closed.join(", ")}`,
      );

      expect(result.problems).toEqual([]);
      expect(result.unusedExceptions).toEqual([]);
    }, 120_000);

    it.each(faults)(
      "reports $table for $problem",
      async ({ table, sql, problem, profile = "catalog" }) => {
        await db.query("SAVEPOINT fault");

        try {
          await db.query(sql);

          if (table === "public.sweep_new_table") {
            await db.query(
              "INSERT INTO public.sweep_new_table SELECT unnest($1::uuid[])",
              [sweep.tenants],
            );
          }

          const result = await checkTableIsolation(db, sweep, table);

          for (const side of ["north", "south"]) {
            expect(result.problems).toContainEqual(
              expect.stringContaining(`${table} ${side} ${profile} ${problem}`),
            );
          }
        } finally {
          await db.query("ROLLBACK TO fault; RELEASE fault");
        }
      },
    );

    it("reports public.donors when only the JSON subject is set", async () => {
      const result = await checkTableIsolation(
        db,
        {
          ...sweep,
          callers: sweep.callers.map((caller) => ({ ...caller, sub: "" })),
        },
        "public.donors",
      );

      expect(result.problems).toContainEqual(
        expect.stringContaining("public.donors north catalog staff context"),
      );
    });
  },
);

test.runIf(ADMIN_URL)(
  "the catalog gate reports public.donors without FORCE",
  async () => {
    const db = new Client({ connectionString: ADMIN_URL });
    await db.connect();

    try {
      await inTx(db, async () => {
        await requireDisposable(db);
        await db.query("ALTER TABLE public.donors NO FORCE ROW LEVEL SECURITY");

        const result: unknown = await queryTenantRlsCatalog(db, {
          rowMode: "array",
        });

        const { rows } = z
          .object({ rows: z.tuple([z.tuple([z.string()])]) })
          .parse(result);

        const snapshot: unknown = JSON.parse(rows[0][0]);

        const list = (path: string) =>
          z.json().parse(JSON.parse(readFileSync(path, "utf-8")));

        const verdict = evaluateTenantRlsCatalog(
          snapshot,
          list(TENANT_RLS_EXCEPTIONS_PATH),
          list(ANON_DEFINER_ALLOWLIST_PATH),
          list(TENANT_POLICY_EXCEPTIONS_PATH),
          undefined,
          undefined,
          undefined,
          undefined,
          list(SESSION_CLAIM_REVIEW_PATH),
          AUTHENTICATED_DEFINERS,
          undefined,
          list(DEFINER_CALLER_CHECK_EXCEPTIONS_PATH),
        );

        expect(verdict.failures).toEqual([
          expect.objectContaining({ code: "FORCE_MISSING", table: "donors" }),
        ]);
      });
    } finally {
      await db.end();
    }
  },
);
