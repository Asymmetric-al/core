import { spawnSync } from "node:child_process";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  catalogProblems,
  catalogSql,
  loadManifest,
} from "../../../../scripts/verify/field-policy-census.mjs";
import { readColumn, readRows, readText } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB, migrationBody, read } from "./harness";
import { GATE, ROOT } from "./privileges-harness";

const FORWARD =
  "supabase/migrations/20270321010000_al2671_field_policy_program_tables_and_columns.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270321010000_al2671_field_policy_program_tables_and_columns.sql";

const LATER_ROLLBACKS = [
  "supabase/migrations/rollback_20270357366576_al3534_givers_read_partner_updates.sql",
  "supabase/migrations/rollback_20270357313000_al2070_missionary_task_commands.sql",
];

const KEPT_BY_A_LATER_ROLLBACK = ["status_before_removal", "removal_hidden"];

const FR61_RECORD_TYPES = [
  "account_claim_requests",
  "contribution_adjustments",
  "donation_intake_contacts",
  "donation_intake_lines",
  "donation_intake_requests",
  "donor_activities",
  "donor_feed_preferences",
  "follower_requests",
  "follows",
  "gift_receipt_files",
  "missionary_tasks",
  "payment_event_cases",
  "payment_observations",
  "payment_repair_cases",
  "post_comments",
  "post_fires",
  "post_likes",
  "post_prayers",
  "posts",
  "staged_gift_allocations",
  "staged_gift_holds",
  "staged_gifts",
];

const manifestSource = z.looseObject({
  record_types: z.record(z.string(), z.record(z.string(), z.unknown())),
  internal_unprojected_tables: z.record(z.string(), z.string()),
});

