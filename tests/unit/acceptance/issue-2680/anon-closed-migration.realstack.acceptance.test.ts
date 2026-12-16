import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import { readRequiredRow } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const FILE = "supabase/migrations/20261208010000_wp7_4b_anon_reads_closed.sql";
const text = readFileSync(FILE, "utf-8");
const lines = text.split("\n");

function headerBetween(first: string, last: string) {
  const start = lines.indexOf(first);
  const end = lines.indexOf(last);

  if (start === -1 || end < start) {
    throw new Error(`no ${first} in ${FILE}`);
  }

  return lines
    .slice(start + 1, end)
    .map((line) => line.replace(/^-- ?/, ""))
    .join("\n");
}

const CHECK = headerBetween("-- Check begins", "-- Check ends");
const DOWN = headerBetween("--   BEGIN;", "--   COMMIT;");
const BODY = lines.filter((line) => !/^(BEGIN|COMMIT);$/.test(line)).join("\n");

const WAVE3_LOCATIONS_DOWN = readFileSync(
  "supabase/migrations/20270144010000_wp4b_wave3_settings_ops.sql",
  "utf-8",
)
  .split("\n")
  .filter((line) =>
    /^-- (DROP POLICY|REVOKE) .* ON (TABLE )?public\.locations\b/.test(line),
  )
  .map((line) => line.slice(3))
  .join("\n");

