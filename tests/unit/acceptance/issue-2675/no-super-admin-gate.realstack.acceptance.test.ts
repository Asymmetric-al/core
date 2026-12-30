import { z } from "zod";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import { CATALOG, removeTempDirs, tempDir } from "../issue-2253/harness";

const dir = tempDir("psql-wp2cb-");

afterAll(removeTempDirs);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

let shims = 0;

function shim(sql: string) {
  const f = path.join(dir, `psql-${++shims}`);
  writeFileSync(path.join(dir, `fx-${shims}.sql`), sql);
  writeFileSync(
    f,
    `#!/bin/bash\nexec psql -q -v ON_ERROR_STOP=1 -c BEGIN -f "${dir}/fx-${shims}.sql" "$@" -c ROLLBACK\n`,
    { mode: 0o755 },
  );

  return f;
}

const gateResult = z.looseObject({
  ok: z.boolean().optional(),
  failures: z
    .array(
      z.looseObject({
        code: z.string(),
        table: z.string().optional(),
        function: z.string().optional(),
      }),
    )
    .optional(),
  thrown: z.string().optional(),
});

type Result = z.infer<typeof gateResult>;

function gate(sql: string): Result {
  const url = pathToFileURL(path.join(process.cwd(), CATALOG)).href;

  const code = `const m = await import(${JSON.stringify(url)});
try { console.log(JSON.stringify(await m.runTenantRlsCatalogGate({ databaseUrl: process.env.ACC_URL, psqlBin: process.env.ACC_PSQL }))); }
catch (e) { console.log(JSON.stringify({ thrown: String(e?.message ?? e) })); }`;

  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    encoding: "utf-8",
    env: { ...process.env, ACC_URL: ADMIN_URL, ACC_PSQL: shim(sql) },
  });

  return gateResult.parse(
    JSON.parse(
      r.stdout.trim().split("\n").pop() ||
        `{"thrown":${JSON.stringify(r.stderr)}}`,
    ),
  );
}

const named = (r: Result) =>
  r.thrown
    ? [`thrown: ${r.thrown.slice(0, 300)}`]
    : (r.failures ?? [])
        .map((f) => `${f.code} ${f.table ?? f.function}`)
        .sort();

const TENANT = "tenant_id = (select authz.current_tenant_id())";

const ROOT = (body: string) =>
  `create function authz.current_tenant_id(p uuid) returns uuid language sql stable set search_path = '' as $f$ ${body} $f$;`;

const READS_CLAIM_AS = (name: string) =>
  `create function private.${name}() returns uuid language sql stable as $f$ select (current_setting('request.jwt.claims', true)::jsonb ->> 'tenant_id')::uuid $f$;`;

const READS_TENANT_CLAIM = READS_CLAIM_AS("acc2675b_token_tenant");

const READS_CLAIM = (signature: string) =>
  `TENANT_HELPER_READS_CLAIM private.${signature}`;

