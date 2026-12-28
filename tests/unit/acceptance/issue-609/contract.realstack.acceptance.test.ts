import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { migrated } from "../issue-570/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-609 frozen role contract", () => {
  const { db, rollback } = migrated();

  it("exposes only six stable display columns with no stored relation, names or member care data", async () => {
    const result =
      await db.query(`select pg_get_function_result(p.oid) contract,p.provolatile,p.prosecdef,
      pg_get_userbyid(p.proowner) owner, p.proconfig @> array['search_path=""'] locked,
      to_regclass('public.crm_derived_roles') relation,
      pg_get_functiondef(p.oid) ~* 'member_care|display_name' private_fields
      from pg_proc p where p.pronamespace='public'::regnamespace and p.proname='crm_derived_roles'`);

    expect(result.rows).toEqual([
      {
        contract:
          "TABLE(tenant_id uuid, party_id uuid, role_key text, since timestamp with time zone, until timestamp with time zone, provenance text)",
        provolatile: "s",
        prosecdef: true,
        owner: "postgres",
        locked: true,
        relation: null,
        private_fields: false,
      },
    ]);
  });

  it("grants just the two display readers to authenticated and keeps giving protection private", async () => {
    const result = await db.query(`select p.proname,
      array(select pg_get_userbyid(a.grantee)::text
              from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
             where a.privilege_type='EXECUTE' order by 1) grantees
      from pg_proc p
      where (p.pronamespace='public'::regnamespace and p.proname in ('crm_derived_roles','crm_relationship_list'))
         or (p.pronamespace='private'::regnamespace and p.proname='crm_giving_hidden')
      order by p.proname`);

    expect(result.rows).toEqual([
      { proname: "crm_derived_roles", grantees: ["authenticated", "postgres"] },
      { proname: "crm_giving_hidden", grantees: ["postgres"] },
      {
        proname: "crm_relationship_list",
        grantees: ["authenticated", "postgres"],
      },
    ]);
  });

  async function authorizationReads() {
    const result = await db.query<{
      covered: boolean;
      violations: string[];
    }>(`with recursive routines as materialized (
        select p.oid,n.nspname,p.proname,lower(replace(pg_get_functiondef(p.oid),'"','')) body
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname not in ('pg_catalog','information_schema') and p.prokind in ('f','p')
      ), roots as (
        select oid from routines where nspname='authz'
          or (nspname='tenant_guard' and proname in ('begin_human_command','lock_live_assignment'))
        union
        select refobjid from pg_depend
         where classid='pg_policy'::regclass and refclassid='pg_proc'::regclass
      ), reachable as (
        select * from routines where oid in (select oid from roots)
        union
        select callee.* from reachable caller
          cross join lateral regexp_matches(caller.body,'([a-z_][a-z_0-9]*)[[:space:]]*[.][[:space:]]*([a-z_][a-z_0-9]*)[[:space:]]*[(]','g') m
          join routines callee on callee.nspname=m[1] and callee.proname=m[2]
      ), checks as (
        select oid::regprocedure::text subject,body, false own_policy from reachable
        union all select polrelid::regclass::text||'.'||polname,
          concat_ws(' ',pg_get_expr(polqual,polrelid),pg_get_expr(polwithcheck,polrelid)),
          polrelid in ('public.crm_relationships'::regclass,'public.crm_relationship_types'::regclass)
          from pg_policy
      ) select array['begin_human_command','lock_live_assignment','assignment_capabilities','enter']
          <@ array(select proname::text from reachable) covered,
        array(select subject from checks where body ~* 'crm_(derived_roles|relationship_list|relationship_edges|support_edges)'
          or (not own_policy and body ~* 'crm_(relationships|relationship_types)')
          order by subject) violations`);

    return result.rows;
  }

  it("keeps display reads out of authorization functions, policies and the command call tree", async () => {
    await expect(authorizationReads()).resolves.toEqual([
      { covered: true, violations: [] },
    ]);
  });

  it("finds a policy reaching a display role through authz and private calls", () =>
    rollback(async () => {
      await db.query(`
        create function private.own_role() returns boolean language sql as
          $$ select exists(select from public.crm_derived_roles(null,null)) $$;
        create function authz.board_reads() returns boolean language sql as
          $$ select private.own_role() $$;
        create policy board_reads on public.posted_gift_successors for select using (authz.board_reads())`);
      await expect(authorizationReads()).resolves.toEqual([
        {
          covered: true,
          violations: ["crm_derived_roles(uuid,uuid)", "private.own_role()"],
        },
      ]);
    }));

  it("follows policy functions outside authz and rejects direct access to either relationship table", () =>
    rollback(async () => {
      await db.query(`
        create function private.read_edges() returns boolean language sql as
          $$ select exists(select from public.crm_relationships) $$;
        create policy read_edges on public.posted_gift_successors for select using (private.read_edges());
        create policy direct_types on public.posted_gift_successors for select using (exists(select from public.crm_relationship_types));
        create policy direct_edges on public.posted_gift_successors for select using (exists(select from public.crm_relationships))`);
      await expect(authorizationReads()).resolves.toEqual([
        {
          covered: true,
          violations: [
            "posted_gift_successors.direct_edges",
            "posted_gift_successors.direct_types",
            "private.read_edges()",
          ],
        },
      ]);
    }));
});