function recoveryCheck() {
  const header = read(FORWARD).split("\nBEGIN;")[0] ?? "";

  const check = /read-only check is true: (SELECT [^;]+);/.exec(
    header.replaceAll(/\n-- ?/g, " "),
  )?.[1];

  if (!check) {
    throw new Error(`${FORWARD} names no read-only check under "Recovery."`);
  }

  return check;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-61: the census reads every public base table (real stack)",
  () => {
    let db: Client;
    const manifest = manifestSource.parse(loadManifest());

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      await db?.end();
    });

    async function problems(listed: unknown = manifest) {
      const result = await db.query<[string]>({
        text: catalogSql(listed),
        rowMode: "array",
      });

      const catalog: unknown = JSON.parse(readText(result.rows[0]?.[0]));

      return z.array(z.string()).parse(catalogProblems(listed, catalog));
    }

    async function inProbe<T>(sql: string, look: () => Promise<T>) {
      await db.query("begin");

      try {
        await db.query(sql);

        return await look();
      } finally {
        await db.query("rollback");
      }
    }

    it("passes on the migrated chain, run as the verifier runs it", () => {
      const result = spawnSync(process.execPath, [GATE], {
        cwd: ROOT,
        encoding: "utf-8",
        env: { ...process.env, DATABASE_URL: ADMIN_URL },
      });

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toMatch(
        /^PASS: every public base table is a record type, reserved, or one of the \d+ internal tables listed with a reason\.$/m,
      );
    });

    it("fails a new table with a person's email that nobody classified or listed", async () => {
      await expect(
        inProbe(
          "create table public.unlisted_probe (id uuid, tenant_id uuid, email text)",
          problems,
        ),
      ).resolves.toEqual([
        expect.stringMatching(/^UNLISTED_TABLE unlisted_probe: /),
      ]);
    });

    it("names a partitioned table once and never its partitions, and names a partition whose parent is outside public", async () => {
      await expect(
        inProbe(
          `create table public.unlisted_parent (id uuid, held_on date) partition by range (held_on);
           create table public.unlisted_part partition of public.unlisted_parent default;
           create schema fr61_probe;
           create table fr61_probe.outside_parent (id uuid) partition by hash (id);
           create table public.outside_part partition of fr61_probe.outside_parent for values with (modulus 1, remainder 0)`,
          problems,
        ),
      ).resolves.toEqual([
        expect.stringMatching(/^UNLISTED_TABLE outside_part: /),
        expect.stringMatching(/^UNLISTED_TABLE unlisted_parent: /),
      ]);
    });

    it("fails a listed table that was dropped or became a view", async () => {
      await expect(
        inProbe("drop table public.donor_merge_audit", problems),
      ).resolves.toEqual([
        expect.stringMatching(/^STALE_TABLE donor_merge_audit: /),
      ]);
      await expect(
        inProbe(
          "drop table public.donor_merge_audit; create view public.donor_merge_audit as select 1 as id",
          problems,
        ),
      ).resolves.toEqual([
        expect.stringMatching(/^STALE_TABLE donor_merge_audit: /),
      ]);
    });

    it("lists no table that a donor or a missionary may read under row security", async () => {
      const listed = Object.keys(manifest.internal_unprojected_tables).filter(
        (table) => table !== "field_policies",
      );

      const open = async () =>
        readRows(
          (
            await db.query(
              `select c.relname::text as table_name, p.polname::text as policy
                 from pg_catalog.pg_policy p
                 join pg_catalog.pg_class c on c.oid = p.polrelid
                where c.relnamespace = 'public'::regnamespace
                  and c.relname = any($1::text[])
                  and p.polpermissive
                  and p.polcmd in ('r', '*')
                  and p.polroles && array[0::oid, 'authenticated'::regrole::oid]
                  and pg_catalog.has_any_column_privilege('authenticated', c.oid, 'SELECT')
                  and pg_catalog.pg_get_expr(p.polqual, p.polrelid)
                      !~ 'authz\\.(staff_read\\(|assignment_is_tenant_admin\\(|assignment_is\\(''staff'')'
                order by c.relname collate "C", p.polname collate "C"`,
              [listed],
            )
          ).rows,
        );

      expect(listed.length).toBeGreaterThan(100);
      await expect(open()).resolves.toEqual([]);
      await expect(
        inProbe(
          `create policy fr61_donor_read on public.campaigns for select to authenticated
             using (tenant_id = (select authz.current_tenant_id()) and (select authz.assignment_is('donor')))`,
          open,
        ),
      ).resolves.toEqual([
        { table_name: "campaigns", policy: "fr61_donor_read" },
      ]);
    });

    it("seeds five closed rows for each column of the tables it classifies", async () => {
      const { rows } = await db.query(
        `select f.record_type, count(*)::int as rows, count(distinct f.field_key)::int as fields,
                bool_or(f.visible or f.editable or f.exportable) as open
           from public.field_policies f
          where f.record_type = any($1::text[]) and f.tenant_id is null
          group by f.record_type
          order by f.record_type collate "C"`,
        [FR61_RECORD_TYPES],
      );

      const columns = await db.query(
        `select c.relname::text as record_type, count(*)::int as fields
           from pg_catalog.pg_class c
           join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
          where c.relnamespace = 'public'::regnamespace and c.relname = any($1::text[])
          group by c.relname
          order by c.relname collate "C"`,
        [FR61_RECORD_TYPES],
      );

      expect(readRows(columns.rows)).toHaveLength(FR61_RECORD_TYPES.length);
      expect(readRows(rows)).toEqual(
        readRows(columns.rows).map(({ record_type, fields }) => ({
          record_type,
          rows: Number(fields) * 5,
          fields,
          open: false,
        })),
      );
    });

    it("rolls back to exactly the rows that were there, applies again, and refuses a second run", async () => {
      const digest = async (where: string) =>
        readText(
          readColumn(
            (
              await db.query(
                `select count(*) || ':' || coalesce(md5(string_agg(to_jsonb(f)::text, '|'
                          order by f.record_type collate "C", f.field_key collate "C", f.surface collate "C", f.tenant_id)), '') as digest
                   from public.field_policies f where ${where}`,
                [FR61_RECORD_TYPES],
              )
            ).rows[0],
            "digest",
          ),
        );

      const ALL = "$1::text[] is not null";
      const OTHERS = "f.record_type <> all($1::text[])";

      const committed = async () =>
        readColumn((await db.query(recoveryCheck())).rows[0], "committed");

      await db.query("begin");

      try {
        for (const later of LATER_ROLLBACKS) {
          await db.query(migrationBody(later));
        }

        await db.query(
          "delete from public.field_policies where record_type = 'follows' and field_key = any($1::text[])",
          [KEPT_BY_A_LATER_ROLLBACK],
        );

        const after = await digest(ALL);
        const before = await digest(OTHERS);
        await expect(committed()).resolves.toBe(true);
        await db.query(migrationBody(ROLLBACK));
        await expect(digest(ALL)).resolves.toBe(before);
        await expect(committed()).resolves.toBe(false);
        await db.query(migrationBody(FORWARD));
        await expect(digest(ALL)).resolves.toBe(after);
        await expect(committed()).resolves.toBe(true);
        await expect(db.query(migrationBody(FORWARD))).rejects.toMatchObject({
          code: "23505",
          constraint: "field_policies_lookup_key",
        });
      } finally {
        await db.query("rollback");
      }
    });
  },
);