describe.skipIf(!ADMIN_URL)(
  "AL-2675 WP2c rest B: the catalog gate's query sees what the rules need (real stack)",
  () => {
    it("guard: the migrated chain passes with nothing planted", () => {
      expect(named(gate("select 1;"))).toEqual([]);
    });

    it("fails the role name tested in a policy outside public, and a policy that calls a function testing it", () => {
      expect(
        named(
          gate(
            `create policy acc2675b on authz.memberships for select to authenticated using (${TENANT} and exists (select 1 from public.profiles p where p.user_id = (select auth.uid()) and p.role = 'super_admin'));`,
          ),
        ),
      ).toEqual(["POLICY_SUPER_ADMIN_BRANCH authz.memberships"]);
      expect(
        named(
          gate(`create function public.acc2675b_platform_admin() returns boolean language sql stable set search_path = '' as $f$ select exists (select 1 from public.profiles p where p.user_id = auth.uid() and p.role = 'super_admin') $f$;
            create policy acc2675b on public.donors for select to authenticated using (${TENANT} and (select public.acc2675b_platform_admin()));`),
        ),
      ).toEqual([
        "DIRECT_READ_WIDENED donors",
        "POLICY_SUPER_ADMIN_BRANCH donors",
      ]);
      expect(
        named(
          gate(`create function private.acc2675b_role_test() returns boolean language sql stable set search_path = '' as $f$ select exists (select 1 from public.profiles p where p.user_id = auth.uid() and p.role = 'super_admin') $f$;
            create function public.acc2675b_can_read() returns boolean language sql stable set search_path = '' as $f$ select private.acc2675b_role_test() $f$;
            create policy acc2675b on public.donors for select to authenticated using (${TENANT} and (select public.acc2675b_can_read()));`),
        ),
      ).toEqual([
        "DIRECT_READ_WIDENED donors",
        "POLICY_SUPER_ADMIN_BRANCH donors",
      ]);
    });

    it("follows a quoted search-path call only for the policy whose caller names that schema", () => {
      expect(
        named(
          gate(`create schema "Acc, ""3934";
            create function "Acc, ""3934"."acc[3934]"() returns boolean language sql as $f$
              select exists (select 1 from public.profiles p where p.role = 'super_admin')
            $f$;
            create function private."acc[3934]"() returns boolean language sql as $f$ select true $f$;
            create function private.acc3934_flagged() returns boolean language sql set search_path = public, "Acc, ""3934"
              as $f$ select "acc[3934]" /* call */ () $f$;
            create function private.acc3934_clean() returns boolean language sql set search_path = private
              as $f$ select "acc[3934]"() $f$;
            create policy acc3934 on public.donors for select to authenticated using (${TENANT} and (select private.acc3934_flagged()));
            create policy acc3934 on public.funds for select to authenticated using (${TENANT} and (select private.acc3934_clean()));`),
        ),
      ).toEqual([
        "DIRECT_READ_WIDENED donors",
        "POLICY_SUPER_ADMIN_BRANCH donors",
      ]);
    });

    it("fails a write policy that calls the staff-read helper, and a staff-wide read on the bare staff check", () => {
      expect(
        named(
          gate(
            `grant insert on public.crm_notes to authenticated;
            create policy acc2675b on public.crm_notes for insert to authenticated with check (${TENANT} and (select authz.staff_read()));`,
          ),
        ),
      ).toEqual(["STAFF_READ_HELPER_IN_WRITE crm_notes"]);
      expect(
        named(
          gate(
            `create policy acc2675b on public.funds for select to authenticated using (${TENANT} and (select authz.assignment_is('staff')));`,
          ),
        ),
      ).toEqual(["STAFF_READ_ON_BARE_STAFF_CHECK funds"]);
      expect(
        named(
          gate(`grant insert on public.crm_notes to authenticated;
            create function public.acc2675b_can_write() returns boolean language sql stable set search_path = '' as $f$ select authz.staff_read() $f$;
            create policy acc2675b on public.crm_notes for insert to authenticated with check (${TENANT} and (select public.acc2675b_can_write()));`),
        ),
      ).toEqual(["STAFF_READ_HELPER_IN_WRITE crm_notes"]);
      expect(
        named(
          gate(
            `alter policy "missionaries own row key read" on public.missionaries rename to acc2675b_renamed_own_read;`,
          ),
        ),
      ).toEqual(["KEPT_READ_STALE missionaries"]);
    });

    it("(d) does not count a restrictive policy as admitting a grant", () => {
      const planted = `create table public.acc2675b_r (id int, tenant_id uuid references public.tenants on delete restrict);
        alter table public.acc2675b_r enable row level security, force row level security;
        grant select on public.acc2675b_r to authenticated;
        create policy acc2675b on public.acc2675b_r as restrictive for select to authenticated using (${TENANT});`;

      expect(named(gate(planted))).toEqual(["GRANT_WITHOUT_POLICY acc2675b_r"]);
      expect(
        named(
          gate(
            `${planted} create policy acc2675b_p on public.acc2675b_r for select to authenticated using (${TENANT} and (select authz.staff_read()));`,
          ),
        ),
      ).toEqual([]);
    });

    it("(e) finds a new table scoped through a parent row by its foreign key, outside the constant list", () => {
      const child = `create table public.acc2675b_child (id int, donor_id uuid references public.donors (id));
        alter table public.acc2675b_child enable row level security;
        grant select on public.acc2675b_child to authenticated;
        create policy acc2675b on public.acc2675b_child for select to authenticated using (true);`;

      expect(named(gate(child))).toEqual([
        "PARENT_SCOPED_POLICY_NOT_PINNED acc2675b_child",
      ]);
      expect(
        named(
          gate(`create table public.acc2675b_mid (id uuid primary key, donor_id uuid references public.donors (id));
            create table public.acc2675b_leaf (id int, mid_id uuid references public.acc2675b_mid (id));
            alter table public.acc2675b_leaf enable row level security;
            grant select on public.acc2675b_leaf to authenticated;
            create policy acc2675b on public.acc2675b_leaf for select to authenticated using (true);`),
        ),
      ).toEqual(["PARENT_SCOPED_POLICY_NOT_PINNED acc2675b_leaf"]);
      expect(
        named(
          gate(`create table public.acc2675b_org (id uuid primary key, org_id uuid references public.tenants (id) on delete restrict);
            alter table public.acc2675b_org enable row level security;
            grant select on public.acc2675b_org to authenticated;
            create policy acc2675b on public.acc2675b_org for select to authenticated using (true);`),
        ),
      ).toEqual(["PARENT_SCOPED_POLICY_NOT_PINNED acc2675b_org"]);
      expect(
        named(
          gate(`create table public.acc2675b_org (id uuid primary key, org_id uuid references public.tenants (id) on delete restrict);
            create table public.acc2675b_org_leaf (id int, acc_org_id uuid references public.acc2675b_org (id));
            alter table public.acc2675b_org_leaf enable row level security;
            grant select on public.acc2675b_org_leaf to authenticated;
            create policy acc2675b on public.acc2675b_org_leaf for select to authenticated using (true);`),
        ),
      ).toEqual(["PARENT_SCOPED_POLICY_NOT_PINNED acc2675b_org_leaf"]);
    });

    it("(f) follows a helper's call however a comment sits between the schema, its dot and the name", () => {
      for (const call of [
        "private/* hidden */.acc2675b_token_tenant()",
        "private /* a /* nested */ comment */ . acc2675b_token_tenant ()",
        "private -- hidden\n.acc2675b_token_tenant()",
        "private.acc2675b_token_tenant/* hidden */()",
      ]) {
        expect(
          named(gate(`${READS_TENANT_CLAIM} ${ROOT(`select ${call}`)}`)),
          call,
        ).toEqual([
          "TENANT_HELPER_READS_CLAIM private.acc2675b_token_tenant()",
        ]);
      }
    });

    it("(h) by call class: follows a helper's call written in upper case to a plain name", () => {
      expect(
        named(
          gate(
            `${READS_TENANT_CLAIM} ${ROOT("select PRIVATE.ACC2675B_TOKEN_TENANT()")}`,
          ),
        ),
      ).toEqual([READS_CLAIM("acc2675b_token_tenant()")]);
    });

    it("(h) by call class: follows a helper's call with the schema and the name quoted", () => {
      expect(
        named(
          gate(
            `${READS_TENANT_CLAIM} ${ROOT('select "private"."acc2675b_token_tenant"()')}`,
          ),
        ),
      ).toEqual([READS_CLAIM("acc2675b_token_tenant()")]);
    });

    it("(h) by call class: follows a call to a function whose name is not plain, in upper case or with a leading digit, by the full pattern", () => {
      expect(
        named(
          gate(`${READS_CLAIM_AS('"Acc2675b_Token_Tenant"')} ${READS_CLAIM_AS('"2675b_token_tenant"')}
            ${ROOT('select coalesce(private."Acc2675b_Token_Tenant"(), private."2675b_token_tenant"())')}`),
        ),
      ).toEqual([
        READS_CLAIM('"2675b_token_tenant"()'),
        READS_CLAIM('"Acc2675b_Token_Tenant"()'),
      ]);
    });

    it("(h) by call class: matches a quoted name that holds a pattern character or a doubled quote as itself, in the function and in the schema, and does not throw", () => {
      const names = [
        '"acc2675b.token"',
        '"acc2675b[1]"',
        '"acc2675b\\"',
        '"acc2675b(x"',
        '"acc2675b["',
        '"acc2675b$token"',
        '"acc2675b""q"',
      ];

      expect(
        named(
          gate(`${names.map((name) => READS_CLAIM_AS(name)).join(" ")}
            create schema "acc2675b.s";
            create function "acc2675b.s".acc2675b_reader() returns uuid language sql stable as $f$ select (current_setting('request.jwt.claims', true)::jsonb ->> 'tenant_id')::uuid $f$;
            ${ROOT(`select coalesce(${names.map((name) => `private.${name}()`).join(", ")}, "acc2675b.s".acc2675b_reader())`)}`),
        ),
      ).toEqual(
        [
          ...names.map((name) => READS_CLAIM(`${name}()`)),
          'TENANT_HELPER_READS_CLAIM "acc2675b.s".acc2675b_reader()',
        ].sort(),
      );
    });

    it("(h) by call class: matches an unquoted name with a dollar sign as itself, in the function and in the schema, and a dot in a name matches only a dot", () => {
      expect(
        named(
          gate(`${READS_CLAIM_AS("acc2675b$token")} ${READS_CLAIM_AS('"acc2675b.token"')}
            create function private.acc2675bxtoken() returns uuid language sql stable as $f$ select null::uuid $f$;
            create schema acc2675b$s;
            create function acc2675b$s.acc2675b_reader() returns uuid language sql stable as $f$ select (current_setting('request.jwt.claims', true)::jsonb ->> 'tenant_id')::uuid $f$;
            ${ROOT("select coalesce(private.acc2675b$token(), acc2675b$s.acc2675b_reader(), private.acc2675bxtoken())")}`),
        ),
      ).toEqual(
        [
          READS_CLAIM('"acc2675b$token"()'),
          'TENANT_HELPER_READS_CLAIM "acc2675b$s".acc2675b_reader()',
        ].sort(),
      );
    });

    it("(h) by call class: follows a call from a helper with an SQL-standard body, BEGIN ATOMIC and RETURN", () => {
      expect(
        named(
          gate(`${READS_TENANT_CLAIM} ${READS_CLAIM_AS("acc2675b_token_tenant_ret")}
            create function authz.current_tenant_id(p uuid) returns uuid language sql stable set search_path = '' begin atomic select private.acc2675b_token_tenant(); end;
            create function authz.current_tenant_id(p text) returns uuid language sql stable set search_path = '' return private.acc2675b_token_tenant_ret();`),
        ),
      ).toEqual([
        READS_CLAIM("acc2675b_token_tenant()"),
        READS_CLAIM("acc2675b_token_tenant_ret()"),
      ]);
    });

    it("(b) fails a function a helper reaches that sets a search path that is not empty; auth.uid(), which sets none, passes", () => {
      expect(
        named(
          gate(`create function private.acc2675b_reach() returns uuid language sql stable set search_path = public as $f$ select null::uuid $f$;
            ${ROOT("select private.acc2675b_reach()")}`),
        ),
      ).toEqual(["TENANT_HELPER_SEARCH_PATH private.acc2675b_reach()"]);
      expect(named(gate(ROOT("select auth.uid()")))).toEqual([]);
    });

    it("(g) reads a policy's roles as Postgres applies them (USAGE): a role held WITH INHERIT FALSE does not reach it, an inherited one does", () => {
      expect(
        named(
          gate(`create role acc2675b_noinherit nologin;
            grant acc2675b_noinherit to authenticated with inherit false;
            create policy acc2675b on public.donors for select to acc2675b_noinherit using (true);`),
        ),
      ).toEqual([]);
      expect(
        named(
          gate(`create role acc2675b_inherit nologin;
            grant acc2675b_inherit to authenticated;
            create policy acc2675b on public.donors for select to acc2675b_inherit using (true);`),
        ),
      ).toEqual([
        "DIRECT_READ_WIDENED donors",
        "TENANT_CONDITION_MISSING donors",
      ]);
    });
  },
);