const CLOSED = [
  "locations",
  "post_comments",
  "post_fires",
  "post_likes",
  "post_prayers",
  "posts",
];

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 4b NA-06: the migration, its check and the Down its header holds",
  () => {
    let db: Client;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      await db?.end();
    });

    async function rolledBackAtHead(work: () => Promise<void>) {
      await db.query("begin");

      try {
        await work();
      } finally {
        await db.query("rollback");
      }
    }

    const rolledBack = (work: () => Promise<void>) =>
      rolledBackAtHead(async () => {
        await db.query(WAVE3_LOCATIONS_DOWN);
        await work();
      });

    const committed = async () =>
      readRequiredRow((await db.query<{ committed: boolean }>(CHECK)).rows[0])
        .committed;

    const anonReads = async () =>
      (
        await db.query<{ relation: string; columns: number }>(
          `select c.relname as relation, count(*)::int as columns
             from pg_attribute a
             join pg_class c on c.oid = a.attrelid
            where c.relnamespace = 'public'::regnamespace
              and c.relkind in ('r', 'p', 'v', 'm', 'f')
              and a.attnum > 0 and not a.attisdropped
              and has_column_privilege('anon', c.oid, a.attnum, 'SELECT')
            group by c.relname order by c.relname`,
        )
      ).rows;

    const anonPolicies = async () =>
      (
        await db.query<{ policy: string }>(
          `select tablename || ' ' || policyname as policy
             from pg_policies
            where schemaname = 'public' and tablename = any($1)
              and ('anon' = any(roles) or 'public' = any(roles))
            order by 1`,
          [CLOSED],
        )
      ).rows.map((row) => row.policy);

    const currencyRows = async () =>
      readRequiredRow(
        (
          await db.query<{ n: number }>(
            "select count(*)::int as n from public.field_policies where record_type = 'currency_metadata' and tenant_id is null",
          )
        ).rows[0],
      ).n;

    const signedInOnLocations = async () =>
      (
        await db.query<{
          privileges: string[];
          columns: boolean;
          policies: string[];
        }>(
          `select array(
                    select p
                      from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE',
                                        'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) as p
                     where has_table_privilege('authenticated', 'public.locations', p)
                     order by 1
                  ) as privileges,
                  has_any_column_privilege('authenticated', 'public.locations',
                    'SELECT, INSERT, UPDATE, REFERENCES') as columns,
                  array(
                    select polname || ' ' || array_to_string(array(
                             select case r when 0 then 'public' else r::regrole::text end
                               from unnest(polroles) as r
                              order by 1), ',')
                      from pg_policy
                     where polrelid = 'public.locations'::regclass
                     order by 1
                  ) as policies`,
        )
      ).rows[0]!;

    it('the check answers false on the migrated database only because Wave 3 reopens locations to staff, and true once Wave 3\'s locations Down runs (D-18, AL-2677 WP4b Wave 3: Override H1.1 grants SELECT on locations to authenticated under "locations staff tenant select", so every other case here first runs that Down inside its rolled-back transaction)', async () => {
      await rolledBackAtHead(async () => {
        expect(WAVE3_LOCATIONS_DOWN.split("\n")).toEqual([
          'DROP POLICY IF EXISTS "locations staff tenant select" ON public.locations;',
          "DROP POLICY IF EXISTS tenant_guard_isolation ON public.locations;",
          "REVOKE SELECT ON TABLE public.locations FROM authenticated;",
          "REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE public.locations FROM tenant_guard;",
        ]);
        await expect(committed()).resolves.toBe(false);
        await expect(anonReads()).resolves.toEqual([
          { relation: "currency_metadata", columns: 6 },
        ]);
        await expect(anonPolicies()).resolves.toEqual([]);
        await expect(currencyRows()).resolves.toBe(30);
        await expect(signedInOnLocations()).resolves.toEqual({
          privileges: ["SELECT"],
          columns: true,
          policies: [
            "locations staff tenant select authenticated",
            "tenant_guard_isolation tenant_guard",
          ],
        });
        await db.query(WAVE3_LOCATIONS_DOWN);
        await expect(committed()).resolves.toBe(true);
        await expect(signedInOnLocations()).resolves.toEqual({
          privileges: [],
          columns: false,
          policies: [],
        });
      });
    });

    it("the Down and the file each run twice, and the check answers false under the Down and true after the file", async () => {
      await rolledBack(async () => {
        await expect(committed()).resolves.toBe(true);
        await db.query(DOWN);
        await db.query(DOWN);
        await expect(committed()).resolves.toBe(false);
        await expect(anonReads()).resolves.toEqual([
          { relation: "currency_metadata", columns: 6 },
          ...CLOSED.filter((table) => table !== "posts").map((relation) => ({
            relation,
            columns: expect.any(Number),
          })),
          { relation: "posts", columns: 18 },
        ]);
        await expect(anonPolicies()).resolves.toEqual([
          "locations tanstack browser read",
          "post_comments post_comments anonymous read",
          "post_fires post_fires anonymous read",
          "post_likes post_likes anonymous read",
          "post_prayers post_prayers anonymous read",
          "posts posts anonymous approved read",
        ]);
        await expect(currencyRows()).resolves.toBe(0);
        await expect(signedInOnLocations()).resolves.toEqual({
          privileges: ["SELECT"],
          columns: true,
          policies: ["tanstack browser read anon,authenticated"],
        });

        await db.query(BODY);
        await db.query(BODY);
        await expect(committed()).resolves.toBe(true);
        await expect(anonReads()).resolves.toEqual([
          { relation: "currency_metadata", columns: 6 },
        ]);
        await expect(anonPolicies()).resolves.toEqual([]);
        await expect(currencyRows()).resolves.toBe(30);
        await expect(signedInOnLocations()).resolves.toEqual({
          privileges: [],
          columns: false,
          policies: [],
        });
      });
    });

    it("the file raises 23514 when a policy on locations still reaches a signed-in reader", async () => {
      await rolledBack(async () => {
        await db.query(
          `create policy "probe" on public.locations for select to authenticated using (false)`,
        );

        const error = await db.query(BODY).then(
          () => null,
          (error_: { code?: string; message?: string }) => error_,
        );

        expect(error?.code).toBe("23514");
        expect(error?.message).toMatch(
          /a policy still reaches authenticated: locations "probe"/,
        );
      });
    });

    it("the check answers false while a signed-in reader still reads locations", async () => {
      await rolledBack(async () => {
        await db.query(BODY);
        await expect(committed()).resolves.toBe(true);
        await db.query(
          "grant select on table public.locations to authenticated",
        );
        await expect(committed()).resolves.toBe(false);
      });
    });

    it("the file raises 23514 when a baseline row of currency_metadata stands with other flags", async () => {
      await rolledBack(async () => {
        await db.query(
          "update public.field_policies set editable = true where record_type = 'currency_metadata' and field_key = 'code' and surface = 'public' and tenant_id is null",
        );

        const error = await db.query(BODY).then(
          () => null,
          (error_: { code?: string; message?: string }) => error_,
        );

        expect(error?.code).toBe("23514");
        expect(error?.message).toMatch(
          /currency_metadata has 30 baseline field_policies rows, 29 of them as classified/,
        );
      });
    });

    it("the file raises 23514 when a policy on the six tables still reaches anon", async () => {
      await rolledBack(async () => {
        await db.query(
          `create policy "probe" on public.locations for select to anon using (false)`,
        );

        const error = await db.query(BODY).then(
          () => null,
          (error_: { code?: string; message?: string }) => error_,
        );

        expect(error?.code).toBe("23514");
        expect(error?.message).toMatch(
          /a policy still reaches anon: locations "probe"/,
        );
      });
    });

    const bodyRefusal = async () =>
      await db.query(BODY).then(
        () => null,
        (error: { code?: string; message?: string }) => error,
      );

    it.each([
      ["TRUNCATE", "posts"],
      ["DELETE", "post_likes"],
      ["TRIGGER", "post_fires"],
      ["MAINTAIN", "post_comments"],
    ])(
      "the file raises 23514 when PUBLIC holds %s on %s, which anon holds through PUBLIC",
      async (privilege, table) => {
        await rolledBack(async () => {
          await db.query(
            `grant ${privilege} on table public.${table} to public`,
          );
          const error = await bodyRefusal();
          expect(error?.code).toBe("23514");
          expect(error?.message).toMatch(
            new RegExp(
              `anon still holds a privilege on .*${table} ${privilege}`,
            ),
          );
        });
      },
    );

    it.each([
      ["PUBLIC", "public", "post_prayers"],
      ["a role anon is a member of", "al2680_4b_probe", "post_likes"],
    ])(
      "the file raises 23514 when a policy reaches anon through %s",
      async (_through, grantee, table) => {
        await rolledBack(async () => {
          await db.query("create role al2680_4b_probe nologin");
          await db.query("grant al2680_4b_probe to anon");
          await db.query(
            `create policy "probe" on public.${table} for select to ${grantee} using (false)`,
          );
          const error = await bodyRefusal();
          expect(error?.code).toBe("23514");
          expect(error?.message).toMatch(
            new RegExp(`a policy still reaches anon: .*${table} "probe"`),
          );
        });
      },
    );

    it.each(CLOSED)(
      "the check answers false while anon still reads %s",
      async (table) => {
        await rolledBack(async () => {
          await db.query(BODY);
          await expect(committed()).resolves.toBe(true);
          await db.query(`grant select on table public.${table} to anon`);
          await expect(committed()).resolves.toBe(false);
        });
      },
    );
  },
);
