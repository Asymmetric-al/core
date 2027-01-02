/**
 * #2312 real-stack acceptance (spec r2 = issue comment 6390700741, pins
 * addendum 1 = 6419302687, approved 6419379494): criteria 1, 2, 2b and 3, plus
 * addendum 1 item 2 (the five tables stay FORCED; the post-assert enforces it).
 * Runs in CI `migrate` step "Verify tenant isolation (real stack)" through that
 * step's explicit path list (addendum 1 item 4), against the migrated PG17
 * superuser URL TENANT_GUARD_IT_ADMIN_DATABASE_URL. Without the URL the DB
 * block skips, except in the CI `migrate` job, where it fails.
 *
 * Every check is one transaction, always rolled back, with the fixture created
 * inside it. Every check, including criterion 1, uses a private throwaway
 * database, so fixture inserts through handle_new_user() and policy DDL never
 * meet locks held by other files in CI's parallel step (40P01).
 * Calls emulate PostgREST: SET LOCAL ROLE plus request.jwt.claims
 * and request.jwt.claim.sub. R-5: every user-JWT case also sets the
 * app.current_tenant_id GUC to the same value, so the file holds across #2298.
 *
 * Owned by Acceptance. Implementers must not edit this file to satisfy their PR.
 */
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";

import * as pg from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import * as H from "./harness";
import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { fixtureSessionId } from "../shared/provider-session";

function expectPsqlSuccess(status: number | null, message: string) {
  expect(status, message).toBe(0);
}

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

