import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";
import { z } from "zod";

import { realWorld } from "../issue-2557/real-world";
import {
  ADMIN_URL,
  asRole,
  IN_MIGRATE_JOB,
  nullCall,
} from "../issue-2674/harness";
import { pendingDataTools } from "../shared/data-tools-commands";

const firstImporter = {
  "commit_import(uuid,text,jsonb,text)": "22023",
  "confirm_import_addresses(uuid,text,text)": "22023",
  "issue_import_upload(text,uuid)": "22023",
  "read_active_import()": { batch_id: null },
  "read_import_batch(uuid,bigint)": "P0002",
  "resume_import(uuid,text,text)": "22023",
  "reverse_import(uuid,text,text)": "22023",
  "start_import_dry_run(uuid)": "P0002",
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the import command database",
  () => {
    expect(ADMIN_URL).toBeTruthy();
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: the new import commands wait for their permissions",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    beforeEach(async () => {
      await db.query("begin");
    });

    afterEach(async () => {
      await db.query("rollback");
    });

    afterAll(() => db.end());

    async function administrator() {
      const world = await realWorld(db);
      const { user, tenant, assignment } = world.staffOf(world.A);

      return {
        tenant,
        run: asRole(db, { admin: user }),
        caller: {
          sub: "admin",
          aal: "aal2",
          headers: {
            "x-asym-tenant": tenant,
            "x-asym-assignment": z.string().parse(assignment),
          },
        },
      };
    }

    it.each(["anon", "authenticated"])(
      "refuses every pending public function for %s",
      async (role) => {
        const { run, caller, tenant } = await administrator();

        for (const signature of pendingDataTools) {
          const sql = await nullCall(db, `public.${signature}`);

          const answer = await run(
            role,
            role === "anon" ? {} : caller,
            sql.replace("NULL::uuid", `'${tenant}'::uuid`),
          );

          expect.soft(answer.code, signature).toBe("42501");
        }
      },
    );

    it("still answers the first importer's administrator, including validation of missing inputs", async () => {
      const { run, caller } = await administrator();

      for (const [signature, answer] of Object.entries(firstImporter)) {
        const sql = await nullCall(db, `public.${signature}`);
        const result = await run("authenticated", caller, `${sql} as answer`);

        expect(result.code ?? result.rows[0]?.answer, signature).toEqual(
          answer,
        );
      }
    });

    it("still requires a platform operator for switch, evidence and sweep settings", async () => {
      const { run, caller } = await administrator();

      for (const signature of [
        "change_imports_switch(uuid,text,boolean,integer,jsonb,boolean)",
        "record_imports_gate_evidence(uuid,text,text,text)",
        "imports_switches(uuid)",
        "set_import_reversal_everywhere(boolean,integer)",
        "record_global_imports_gate_evidence(text,text,text)",
        "change_imports_sweep(text,text,text,integer)",
        "imports_sweep_settings()",
      ]) {
        const sql = await nullCall(db, `public.${signature}`);

        await expect(
          run("authenticated", caller, sql),
          signature,
        ).resolves.toMatchObject({
          code: "42501",
          message: "platform: the caller is not a platform operator",
        });
      }
    });

    async function importCommands() {
      const { rows } = await db.query(String.raw`
          with recursive routines as materialized (
            select p.oid, n.nspname, p.proname,
                   regexp_replace(
                     lower(replace(p.prosrc || coalesce(pg_get_function_sqlbody(p.oid), ''), '"', '')),
                     '/[*]([^*]|[*]+[^*/])*[*]+/|--[^\r\n]*', ' ', 'g'
                   ) body
              from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where p.prokind = 'f' and n.nspname !~ '^(pg_|information_schema)'
          ), calls as (
            select r.oid caller, t.oid target from routines r
             cross join lateral regexp_matches(r.body,
               '(?:([a-z_0-9]+)[[:space:]]*[.][[:space:]]*)?([a-z_][a-z_0-9]*)[[:space:]]*[(]', 'g') parts
              join routines t on t.proname = parts[2] and (parts[1] is null or parts[1] = t.nspname)
            union
            select objid, refobjid from pg_depend
             where classid = 'pg_proc'::regclass and refclassid = 'pg_proc'::regclass
          ), reaches as (
            select oid from routines
             where body like '%imports.commit%'
               and (nspname, proname) <> ('authz', 'assignment_capabilities')
            union
            select caller from calls join reaches on target = reaches.oid
          )
          select oid::regprocedure::text as signature,
                 has_function_privilege('authenticated', oid, 'execute') as member,
                 has_function_privilege('anon', oid, 'execute') as anonymous,
                 has_function_privilege('service_role', oid, 'execute') as worker
            from routines join reaches using (oid)
           where nspname not in ('tenant_guard', 'platform', 'authz', 'private')
        `);

      return z
        .array(
          z.object({
            signature: z.string(),
            member: z.boolean(),
            anonymous: z.boolean(),
            worker: z.boolean(),
          }),
        )
        .parse(rows);
    }

    it("follows calls through comments and across schemas to helpers that check imports.commit", async () => {
      await db.query(`
        create function private.check_import_key(keys text[]) returns boolean
          language sql as $$ select 'imports.commit' = any(keys) $$;
        create function public.check_import_access(keys text[]) returns boolean
          language sql as $$ select private.check_import_key(keys) $$;
        create schema import_api;
        create function authz.check_import_access(keys text[]) returns boolean
          language sql as $$ select 'imports.commit' = any(keys) $$;
        create function import_api.may_import(keys text[]) returns boolean
          language sql as $$
            select authz.check_import_access /* permission */ -- caller
              (keys)
          $$;
      `);

      const signatures = (await importCommands()).map((c) => c.signature);

      expect(signatures).toContain("check_import_access(text[])");
      expect(signatures).toContain("import_api.may_import(text[])");
    });

    it("reserves imports.commit for WP13, apart from workers and the closed Phase 30 wrappers", async () => {
      const commands = await importCommands();

      expect(
        commands.filter((c) => c.anonymous || (c.worker && c.member)),
      ).toEqual([]);
      expect(
        commands
          .filter((c) => c.member)
          .map((c) => c.signature)
          .sort(),
      ).toEqual(Object.keys(firstImporter));
      expect(
        commands
          .filter((c) => !c.worker && !c.member)
          .map((c) => c.signature)
          .sort(),
      ).toEqual(pendingDataTools);
    });
  },
);
