import { describe, expect, it } from "vitest";
import { ADMIN_URL } from "../issue-2678/harness";
import { migrated } from "../issue-570/harness";

describe.skipIf(!ADMIN_URL)("AL-609 frozen role contract", () => {
  const { db } = migrated();

  it("exposes only six stable display columns with no stored relation, names or member care data", async () => {
    const result =
      await db.query(`select pg_get_function_result(p.oid) contract,p.provolatile,p.prosecdef,
      pg_get_userbyid(p.proowner) owner, p.proconfig @> array['search_path=""'] locked,
      has_function_privilege('authenticated',p.oid,'EXECUTE') signed,
      has_function_privilege('anon',p.oid,'EXECUTE') anonymous,
      has_function_privilege('tenant_guard',p.oid,'EXECUTE') command,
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
        signed: true,
        anonymous: false,
        command: false,
        relation: null,
        private_fields: false,
      },
    ]);
  });

  it("keeps display reads out of authorization functions, policies and the command call tree", async () => {
    const result = await db.query(`with recursive routines as materialized (
        select p.oid,n.nspname,p.proname,lower(replace(pg_get_functiondef(p.oid),'"','')) body
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname not in ('pg_catalog','information_schema') and p.prokind in ('f','p')
      ), commands as (
        select * from routines where nspname='tenant_guard' and proname in ('begin_human_command','lock_live_assignment')
        union
        select callee.* from commands caller
          cross join lateral regexp_matches(caller.body,'([a-z_][a-z_0-9]*)[[:space:]]*[.][[:space:]]*([a-z_][a-z_0-9]*)[[:space:]]*[(]','g') m
          join routines callee on callee.nspname=m[1] and callee.proname=m[2]
      ), checks as (
        select oid::regprocedure::text subject,body from commands
        union all select oid::regprocedure::text,body from routines where nspname='authz'
        union all select polrelid::regclass::text||'.'||polname,
          concat_ws(' ',pg_get_expr(polqual,polrelid),pg_get_expr(polwithcheck,polrelid)) from pg_policy
      ) select array(select distinct proname::text from commands order by 1) names,
        array(select subject from checks where body ~* 'crm_(derived_roles|relationship_list|relationship_edges|support_edges)') violations`);

    expect(result.rows).toEqual([
      {
        names: expect.arrayContaining([
          "begin_human_command",
          "lock_live_assignment",
          "assignment_capabilities",
          "enter",
        ]),
        violations: [],
      },
    ]);
  });
});