// #2364 §7/OQ2 supersedes only missionaries' post-state expectations. Keep
// #2312's original contract while #2364 is still an acceptance-only branch.
const serverOnlyMissionaries = (t: string) =>
  t === "missionaries" &&
  existsSync(
    "supabase/migrations/20261026105000_missionaries_server_only_reads.sql",
  );

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "#2312 public reads closed, tenant floor (R); D-18, AL-2678: each fixture missionary names a Party, and each donor and missionary that names a profile is linked to its Party, as the migration backfills",
  () => {
    let db: pg.Client;
    const id: Record<string, string> = {};

    const KEYS =
      "A B UD1 UD2 UD3 SA SB M1 M2 D1 D2 D3 MA MB MN FA FB FN AA AB AN CA CB F1 F2 F3 FX FN2";

    for (const k of KEYS.split(" ")) {
      id[k] = randomUUID();
    }

    const q = (k: string) => `'${id[k]}'`;

    /**
     * Tenants A/B. Donor users UD1, UD2 (A) and UD3 (B) with donors D1-D3; staff
     * SA (A) and SB (B); missionary profiles M1 (A) and M2 (B). Rows per table:
     * A, B and (nullable tables) NULL tenant. follows: F1 D1->M1 (A), F2 D2->M1
     * (A), F3 D3->M2 (B), FX A row whose donor is tenant-B D3, FN2 NULL tenant.
     */
    const FIXTURE =
      `insert into public.tenants (id, name, slug) values (:A, 'acc2312 A', 'acc2312-' || :A), (:B, 'acc2312 B', 'acc2312-' || :B);
    insert into auth.users (id) values (:UD1), (:UD2), (:UD3), (:SA), (:SB), (:M1), (:M2);
    insert into public.profiles (id, user_id, tenant_id, role) values (:UD1, :UD1, :A, 'donor'), (:UD2, :UD2, :A, 'donor'), (:UD3, :UD3, :B, 'donor'),
      (:SA, :SA, :A, 'donor'), (:SB, :SB, :B, 'donor'), (:M1, :M1, :A, 'donor'), (:M2, :M2, :B, 'donor')
      on conflict (id) do update set user_id = excluded.user_id, tenant_id = excluded.tenant_id, role = excluded.role;
    insert into authz.memberships (user_id, tenant_id, role, staff_role, is_active) values (:SA, :A, 'staff', 'finance', true), (:SB, :B, 'staff', 'finance', true), (:M1, :A, 'missionary', null, true),
      (:UD1, :A, 'donor', null, true), (:UD2, :A, 'donor', null, true), (:UD3, :B, 'donor', null, true), (:M2, :B, 'missionary', null, true);
    -- D-18, AL-2678 WP5 rest 2a. each fixture donor names its Party through the Party writer, as every donor writer must before party_id becomes NOT NULL (r5b).
    insert into public.donors (id, tenant_id, party_id, profile_id) values (:D1, :A, public.donor_party_for_insert(:A, :UD1, null, null), :UD1), (:D2, :A, public.donor_party_for_insert(:A, :UD2, null, null), :UD2), (:D3, :B, public.donor_party_for_insert(:B, :UD3, null, null), :UD3);
    insert into public.legal_entities(id,tenant_id,name,country_code,currency,legal_name) values (:A,:A,'A','US','usd','A'), (:B,:B,'B','US','usd','B');
    insert into public.parties (id, tenant_id, display_name) values (:MA, :A, 'Fixture'), (:MB, :B, 'Fixture');
    insert into public.missionaries (id, tenant_id, profile_id, legal_entity_id, party_id) values (:MA, :A, :M1, :A, :MA), (:MB, :B, :M2, :B, :MB);
    insert into public.account_links (tenant_id, user_id, party_id, linked_via) select tenant_id, profile_id, party_id, 'profile_backfill' from public.donors where id in (:D1, :D2, :D3) union all select tenant_id, profile_id, party_id, 'profile_backfill' from public.missionaries where id in (:MA, :MB);
    insert into public.funds (id, tenant_id, name, legal_entity_id) values (:FA, :A, 'acc2312 A', :A), (:FB, :B, 'acc2312 B', :B);
    insert into public.assets (id, tenant_id, public_id, secure_url) values (:AA, :A, 'acc2312-a', 'https://x/a'), (:AB, :B, 'acc2312-b', 'https://x/b'), (:AN, null, 'acc2312-n', 'https://x/n');
    insert into public.campaigns (id, tenant_id, title, creator_donor_id, missionary_id) values (:CA, :A, 'acc2312 A', :D1, :MA), (:CB, :B, 'acc2312 B', :D3, :MB);
    insert into public.follows (id, tenant_id, donor_id, ministry_assignment_id) values (:F1, :A, :D1, :MA), (:F2, :A, :D2, :MA), (:F3, :B, :D3, :MB), (:FX, :A, :D3, :MA), (:FN2, null, :D1, null);`.replaceAll(
        /:([A-Z]+\d?)\b/g,
        (_m, k: string) => q(k),
      );

    /** Fixture row keys per table: [tenant A, tenant B, NULL tenant (if nullable)]. */
    const ROWS = {
      missionaries: ["MA", "MB"],
      funds: ["FA", "FB"],
      assets: ["AA", "AB", "AN"],
      campaigns: ["CA", "CB"],
    } satisfies Record<string, [string, string, string?]>;

    function floorRows(table: string) {
      const row = Object.entries(ROWS).find(([name]) => name === table);

      if (!row) {
        throw new Error(`Missing tenant-floor fixtures for ${table}`);
      }

      return row[1];
    }

    const FOLLOWS = ["F1", "F2", "F3", "FX", "FN2"];

    /**
     * One private database for the entire file: template0, compatibility
     * bootstrap, sorted forward migrations, then seed. Always dropped, even
     * when setup fails before the client connects.
     */
    const SCRATCH = `acc2312_c3_${randomBytes(4).toString("hex")}`;

    const psql = (url: string, sql: string, args: string[] = []) => {
      const { connection, env } = psqlConnection(url);

      return spawnSync(
        process.env.PSQL_BIN?.trim() || "psql",
        [connection, "-X", "-q", "-v", "ON_ERROR_STOP=1", ...args],
        { encoding: "utf-8", env, input: sql },
      );
    };

    beforeAll(async () => {
      const c = psql(
        ADMIN_URL,
        `create database ${SCRATCH} template template0;`,
      );

      expectPsqlSuccess(c.status, c.stderr);

      const url = Object.assign(new URL(ADMIN_URL), {
        pathname: `/${SCRATCH}`,
      }).toString();

      const files = readdirSync(H.MIG)
        .filter((f) => /^\d{14}_.+\.sql$/.test(f))
        .sort();

      for (const f of [
        "scripts/sql/supabase-compat-bootstrap.sql",
        ...files.map((file) => `${H.MIG}/${file}`),
        "supabase/seed.sql",
      ]) {
        const r = psql(url, "", [
          ...(f === `${H.MIG}/20260214090000_foundation_1_schema.sql`
            ? ["--single-transaction"]
            : []),
          "-f",
          f,
        ]);

        expectPsqlSuccess(r.status, `${f}: ${r.stderr}`);
      }

      db = new pg.Client({ connectionString: url });
      await db.connect();
    }, 600_000);

    afterAll(async () => {
      try {
        await db?.end();
      } finally {
        const r = psql(
          ADMIN_URL,
          `drop database if exists ${SCRATCH} with (force);`,
        );

        expectPsqlSuccess(r.status, r.stderr);
      }
    });

    async function tx(fn: () => Promise<void>) {
      await db.query("begin");

      try {
        await db.query(FIXTURE);
        await fn();
      } finally {
        await db.query("rollback");
      }
    }

    /** tenant: a fixture key, a raw string (malformed), or undefined (no tenant_id key, GUC empty). */
    type Who = { role: string; user?: string; tenant?: string };

    const user = (u: string, tenant?: string): Who => ({
      role: "authenticated",
      user: u,
      tenant,
    });

    const ANON: Who = { role: "anon" };

    /**
     * Amended by AL-2675 (WP2b, second release; record D-18): a signed-in
     * request's tenant is the `x-asym-tenant` header with a live membership
     * there, no longer the token claim. So the caller's tenant is also sent as
     * that header, and the fixture gives the donors UD1, UD2, UD3 and the
     * missionary M2 the memberships the claim stood in for.
     */
    async function as(who: Who, sql: string) {
      await db.query("savepoint q");

      try {
        const sessionId = await fixtureSessionId(
          db,
          who.role,
          who.user ? id[who.user] : null,
        );

        await db.query(`set local role ${who.role}`);

        const t =
          who.tenant === undefined ? undefined : (id[who.tenant] ?? who.tenant);

        const claims = who.user
          ? JSON.stringify({
              session_id: sessionId,
              sub: id[who.user],
              role: "authenticated",
              app_metadata: t === undefined ? {} : { tenant_id: t },
            })
          : "";

        await db.query(
          "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true), set_config('app.current_tenant_id', $3, true), set_config('request.headers', $4, true)",
          [
            claims,
            who.user ? id[who.user] : "",
            t ?? "",
            who.user && t !== undefined
              ? JSON.stringify({ "x-asym-tenant": t })
              : "",
          ],
        );
        const r = await db.query(sql);
        await db.query("rollback to savepoint q");

        return {
          rows: z
            .array(z.looseObject({ id: z.string().optional() }))
            .parse(r.rows),
          code: null,
        };
      } catch (error) {
        if (error instanceof z.ZodError) {
          throw error;
        }

        await db.query("rollback to savepoint q");

        return {
          rows: [],
          code:
            z.object({ code: z.string().nullish() }).safeParse(error).data
              ?.code ?? String(error),
        };
      }
    }

    /**
     * Amended by AL-2675 (WP2b, second release; record D-18): the deparsed
     * qual each policy has on this chain. The second release of WP2b keeps
     * each policy's name, role and command and rewrites its qual: the tenant
     * condition with a class term as a whole sub-select. funds, assets and
     * campaigns are staff-only (activation review Q2); follows binds its own
     * row to a donor assignment; the missionary's own key read gains the
     * tenant condition and a missionary assignment. The comparison is as exact
     * as before. The council's R11 (record D-18) puts the request's tenant
     * inside follows' own-row sub-select over donors too, so that it does not
     * lean on the donors policy, whose super-admin branch crosses tenants.
     */
    const currentQual = (t: string) => {
      if (t === "missionaries") {
        return "tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('missionary')) AND party_id IN (SELECT al.party_id FROM public.account_links AS al WHERE al.tenant_id = (SELECT authz.current_tenant_id()) AND al.user_id = (SELECT authz.current_user_id()))";
      }

      if (t === "follows") {
        return "tenant_id = (SELECT authz.current_tenant_id()) AND ((SELECT authz.staff_read()) OR ((SELECT authz.assignment_is('donor')) AND donor_id IN (SELECT authz.caller_donor_ids())))";
      }

      return `tenant_id = (SELECT authz.current_tenant_id()) AND ((SELECT authz.staff_read()))${
        // D-18 (AL-2676): the funds policy also hides the reserved fee-cover fund.
        t === "funds" ? " AND system_purpose IS NULL" : ""
      }`;
    };

    const keyOf = (v: unknown) =>
      Object.keys(id).find((k) => id[k] === v) ?? String(v);

    /** Fixture keys `who` can SELECT from public.<t> (restricted to fixture ids). */
    async function sees(who: Who, t: string, keys: string[]) {
      const r = await as(
        who,
        `select id from public.${t} where id in (${keys.map(q).join(", ")})`,
      );

      expect(r.code, `${who.role} select ${t}`).toBeNull();

      return r.rows.map((x) => keyOf(x.id)).sort();
    }

    /** Re-run the migration inside the current transaction; returns the error message, if any. */
    async function rerun() {
      expect(existsSync(H.MIGRATION), `${H.MIGRATION} must exist (In 1)`).toBe(
        true,
      );
      await db.query("savepoint m");

      try {
        await db.query(H.migrationBatch());
        await db.query("release savepoint m");

        return null;
      } catch (error) {
        await db.query("rollback to savepoint m");

        if (!(error instanceof Error)) {
          throw error;
        }

        return error.message;
      }
    }

    const policy = z.object({
      policyname: z.string(),
      permissive: z.string(),
      cmd: z.string(),
      roles: z.array(z.string()),
      qual: z.string().nullable(),
      with_check: z.string().nullable(),
    });

    const policies = async (t: string) =>
      z
        .array(policy)
        .parse(
          (
            await db.query(
              "select policyname, permissive, cmd, roles::text[] as roles, qual, with_check from pg_policies where schemaname = 'public' and tablename = $1 order by policyname",
              [t],
            )
          ).rows,
        );

    /** Table ACL as { grantee: sorted privileges } ("PUBLIC" for grantee 0). */
    async function acl(t: string) {
      const r = await db.query(
        `select case when a.grantee = 0 then 'PUBLIC' else g.rolname end as who, array_agg(a.privilege_type order by a.privilege_type) as privs
         from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
         left join pg_roles g on g.oid = a.grantee
        where c.oid = $1::regclass group by 1`,
        [`public.${t}`],
      );

      const grants = z
        .array(z.object({ who: z.string(), privs: z.array(z.string()) }))
        .parse(r.rows);

      return Object.fromEntries(grants.map((x) => [x.who, x.privs]));
    }

    function legacyPolicy(t: string, name: string) {
      if (name === "public read") {
        return `create policy "public read" on public.${t} for select to anon using (true)`;
      }

      if (name === "tanstack browser read") {
        return `create policy "tanstack browser read" on public.${t} for select to anon, authenticated using (true)`;
      }

      return `create policy "${name}" on public.${t} for select to authenticated using (true)`;
    }

    /**
     * Criterion 3 prepared states: drop every policy on the five tables, then
     * create the given legacy policies (definitions as in 20260216153000 and
     * 20260625002117) and re-grant the pre-state SELECT to anon/authenticated.
     */
    async function prepare(state: Record<string, string[]>) {
      if (serverOnlyMissionaries("missionaries")) {
        // Replaying #2312 itself needs its original predecessor, including
        // #2251's FORCE and no #2364 column ACLs. Both changes roll back.
        await db.query(
          "revoke all (id, profile_id) on public.missionaries from authenticated; alter table public.missionaries force row level security",
        );
      }

      await db.query(`do $$ declare r record; begin
      for r in select policyname, tablename from pg_policies where schemaname = 'public' and tablename = any(array['${H.TABLES.join("','")}']) loop
        execute format('drop policy %I on public.%I', r.policyname, r.tablename);
      end loop; end $$`);

      for (const t of H.TABLES) {
        await db.query(
          `grant select on table public.${t} to anon, authenticated`,
        );

        for (const name of state[t] ?? []) {
          await db.query(legacyPolicy(t, name));
        }
      }
    }

    const all = (names: string[]) =>
      Object.fromEntries(H.TABLES.map((t) => [t, names]));

    /** develop's post-backlog state: four "tanstack browser read" plus campaigns "public read". */
    const DEVELOP = () => ({
      ...all(["tanstack browser read"]),
      campaigns: ["public read"],
    });

    describe("criterion 1: post-state", () => {
      const REMOVALS = "removals are read by function";

      it.each(H.TABLES)(
        "1: public.%s has the exact authorized policies and deparsed quals, all PERMISSIVE but one (D-18: WP4b part 1 adds tenant_guard_isolation on missionaries; AL-2681 PR 2a adds a SELECT-only tenant_guard_isolation on funds, which the intake command reads; D-18, AL-2675: WP2c rest B moves each staff read, and follows' staff branch, to the staff-read helper; AL-3534: the partner removal command adds tenant_guard_isolation on follows, and a RESTRICTIVE policy keeps removals out of direct reads; AL-2683: an operator's support grant reads funds of no worker)",
        (t) =>
          tx(async () => {
            const p = await policies(t);

            const expected = serverOnlyMissionaries(t)
              ? [
                  {
                    name: "crm staff read",
                    cmd: "SELECT",
                    role: "authenticated",
                    qual: "tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read())",
                    withCheck: null,
                  },
                  {
                    name: "missionaries own row key read",
                    cmd: "SELECT",
                    role: "authenticated",
                    qual: currentQual(t),
                    withCheck: null,
                  },
                  {
                    name: "tenant_guard_isolation",
                    cmd: "ALL",
                    role: "tenant_guard",
                    qual: "tenant_id = (SELECT tenant_guard.current_tenant_id())",
                    withCheck:
                      "tenant_id = (SELECT tenant_guard.current_tenant_id())",
                  },
                ]
              : [
                  ...(t === "follows"
                    ? [
                        {
                          name: REMOVALS,
                          cmd: "SELECT",
                          role: "authenticated",
                          qual: "tenant_id = (SELECT authz.current_tenant_id()) AND status <> 'removed'",
                          withCheck: null,
                        },
                      ]
                    : []),
                  ...(t === "funds"
                    ? [
                        {
                          name: "operator support read",
                          cmd: "SELECT",
                          role: "authenticated",
                          qual: "tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.support_read()) AND system_purpose IS NULL AND missionary_id IS NULL",
                          withCheck: null,
                        },
                      ]
                    : []),
                  {
                    name: H.policyName(t),
                    cmd: "SELECT",
                    role: "authenticated",
                    qual: currentQual(t),
                    withCheck: null,
                  },
                  ...(t === "funds" || t === "follows"
                    ? [
                        {
                          name: "tenant_guard_isolation",
                          cmd: "ALL",
                          role: "tenant_guard",
                          qual: "tenant_id = (SELECT tenant_guard.current_tenant_id())",
                          withCheck:
                            "tenant_id = (SELECT tenant_guard.current_tenant_id())",
                        },
                      ]
                    : []),
                ];

            expect(p.map((x) => x.policyname)).toEqual(
              expected.map((row) => row.name),
            );

            for (const [index, row] of expected.entries()) {
              const withCheckSql = row.withCheck
                ? ` with check (${row.withCheck})`
                : "";

              const kind = row.name === REMOVALS ? "RESTRICTIVE" : "PERMISSIVE";

              await db.query(
                `create policy acc2312_ref on public.${t} as ${kind} for ${row.cmd.toLowerCase()} to ${row.role} using (${row.qual})${withCheckSql}`,
              );

              const ref = (await policies(t)).find(
                (x) => x.policyname === "acc2312_ref",
              );

              if (!ref) {
                throw new Error(`Missing reference policy on ${t}`);
              }

              expect(p[index]).toMatchObject({
                permissive: kind,
                cmd: row.cmd,
                roles: [row.role],
                with_check: row.withCheck ? ref.with_check : null,
                qual: ref.qual,
              });
              await db.query(`drop policy acc2312_ref on public.${t}`);
            }
          }),
      );

      it.each(H.TABLES)(
        "1: public.%s grants match the owning contract (including the scoped CRM worker projection; D-18, AL-2678 WP5-Expand: the worker key columns a signed-in user may read now include party_id, under the same row policies)",
        (t) =>
          tx(async () => {
            const a = await acl(t);
            expect(a.anon ?? []).toEqual([]);
            expect(a.PUBLIC ?? []).toEqual([]);
            expect(a.service_role ?? []).toContain("SELECT");
            expect(a.authenticated ?? []).toEqual(
              serverOnlyMissionaries(t) ? [] : ["SELECT"],
            );

            const scopedKeys = serverOnlyMissionaries(t);

            let columns: string[] | undefined;

            if (scopedKeys) {
              const keys = await db.query(
                "select attname from pg_attribute where attrelid='public.missionaries'::regclass and attnum>0 and not attisdropped and has_column_privilege('authenticated',attrelid,attnum,'SELECT') order by attname",
              );

              columns = keys.rows.map(
                (row: unknown) =>
                  z.object({ attname: z.string() }).parse(row).attname,
              );
            }

            expect(columns).toEqual(
              scopedKeys
                ? [
                    "created_at",
                    "id",
                    "location",
                    "party_id",
                    "profile_id",
                    "tenant_id",
                    "updated_at",
                  ]
                : undefined,
            );

            const col = await db.query(
              `select has_any_column_privilege('anon', $1, 'SELECT, INSERT, UPDATE, REFERENCES') as anon,
                    has_any_column_privilege('authenticated', $1, 'INSERT, UPDATE, REFERENCES') as auth`,
              [`public.${t}`],
            );

            expect(col.rows[0]).toEqual({ anon: false, auth: false });
          }),
      );

      it.each(H.TABLES)(
        "1 (addendum 1 item 2; #2364 missionaries supersession): public.%s keeps its owning RLS state",
        (t) =>
          tx(async () => {
            const r = await db.query(
              "select relrowsecurity, relforcerowsecurity from pg_class where oid = $1::regclass",
              [`public.${t}`],
            );

            expect(r.rows[0]).toEqual({
              relrowsecurity: true,
              relforcerowsecurity: true,
            });
          }),
      );

      describe("throwaway database", () => {
        it("1: service_role's privileges are equal before and after the migration (develop-state replay)", () =>
          tx(async () => {
            await prepare(DEVELOP());

            const before = await Promise.all(
              H.TABLES.map(async (t) => (await acl(t)).service_role ?? []),
            );

            await expect(rerun()).resolves.toBeNull();

            const after = await Promise.all(
              H.TABLES.map(async (t) => (await acl(t)).service_role ?? []),
            );

            expect(after).toEqual(before);
          }));
      });

      // Amended by AL-2675 (record D-18; plan 5.2): the second release of WP2b
      // takes funds out of the publication too, so none of the five is in it.
      it("1: supabase_realtime carries none of the five tables", () =>
        tx(async () => {
          const r = await db.query(
            "select tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = any($1) order by 1",
            [H.TABLES],
          );

          expect(
            r.rows.map(
              (x: unknown) =>
                z.object({ tablename: z.string() }).parse(x).tablename,
            ),
          ).toEqual([]);
        }));
    });

    describe("criterion 2: floor behavior on the four tenant-floor tables", () => {
      const keys = (t: string) =>
        floorRows(t).filter(
          (key): key is string => key !== undefined && key !== "",
        );

      it.each(H.FLOOR_TABLES)("2: anon SELECT on public.%s raises 42501", (t) =>
        tx(async () =>
          expect(
            (await as(ANON, `select id from public.${t} limit 1`)).code,
          ).toBe("42501"),
        ),
      );

      it.each(H.FLOOR_TABLES)(
        "2: public.%s tenant-floor rows; #2364 missionaries join keys show only the caller's own record",
        (t) =>
          tx(async () => {
            // Amended by AL-2675 (record D-18; activation review Q2): donors
            // read none of funds, assets and campaigns in this release; the
            // floor is held by staff, who read their own tenant's row and
            // neither the other tenant's nor the NULL-tenant row.
            // D-18: WP3 forbids tenantless giving targets at insertion instead.
            let tenantlessCode: string | null | undefined;

            if (t === "funds" || t === "missionaries") {
              const columns = t === "funds" ? ", name" : "";
              const values = t === "funds" ? ", 'tenantless'" : "";

              tenantlessCode = (
                await as(
                  { role: "postgres" },
                  `insert into public.${t} (tenant_id, legal_entity_id${columns}) values (null, ${q("A")}${values})`,
                )
              ).code;
            }

            expect(tenantlessCode).toBe(
              t === "funds" || t === "missionaries" ? "23502" : undefined,
            );

            await expect(sees(user("UD1", "A"), t, keys(t))).resolves.toEqual(
              [],
            );
            await expect(sees(user("UD3", "B"), t, keys(t))).resolves.toEqual(
              [],
            );

            const ownKeys = serverOnlyMissionaries(t);
            await expect(
              sees(user(ownKeys ? "M1" : "SA", "A"), t, keys(t)),
            ).resolves.toEqual([ownKeys ? "MA" : floorRows(t)[0]]);
            await expect(
              sees(user(ownKeys ? "M2" : "SB", "B"), t, keys(t)),
            ).resolves.toEqual([ownKeys ? "MB" : floorRows(t)[1]]);
          }),
      );

      it.each(H.FLOOR_TABLES)(
        "2: on public.%s no tenant, or a malformed tenant, sees 0 rows",
        (t) =>
          tx(async () => {
            await expect(sees(user("UD1"), t, keys(t))).resolves.toEqual([]);
            await expect(sees(user("SA"), t, keys(t))).resolves.toEqual([]);

            // Amended by AL-2675 (record D-18): a malformed tenant arrives as
            // the request header and is refused with 22P02, not read as none.
            const malformed = await as(
              user("SA", "not-a-uuid"),
              `select id from public.${t} where id in (${keys(t).map(q).join(", ")})`,
            );

            expect(malformed.code).toBe("22P02");
          }),
      );

      it.each(H.FLOOR_TABLES)(
        "2: INSERT, UPDATE and DELETE on public.%s as authenticated raise 42501",
        (t) =>
          tx(async () => {
            const who = user("SA", "A");
            const row = q(floorRows(t)[0]);

            for (const s of [
              `insert into public.${t} default values`,
              `update public.${t} set tenant_id = tenant_id where id = ${row}`,
              `delete from public.${t} where id = ${row}`,
            ]) {
              expect((await as(who, s)).code, s).toBe("42501");
            }
          }),
      );

      it.each(H.FLOOR_TABLES)(
        "2: service_role sees every fixture row of public.%s",
        (t) =>
          tx(async () => {
            // The CI database may lack Supabase's default grants; the grant is
            // rolled back and only shows that RLS does not filter service_role.
            await db.query(`grant select on public.${t} to service_role`);
            await expect(
              sees({ role: "service_role" }, t, keys(t)),
            ).resolves.toEqual(keys(t).sort());
          }),
      );
    });

    describe("criterion 2b: follows own-or-staff", () => {
      const sorted = (ks: string[]) => [...ks].sort();

      it.each([
        [
          "D1 at tenant A sees exactly D1's follow (not D2's, not the cross-tenant-donor row)",
          user("UD1", "A"),
          ["F1"],
        ],
        [
          "S_A sees every A follow, none of B's or the NULL row",
          user("SA", "A"),
          ["F1", "F2", "FX"],
        ],
        ["S_B with tenant A sees 0 rows", user("SB", "A"), []],
        ["S_A with tenant B sees 0 of A's", user("SA", "B"), []],
        [
          "M1 (the followed missionary) sees 0 rows (OQ2a)",
          user("M1", "A"),
          [],
        ],
        ["D1 with tenant B sees 0 rows", user("UD1", "B"), []],
      ] as const)("2b: %s", (_n, who, expected) =>
        tx(
          async () =>
            await expect(sees(who, "follows", FOLLOWS)).resolves.toEqual(
              sorted([...expected]),
            ),
        ),
      );

      it("2b: anon SELECT on public.follows raises 42501", () =>
        tx(async () =>
          expect(
            (await as(ANON, "select id from public.follows limit 1")).code,
          ).toBe("42501"),
        ));
    });

    describe("criterion 3: live-name tolerance (migration re-run in a rolled-back transaction)", () => {
      const postState = async () => {
        for (const t of H.TABLES) {
          expect(
            (await policies(t)).map((p) => p.policyname),
            t,
          ).toEqual([H.policyName(t)]);
        }
      };

      it('3 (i): all five carry "public read" (live state): succeeds, with criterion 1\'s post-state', () =>
        tx(async () => {
          await prepare(all(["public read"]));
          await expect(rerun()).resolves.toBeNull();
          await postState();

          for (const t of H.TABLES) {
            expect((await acl(t)).anon ?? []).toEqual([]);
          }
        }));

      it("3 (ii): develop's post-backlog state succeeds", () =>
        tx(async () => {
          await prepare(DEVELOP());
          await expect(rerun()).resolves.toBeNull();
          await postState();
        }));

      it("3 (iii): both legacy names on one table succeeds", () =>
        tx(async () => {
          await prepare({
            ...DEVELOP(),
            missionaries: ["public read", "tanstack browser read"],
          });
          await expect(rerun()).resolves.toBeNull();
          await postState();
        }));

      it('3 (iv): an extra policy "x" raises, naming the table and x', () =>
        tx(async () => {
          await prepare({
            ...DEVELOP(),
            funds: ["tanstack browser read", "x"],
          });
          const err = await rerun();
          expect(err).not.toBeNull();
          expect(err).toMatch(/funds/);
          expect(err).toMatch(/\bx\b/);
        }));

      it("3 (v): one table with no policy raises", () =>
        tx(async () => {
          await prepare({ ...DEVELOP(), assets: [] });
          const err = await rerun();
          expect(err).not.toBeNull();
          expect(err).toMatch(/assets/);
        }));

      it("1/In 1.5 (addendum 1 item 2): the post-assert raises when a table is not FORCED", () =>
        tx(async () => {
          await prepare(DEVELOP());
          await db.query(
            "alter table public.funds no force row level security",
          );
          const err = await rerun();
          expect(err).not.toBeNull();
          expect(err).toMatch(/funds/);
        }));
    });
  },
);
