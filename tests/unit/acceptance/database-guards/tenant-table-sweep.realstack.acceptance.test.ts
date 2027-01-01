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
import { tableCatalog } from "./tenant-table-catalog";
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
    table: "public.sweep_new_table",
    sql: `CREATE TABLE public.sweep_new_table (tenant_id uuid);
          ALTER TABLE public.sweep_new_table ENABLE ROW LEVEL SECURITY;
          CREATE POLICY sweep_header_fallback ON public.sweep_new_table FOR SELECT TO tenant_guard
          USING (tenant_id = coalesce(tenant_guard.current_tenant_id(),
            (nullif(current_setting('request.headers', true), '')::jsonb->>'x-asym-tenant')::uuid))`,
    profile: "wide",
    problem: "unentered SELECT saw 1",
  },
  {
    table: "public.sweep_new_table",
    sql: `CREATE TABLE public.sweep_new_table (tenant_id uuid);
          ALTER TABLE public.sweep_new_table ENABLE ROW LEVEL SECURITY;
          CREATE POLICY sweep_write ON public.sweep_new_table FOR UPDATE TO authenticated
            USING (true) WITH CHECK (tenant_id = (SELECT authz.current_tenant_id()))`,
    profile: "wide",
    problem: "staff STEAL unfiltered changed the foreign digest",
  },
  ...[
    [
      "staff-finance",
      "authz.assignment_is('staff', ARRAY['finance']::authz.staff_role[]) AND NOT authz.assignment_is_tenant_admin()",
    ],
    ["operator", "authz.caller_is_verified_operator()"],
    [
      "operator-only",
      "authz.caller_is_verified_operator() AND authz.current_tenant_id() IS NULL",
    ],
    [
      "staff-mismatch",
      "tenant_id = (current_setting('request.headers')::jsonb->>'x-asym-tenant')::uuid",
    ],
    [
      "donor-mismatch",
      "tenant_id = (auth.jwt()->'app_metadata'->>'tenant_id')::uuid",
    ],
    [
      "visitor-mismatch",
      "tenant_id = (auth.jwt()->'user_metadata'->>'tenant_id')::uuid",
    ],
    ["unentered", "tenant_guard.current_tenant_id() IS NULL"],
    [
      "entered-user",
      "nullif(current_setting('app.mail_receipt_gift', true), '') IS NOT NULL",
    ],
  ].map(([kind, predicate]) => ({
    table: "public.sweep_new_table",
    sql: `CREATE TABLE public.sweep_new_table (tenant_id uuid);
          ALTER TABLE public.sweep_new_table ENABLE ROW LEVEL SECURITY;
          CREATE POLICY sweep_read ON public.sweep_new_table FOR SELECT
          TO ${kind === "unentered" || kind === "entered-user" ? "tenant_guard" : "authenticated"}
          USING (${predicate})`,
    profile: "wide",
    problem: `${kind} SELECT saw`,
  })),
  {
    table: "public.sweep_new_table",
    sql: `CREATE TABLE public.sweep_new_table (tenant_id uuid);
          ALTER TABLE public.sweep_new_table ENABLE ROW LEVEL SECURITY;
          GRANT SELECT ON public.sweep_new_table TO authenticated;
          CREATE POLICY sweep_read ON public.sweep_new_table FOR SELECT TO authenticated
          USING (tenant_id = (SELECT authz.current_tenant_id()) AND tenant_id IS NULL)`,
    problem: "authenticated has no visible own row",
  },
  {
    table: "public.sweep_new_table",
    sql: `CREATE TABLE public.sweep_new_table (tenant_id uuid);
          ALTER TABLE public.sweep_new_table ENABLE ROW LEVEL SECURITY;
          CREATE POLICY sweep_delete ON public.sweep_new_table FOR DELETE TO authenticated
          USING (tenant_id = (current_setting('request.headers')::jsonb->>'x-asym-tenant')::uuid)`,
    profile: "wide",
    problem: "visitor DELETE unfiltered reached a row",
  },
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
    sql: `DROP POLICY "no own link under operator support" ON public.account_links;
          CREATE POLICY unscoped_owner ON public.account_links FOR SELECT TO authenticated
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

    it("reports an absent staff control even when the guard still sees a correction", async () => {
      await db.query("SAVEPOINT missing_control");

      try {
        await db.query(
          "DELETE FROM public.contribution_correction_requests WHERE tenant_id = $1 AND posted_gift_id IS NULL",
          [sweep.tenants[0]],
        );

        const { problems } = await checkTableIsolation(
          db,
          sweep,
          "public.contribution_correction_requests",
        );

        for (const profile of ["catalog", "wide"]) {
          expect(problems).toContainEqual(
            expect.stringContaining(
              `public.contribution_correction_requests north ${profile} authenticated has no visible own row`,
            ),
          );
        }

        expect(problems).toHaveLength(2);
      } finally {
        await db.query("ROLLBACK TO missing_control; RELEASE missing_control");
      }
    });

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

    it.each([
      {
        target: "authz.sweep_writer",
        sql: `CREATE TABLE authz.sweep_target (id uuid);
              CREATE VIEW authz.sweep_writer AS SELECT id FROM authz.sweep_target;
              GRANT INSERT, DELETE ON authz.sweep_writer TO authenticated`,
        rights: ["authenticated INSERT", "authenticated DELETE"],
      },
      {
        target: "sweep_extra.inbox",
        sql: `CREATE SCHEMA sweep_extra;
              GRANT USAGE ON SCHEMA sweep_extra TO authenticated;
              CREATE TABLE sweep_extra.inbox (id uuid);
              GRANT INSERT ON sweep_extra.inbox TO authenticated`,
        rights: ["authenticated INSERT"],
      },
      {
        target: "public.sweep_columns",
        sql: `CREATE TABLE public.sweep_columns (id uuid, label text);
              GRANT UPDATE (label), REFERENCES (id), INSERT (id) ON public.sweep_columns TO anon`,
        rights: ["anon UPDATE", "anon REFERENCES", "anon INSERT"],
      },
      {
        target: "authz.memberships",
        sql: "GRANT TRUNCATE ON authz.memberships TO authenticated, anon, tenant_guard",
        rights: [
          "authenticated TRUNCATE",
          "anon TRUNCATE",
          "tenant_guard TRUNCATE",
        ],
      },
    ])(
      "reports the role and each unexpected grant on $target",
      async ({ target, sql, rights }) => {
        await db.query("SAVEPOINT unexpected_grant");

        try {
          await db.query(sql);
          const { problems } = await tableCatalog(db);

          for (const right of rights) {
            expect(problems).toContainEqual(
              expect.stringContaining(`${target} ${right}`),
            );
          }
        } finally {
          await db.query(
            "ROLLBACK TO unexpected_grant; RELEASE unexpected_grant",
          );
        }
      },
    );

    it("reports TRIGGER and the server's maintenance privilege outside the sweep", async () => {
      await db.query("SAVEPOINT table_privileges");

      try {
        await db.query(`CREATE TABLE public.sweep_privileges (id uuid);
          GRANT ALL ON public.sweep_privileges TO tenant_guard`);

        const { rows } = await db.query(
          "SELECT current_setting('server_version_num')::int >= 170000 AS maintain",
        );

        const { maintain } = z.object({ maintain: z.boolean() }).parse(rows[0]);
        const { problems } = await tableCatalog(db);

        const rights = [
          "TRIGGER",
          "TRUNCATE",
          ...(maintain ? ["MAINTAIN"] : []),
        ];

        for (const right of rights) {
          expect(problems).toContainEqual(
            expect.stringContaining(
              `public.sweep_privileges tenant_guard ${right}`,
            ),
          );
        }
      } finally {
        await db.query(
          "ROLLBACK TO table_privileges; RELEASE table_privileges",
        );
      }
    });

    it("reports readable relations outside the sweep and a missing guard condition", async () => {
      await db.query("SAVEPOINT catalog_fault");

      try {
        await db.query(`
          CREATE SCHEMA sweep_extra;
          GRANT USAGE ON SCHEMA sweep_extra TO authenticated;
          CREATE TABLE sweep_extra.sample (tenant_id uuid);
          CREATE TABLE public.sweep_alias (organization_id uuid);
          CREATE VIEW sweep_extra.summary AS SELECT tenant_id FROM sweep_extra.sample;
          GRANT SELECT ON sweep_extra.sample, sweep_extra.summary TO authenticated;
          GRANT SELECT (organization_id) ON public.sweep_alias TO anon;
          CREATE POLICY sweep_check ON public.parties FOR UPDATE TO tenant_guard
            USING (tenant_id = tenant_guard.current_tenant_id()) WITH CHECK (true);
        `);
        const result = await checkTableIsolation(db, sweep, "public.parties");

        for (const problem of [
          "sweep_extra.sample authenticated SELECT",
          "sweep_extra.summary authenticated SELECT",
          "public.sweep_alias anon SELECT",
          "public.parties sweep_check requires a tenant condition",
        ]) {
          expect(result.problems).toContainEqual(
            expect.stringContaining(problem),
          );
        }
      } finally {
        await db.query("ROLLBACK TO catalog_fault; RELEASE catalog_fault");
      }
    });

    it("names a merged party even when every seeded party has an unknown kind", async () => {
      await db.query("SAVEPOINT unknown_party_kind");

      try {
        await db.query(
          "UPDATE public.parties SET merged_into_party_id = NULL, party_kind = NULL, party_kind_source = NULL WHERE tenant_id = ANY($1)",
          [sweep.tenants],
        );

        const result = await checkTableIsolation(db, sweep, "public.parties");

        expect(result.problems).toEqual([]);
      } finally {
        await db.query(
          "ROLLBACK TO unknown_party_kind; RELEASE unknown_party_kind",
        );
      }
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
