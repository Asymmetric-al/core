/**
 * #2253 real-stack acceptance: r1 §6 criteria 1-6. Runs against the migrated
 * database named by TENANT_GUARD_IT_ADMIN_DATABASE_URL (PG17 superuser, as in
 * CI's `migrate` job); without it the block skips, except in that job, where
 * it fails. Each fixture runs inside the gate's own psql session, wrapped in
 * BEGIN ... ROLLBACK by a psqlBin shim, so nothing persists.
 * Owned by Acceptance. Implementers must not edit this file to satisfy their PR.
 *
 * Amended by AL-2674 (WP1 slice 1.1a, plan 5.4): the gate now also asserts a
 * fixed search path and no PUBLIC or anon EXECUTE on every SECURITY DEFINER
 * function in the app schemas, tenant_guard's and platform's included. The
 * DEFINER fixture below creates its functions without SET search_path and with
 * the default PUBLIC EXECUTE, so each now also reports those codes; the
 * tenant_guard-owned one stays exempt from the owner rule only. The new
 * assertions have their own real-stack suite in tests/unit/acceptance/issue-2674.
 *
 * Amended by AL-2674 council round 1 (findings A1 and A5, plan 5.4 and 7.4):
 * the guard owner's exemption from the owner rule was not bound to its schema,
 * so a tenant_guard-owned definer in `public` passed and could act as the
 * guard in any tenant. It now holds only inside the `tenant_guard` schema, and
 * the gate fails any function tenant_guard owns elsewhere. The DEFINER case's
 * tenant_guard-owned function in `public` therefore now reports
 * DEFINER_OWNER_NO_BYPASS and GUARD_OWNED_OUTSIDE_SCHEMA as well: the old
 * expectation encoded the defect. The gate also gained a standing grants
 * check; the GRANT_* cases below plant each of its violations and one grant a
 * policy admits, which passes.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import * as pg from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  CATALOG,
  EXCEPTIONS,
  MARKER,
  VERIFIER,
  read,
  removeTempDirs,
  tempDir,
  tempRepo,
} from "./harness";
import {
  ANON_DEFINER_ALLOWLIST_PATH,
  AUTHENTICATED_DEFINERS,
  SESSION_CLAIM_REVIEW_PATH,
  TENANT_POLICY_EXCEPTIONS_PATH,
  TENANT_RLS_EXCEPTIONS_PATH,
  evaluateTenantRlsCatalog,
  queryTenantRlsCatalog,
  runTenantRlsCatalogGate,
} from "../../../../scripts/verify/tenant-rls-catalog.mjs";
import {
  CMS_CATALOG_SQL,
  evaluateCmsCatalog,
} from "../../../../scripts/lib/catalog-cms.mjs";
import { tx } from "../shared/postgres";
import { EMPTY_TARGET_PROBE } from "../../../../scripts/verify/supabase-migrations.mjs";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const dir = tempDir("psql-");

afterAll(removeTempDirs);

let shims = 0;

/** A psqlBin that runs `sql` then the caller's command in one rolled-back transaction. */
function shim(sql: string, body?: string) {
  const f = path.join(dir, `psql-${++shims}`);
  writeFileSync(
    path.join(dir, `fx-${shims}.sql`),
    sql || "select 1 where false;",
  );
  writeFileSync(
    f,
    `#!/bin/bash\n${body ?? ""}\nexec psql -q -c BEGIN -f "${dir}/fx-${shims}.sql" "$@" -c ROLLBACK\n`,
    { mode: 0o755 },
  );

  return f;
}

const failure = z.looseObject({
  code: z.string(),
  table: z.string().optional(),
  function: z.string().optional(),
});

const gateResult = z.looseObject({
  ok: z.boolean().optional(),
  failures: z.array(failure).optional(),
  thrown: z.string().optional(),
});

type Result = z.infer<typeof gateResult>;

/** Calls runTenantRlsCatalogGate from `root` in a child process (cwd = root). */
function run(psqlBin: string, root = process.cwd()): Result {
  const url = pathToFileURL(path.join(root, CATALOG)).href;

  const code = `const m = await import(${JSON.stringify(url)});
try { console.log(JSON.stringify(await m.runTenantRlsCatalogGate({ databaseUrl: process.env.ACC_URL, psqlBin: process.env.ACC_PSQL }))); }
catch (e) { console.log(JSON.stringify({ thrown: String(e?.message ?? e) })); }`;

  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd: root,
    encoding: "utf-8",
    env: { ...process.env, ACC_URL: ADMIN_URL, ACC_PSQL: psqlBin },
  });

  return gateResult.parse(
    JSON.parse(
      r.stdout.trim().split("\n").pop() ||
        `{"thrown":${JSON.stringify(r.stderr)}}`,
    ),
  );
}

function comparePairs(a: string[], b: string[]) {
  const left = String(a);
  const right = String(b);

  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

/** [code, bare object name] pairs, sorted. */
const pairs = (r: Result) =>
  (r.failures ?? [])
    .map((f) => {
      const qualified = String(f.table ?? f.function).replace(/\(.*$/, "");
      const name = qualified.slice(qualified.lastIndexOf(".") + 1);

      return [f.code, name.replaceAll('"', "")];
    })
    .sort(comparePairs);

const NOBYPASS = "create role acc2253_nobypass nosuperuser nobypassrls;";

const TENANT = (t: string, extra = "") =>
  `create table public.${t} (id int, tenant_id uuid references public.tenants on delete restrict)${extra};`;

/**
 * Amended by AL-2675 (WP2b, second release; record D-18): the gate now also
 * fails a signed-in policy of a tenant table that admits a row without the
 * request's tenant (TENANT_CONDITION_MISSING), so the planted policy is the
 * tenant condition itself. Each case still plants exactly the one violation
 * it names, and the gate must name exactly that one. Amended again by the
 * council's R3 on that release (record D-18): a FOR ALL policy also writes,
 * and on a planted table signed-in users hold no write grant, where only a
 * plain deny may stand; so the planted policy reads only (FOR SELECT), and
 * is still the one policy that makes the table "with policy".
 */
const POLICY = (t: string) =>
  `create policy acc2253 on public.${t} for select using (tenant_id = (select authz.current_tenant_id()));`;

const CASES: [string, string, string[][]][] = [
  [
    "a tenant_id outside public with no key",
    "create schema acc2253_absent; create table acc2253_absent.child(tenant_id uuid)",
    [
      ["TENANT_KEY_MISSING", "child"],
      ["TENANT_SCHEMA_UNLISTED", "child"],
    ],
  ],
  [
    "a key cascading tenant updates",
    "create schema acc2253_update; create table acc2253_update.child(tenant_id uuid references public.tenants on delete restrict on update cascade)",
    [
      ["TENANT_SCHEMA_UNLISTED", "child"],
      ["TENANT_UPDATE_ACTION", "child"],
    ],
  ],
  [
    "a cascading key to tenants outside public",
    "create schema acc2253_keys; create table acc2253_keys.child (org uuid references public.tenants on delete cascade);",
    [["TENANT_DELETE_ACTION", "child"]],
  ],
  [
    "RLS_DISABLED (forced, with policy, not enabled)",
    `${TENANT("acc2253_off")} alter table public.acc2253_off force row level security; ${POLICY("acc2253_off")}`,
    [["RLS_DISABLED", "acc2253_off"]],
  ],
  [
    "FORCE_MISSING (enabled, with policy)",
    `${TENANT("acc2253_unforced")} alter table public.acc2253_unforced enable row level security; ${POLICY("acc2253_unforced")}`,
    [["FORCE_MISSING", "acc2253_unforced"]],
  ],
  [
    "NO_POLICY_UNLISTED (enabled, forced, no policy, not listed)",
    `${TENANT("acc2253_nopol")} alter table public.acc2253_nopol enable row level security, force row level security;`,
    [["NO_POLICY_UNLISTED", "acc2253_nopol"]],
  ],
  [
    "all three on a bare partitioned (relkind p) tenant table",
    "create table public.acc2253_part (tenant_id uuid references public.tenants on delete restrict) partition by list (tenant_id);",
    [
      ["FORCE_MISSING", "acc2253_part"],
      ["NO_POLICY_UNLISTED", "acc2253_part"],
      ["RLS_DISABLED", "acc2253_part"],
    ],
  ],
  [
    "only the unlisted schema fails among a plain table, dropped tenant_id and view",
    `create table public.acc2253_plain (id int); ${TENANT("acc2253_dropped")} alter table public.acc2253_dropped drop column tenant_id; create view public.acc2253_v as select null::uuid tenant_id; create schema acc2253_s; create table acc2253_s.t (tenant_id uuid references public.tenants on delete restrict); ${NOBYPASS} alter table public.acc2253_plain owner to acc2253_nobypass;`,
    [["TENANT_SCHEMA_UNLISTED", "t"]],
  ],
  [
    "stale exceptions: gained a policy, dropped, lost tenant_id (3) (D-18, AL-2671: and the dropped table's profile key, a reviewed same-tenant key exception, is stale too)",
    "create policy acc2253 on public.contribution_operation_prompt_settings using (false); drop table public.contribution_operation_user_preferences; alter table public.currency_rate_snapshots drop column tenant_id cascade;",
    [
      [
        "SAME_TENANT_KEY_EXCEPTION_STALE",
        "contribution_operation_user_preferences",
      ],
      ["STALE_HAS_POLICY", "contribution_operation_prompt_settings"],
      // AL-2674 (D09) dropped the backup table this probe used to drop.
      ["STALE_MISSING_TABLE", "contribution_operation_user_preferences"],
      ["STALE_NOT_TENANT", "currency_rate_snapshots"],
    ],
  ],
  [
    "OWNER_NO_BYPASS for a compliant tenant table owned by a non-bypass role (4)",
    `${NOBYPASS} ${TENANT("acc2253_owned")} alter table public.acc2253_owned enable row level security, force row level security; ${POLICY("acc2253_owned")} alter table public.acc2253_owned owner to acc2253_nobypass;`,
    [["OWNER_NO_BYPASS", "acc2253_owned"]],
  ],
  [
    "DEFINER_OWNER_NO_BYPASS in public/authz/document_cutover/private only; invoker exempt; tenant_guard-owned outside its schema fails; request-USAGE definers also report DEFINER_CALLER_CHECK_MISSING (4)",
    `${NOBYPASS} create schema acc2253_s; do $$ declare s text; begin
      foreach s in array array['public', 'authz', 'document_cutover', 'private', 'acc2253_s'] loop
        execute format('create function %I.acc2253_def_%s() returns int language sql security definer as ''select 1''', s, s);
        execute format('grant execute on function %I.acc2253_def_%s() to public', s, s);
        execute format('alter function %I.acc2253_def_%s() owner to acc2253_nobypass', s, s);
      end loop; end $$;
      create function public.acc2253_invoker() returns int language sql as 'select 1';
      grant execute on function public.acc2253_invoker() to public;
      alter function public.acc2253_invoker() owner to acc2253_nobypass;
      create function public.acc2253_guard() returns int language sql security definer as 'select 1';
      grant execute on function public.acc2253_guard() to public;
      alter function public.acc2253_guard() owner to tenant_guard;`,
    [
      ...["authz", "document_cutover", "private", "public"].flatMap((s) =>
        [
          "DEFINER_OWNER_NO_BYPASS",
          "DEFINER_SEARCH_PATH_UNSET",
          "DEFINER_PUBLIC_EXECUTE",
          "DEFINER_ANON_EXECUTE",
          ...(s === "authz" || s === "public"
            ? ["DEFINER_CALLER_CHECK_MISSING"]
            : []),
        ].map((code) => [code, `acc2253_def_${s}`]),
      ),
      ...[
        "DEFINER_CALLER_CHECK_MISSING",
        "DEFINER_OWNER_NO_BYPASS",
        "DEFINER_SEARCH_PATH_UNSET",
        "DEFINER_PUBLIC_EXECUTE",
        "DEFINER_ANON_EXECUTE",
        "GUARD_OWNED_OUTSIDE_SCHEMA",
      ].map((code) => [code, "acc2253_guard"]),
    ].sort(comparePairs),
  ],
  [
    "GRANT_TO_PUBLIC, GRANT_UNSAFE_PRIVILEGE and GRANT_WITHOUT_POLICY on tables in public",
    "grant select on public.tenants to public; grant truncate on public.funds to authenticated; grant select on public.donors to anon;",
    [
      ["GRANT_TO_PUBLIC", "tenants"],
      ["GRANT_UNSAFE_PRIVILEGE", "funds"],
      ["GRANT_WITHOUT_POLICY", "donors"],
      ["LOCKED_READ_COLUMN_GRANTED", "donors"],
    ],
  ],
  // Amended by AL-2675's fixcheck F4 (record D-18): the gate now reads a
  // policy addressed to anon alone too, and fails one on a tenant table that
  // admits a row without the request's tenant, so the planted anon policy is
  // the tenant condition itself. The case still plants only a grant that a
  // policy admits for that role and command, and expects nothing.
  [
    "nothing for a table grant that a policy admits for that role and command",
    `${TENANT("acc2253_read")} alter table public.acc2253_read enable row level security, force row level security;
     create policy acc2253 on public.acc2253_read for select to anon using (tenant_id = (select authz.current_tenant_id()));
     grant select on public.acc2253_read to anon;`,
    [],
  ],
];

// Runs in every migrate-job run: passes in the real step, fails without the URL.
test.runIf(IN_MIGRATE_JOB)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

/** Lead's ruling: the spec's tenant tables (public, relkind r/p, live tenant_id) and how many have policies, read from the replayed DB itself (not via the gate). */
async function catalogCounts() {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  await db.connect();

  const { rows } =
    await db.query(`select count(*)::int n, count(*) filter (where exists (select 1 from pg_policy p where p.polrelid = c.oid))::int pol
      from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname in ('public','authz','private','platform') and c.relkind in ('r', 'p')
      and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and a.attnum > 0 and not a.attisdropped)`);

  await db.end();

  return z.object({ n: z.number(), pol: z.number() }).parse(rows[0]);
}

const exceptionFile = z.looseObject({
  entries: z.array(z.looseObject({ table: z.string().optional() })),
});

const LISTED = exceptionFile.parse(JSON.parse(read(EXCEPTIONS))).entries.length;

describe.skipIf(!ADMIN_URL)(
  "#2253 tenant RLS catalog gate (real stack)",
  () => {
    it(`6: the clean catalog is green: every tenant table has a policy or is one of the ${LISTED} listed, 0 stale (D-18: AL-2671: LISTED read from the exceptions file)`, async () => {
      const r = run(shim(""));
      expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
      expect(r.failures).toEqual([]);
      const { n, pol } = await catalogCounts();
      expect(pol).toBeGreaterThan(0);
      expect(
        n,
        `${n} tenant tables = ${pol} with policies + ${LISTED} listed`,
      ).toBe(pol + LISTED);
    });

    it.each(CASES)("2-6: %s", (_name, sql, expected) => {
      const r = run(shim(sql));
      expect(r.ok, JSON.stringify(r)).toBe(expected.length === 0);
      expect(pairs(r)).toEqual(expected);
    });

    it.each<[string, string | null]>([
      ["a missing file", null],
      ["bad JSON", "{"],
      ["a duplicate table", "dup"],
      ["an entry without table", "notable"],
    ])("3: EXCEPTIONS_MALFORMED on %s", (_name, variant) => {
      const doc = exceptionFile.parse(JSON.parse(read(EXCEPTIONS)));

      if (variant === "dup") {
        assert.ok(doc.entries[0]);
        doc.entries.push(doc.entries[0]);
      }

      if (variant === "notable") {
        doc.entries.push({ outcome: "deny_by_default", reason: "x" });
      }

      const text =
        variant === null || variant === "{" ? variant : JSON.stringify(doc);

      const root = tempRepo(
        [CATALOG],
        text === null ? {} : { [EXCEPTIONS]: text },
      );

      const r = run("psql", root);
      expect(r.ok).not.toBe(true);
      expect(JSON.stringify(r)).toContain("EXCEPTIONS_MALFORMED");
    });

    function verifier(drift: string) {
      const log = path.join(dir, `log-${shims + 1}`);
      const emptyProbe = EMPTY_TARGET_PROBE.split("\n")[0];

      const body = `case " $* " in *" -f "*) exit 0;; *" -c "*) ;; *) cat >/dev/null; exit 0;; esac
case "$*" in *"${emptyProbe}"*) echo f; exit 0;; esac
case "$*" in *"${MARKER}"*) echo gate >> ${log};; *) echo census >> ${log}; exec psql "$@";; esac`;

      const psql = shim(drift, body);

      const r = spawnSync(process.execPath, [VERIFIER], {
        encoding: "utf-8",
        env: { ...process.env, DATABASE_URL: ADMIN_URL, PSQL_BIN: psql },
      });

      return {
        status: r.status,
        out: `${r.stdout}\n${r.stderr}`,
        calls: read(log).trim().split("\n"),
      };
    }

    it("1, 6: supabase-migrations.mjs runs the gate once, after the census, then prints a counts line and the success line", async () => {
      const { n, pol } = await catalogCounts();
      const r = verifier("");
      expect(r.status, r.out).toBe(0);
      expect(r.calls[0]).toBe("census");
      expect(r.calls.filter((c) => c === "gate")).toHaveLength(1);
      const lines = r.out.split("\n");

      const done = lines.findIndex((l) =>
        /Verified \d+ forward Supabase migrations/.test(l),
      );

      expect(done).toBeGreaterThan(0);
      const word = (k: number) => new RegExp(`(?<![\\d.])${k}(?![\\d.])`);
      expect(
        lines
          .slice(0, done)
          .some((l) => [n, pol, LISTED].every((k) => word(k).test(l))),
        `gate summary line with the counts ${n} / ${pol} / ${LISTED}`,
      ).toBe(true);
    });

    it("1, 2: an unforced tenant table makes the verifier exit non-zero, name it, and skip the success line", () => {
      const r = verifier(
        "alter table public.donors no force row level security;",
      );

      expect(r.status).not.toBe(0);
      expect(r.calls).toContain("gate");
      expect(r.out).toContain("donors");
      expect(r.out).toContain("FORCE_MISSING");
      expect(r.out).not.toContain("forward Supabase migrations");
    });
  },
);

const DEFINER_CALLER_EXCEPTIONS_PATH =
  "docs/security/definer-caller-check-exceptions.json";

const jsonFile = (file: string) =>
  z.json().parse(JSON.parse(readFileSync(file, "utf-8")));

describe.skipIf(!ADMIN_URL)(
  "AL-2671 definer caller-resolution and storage bucket tenant-binding gate proofs (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const psqlBin = process.env.PSQL_BIN?.trim() || "psql";

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function judgeRolledBack(
      mutationSql: string,
      exceptions: unknown = jsonFile(TENANT_RLS_EXCEPTIONS_PATH),
    ) {
      await db.query("BEGIN");

      try {
        await db.query(mutationSql);

        const queryResult: unknown = await queryTenantRlsCatalog(db, {
          rowMode: "array",
        });

        const { rows } = z
          .object({ rows: z.tuple([z.tuple([z.string()])]) })
          .parse(queryResult);

        const snapshot: unknown = JSON.parse(rows[0][0]);

        return z
          .looseObject({ ok: z.boolean(), failures: z.array(failure) })
          .parse(
            evaluateTenantRlsCatalog(
              snapshot,
              exceptions,
              jsonFile(ANON_DEFINER_ALLOWLIST_PATH),
              jsonFile(TENANT_POLICY_EXCEPTIONS_PATH),
              undefined,
              undefined,
              undefined,
              undefined,
              jsonFile(SESSION_CLAIM_REVIEW_PATH),
              AUTHENTICATED_DEFINERS,
              undefined,
              jsonFile(DEFINER_CALLER_EXCEPTIONS_PATH),
            ),
          );
      } finally {
        await db.query("ROLLBACK");
      }
    }

    const fixture =
      "create table authz.gate_fixture(tenant_id uuid references public.tenants on delete restrict);";

    const secured = `${fixture} alter table authz.gate_fixture enable row level security, force row level security;`;

    const policy =
      "create policy closed on authz.gate_fixture for select using (false);";

    const collection = `set local role cms_owner;
      create table cms.gate_collection(id serial primary key, tenant text);
      reset role;`;

    it.each([
      [
        "FORCE_MISSING",
        "authz.memberships",
        "alter table authz.memberships no force row level security",
      ],
      [
        "RLS_DISABLED",
        "authz.gate_fixture",
        `${fixture} alter table authz.gate_fixture force row level security; ${policy}`,
      ],
      [
        "FORCE_MISSING",
        "authz.gate_fixture",
        `${fixture} alter table authz.gate_fixture enable row level security; ${policy}`,
      ],
      ["NO_POLICY_UNLISTED", "authz.gate_fixture", secured],
      [
        "OWNER_NO_BYPASS",
        "authz.gate_fixture",
        `${secured} ${policy} create role al2266_limited nosuperuser nobypassrls; alter table authz.gate_fixture owner to al2266_limited`,
      ],
      [
        "RLS_DISABLED",
        "private.donor_giving",
        "alter table private.donor_giving disable row level security",
      ],
      [
        "NO_POLICY_UNLISTED",
        "private.gate_fixture",
        secured.replaceAll("authz.", "private."),
      ],
      [
        "TENANT_SCHEMA_UNLISTED",
        "new2266.gate_fixture",
        `create schema new2266; ${secured.replaceAll("authz.", "new2266.")}`,
      ],
      [
        "PARENT_SCOPED_POLICY_NOT_PINNED",
        "private.child",
        `create table authz.parent(org uuid references public.tenants on delete restrict, id int primary key);
        create table private.child(parent_id int references authz.parent); create policy extra on private.child for select to authenticated using (false)`,
      ],
      [
        "CMS_GRANT",
        "cms.gate_collection",
        `${collection} grant select on cms.gate_collection to authenticated`,
      ],
      [
        "CMS_TENANT_MISSING",
        "cms.orphans_rels",
        "set local role cms_owner; create table cms.orphans_rels(parent_id int); reset role",
      ],
      [
        "TENANT_SCHEMA_UNLISTED",
        "tenant_guard.gate_fixture",
        secured.replaceAll("authz.", "tenant_guard."),
      ],
      [
        "TENANT_CONDITION_MISSING",
        "authz.memberships",
        "create policy extra on authz.memberships for select to authenticated using (true)",
      ],
      [
        "GRANT_TO_PUBLIC",
        "authz.memberships",
        "grant select on authz.memberships to public",
      ],
      [
        "GRANT_ON_VIEW",
        "authz.exposed",
        "create view authz.exposed as select id from authz.memberships; grant select on authz.exposed to authenticated",
      ],
      [
        "TENANT_TABLE_PUBLISHED",
        "authz.memberships",
        "create publication al2266 for table authz.memberships",
      ],
      [
        "TABLE_NAME_AMBIGUOUS",
        "public.disguised",
        'create table public."public.disguised"(id int)',
      ],
    ])("AL-2266 reports %s for %s", async (code, table, sql) => {
      const result = await judgeRolledBack(sql);

      expect(result.ok).toBe(false);
      expect(
        result.failures.map(({ code: reason, table: name }) => [reason, name]),
      ).toEqual([[code, table]]);
    });

    it("AL-2266 rejects both unadmitted membership column grants", async () => {
      const result = await judgeRolledBack(
        "grant update (is_tenant_admin, role) on authz.memberships to authenticated",
      );

      expect(result.failures).toHaveLength(2);

      for (const column of ["is_tenant_admin", "role"]) {
        const rejected = result.failures.find((item) =>
          String(item.detail).includes(`on column ${column}`),
        );

        expect(rejected).toMatchObject({
          code: "GRANT_WITHOUT_POLICY",
          table: "authz.memberships",
        });
      }
    });

    const cmsFacts = async () => {
      const result = await db.query(`select (${CMS_CATALOG_SQL}) as facts`);

      return z
        .array(failure)
        .parse(
          evaluateCmsCatalog(
            z.object({ facts: z.array(z.json()) }).parse(result.rows[0]).facts,
          ),
        );
    };

    it.each([
      ["cms", "grant usage on schema cms to tenant_guard"],
      [
        "cms.gate_collection_id_seq",
        "grant usage on sequence cms.gate_collection_id_seq to public",
      ],
      [
        "cms.gate_collection.tenant",
        "grant select(tenant) on cms.gate_collection to service_role",
      ],
      ["cms_runtime", "grant cms_runtime to authenticated"],
      ["pg_read_all_data", "grant pg_read_all_data to cms_runtime"],
      ["service_role", "grant service_role to cms_runtime"],
      ["service_role", "grant service_role to cms_owner"],
    ])("AL-2266 detects a grant on %s", async (table, sql) => {
      await tx(db, async () => {
        await db.query(collection + sql);
        await expect(cmsFacts()).resolves.toEqual([
          expect.objectContaining({ code: "CMS_GRANT", table }),
        ]);
      });
    });

    it("AL-2266 admits the installed, owner-only receipt cleanup trigger", async () => {
      await expect(cmsFacts()).resolves.toEqual([]);
    });

    it.each([
      "alter function cms.prune_save_receipts() owner to postgres",
      "alter function cms.prune_save_receipts() reset search_path",
      "alter function cms.prune_save_receipts() security invoker",
      "alter function cms.prune_save_receipts() stable",
      "grant execute on function cms.prune_save_receipts() to cms_runtime",
      "grant execute on function cms.prune_save_receipts() to public",
      "grant update on cms.save_receipts to cms_runtime",
      "grant update (saved_at) on cms.save_receipts to cms_runtime",
      "revoke delete on cms.save_receipts from cms_runtime",
      "alter table cms.save_receipts disable trigger prune_save_receipts",
      "drop trigger prune_save_receipts on cms.save_receipts",
      "create trigger second_use after insert on cms.gate_collection for each row execute function cms.prune_save_receipts()",
      "create or replace trigger prune_save_receipts before insert on cms.save_receipts for each row execute function cms.prune_save_receipts()",
      `create or replace function cms.prune_save_receipts() returns trigger
       language plpgsql security definer set search_path = ''
       as 'begin return null; end;'`,
    ])(
      "AL-2266 refuses drift in the receipt cleanup trigger (%s)",
      async (sql) => {
        await tx(db, async () => {
          await db.query(collection + sql);
          await expect(cmsFacts()).resolves.toContainEqual(
            expect.objectContaining({
              code: "CMS_DEFINER",
              table: "cms.prune_save_receipts()",
            }),
          );
        });
      },
    );

    it("AL-2266 rejects CMS security definers", async () => {
      await tx(db, async () => {
        await db.query(
          "set local role cms_owner; create function cms.extra() returns integer language sql security definer as 'select 1'",
        );
        await expect(cmsFacts()).resolves.toEqual([
          expect.objectContaining({
            code: "CMS_DEFINER",
            table: "cms.extra()",
          }),
        ]);
      });
    });

    it("AL-2266 follows required parent keys through two levels and rejects a broken link", async () => {
      await tx(db, async () => {
        await db.query(`${collection} set local role cms_owner;
          create table cms.items(id int primary key, _parent_id int not null references cms.gate_collection(id));
          create table cms.items_rels(parent_id int not null references cms.items(id))`);
        await expect(cmsFacts()).resolves.toEqual([]);
        await db.query(
          "alter table cms.items alter column _parent_id drop not null",
        );
        await expect(cmsFacts()).resolves.toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              code: "CMS_TENANT_MISSING",
              table: "cms.items",
            }),
            expect.objectContaining({
              code: "CMS_TENANT_MISSING",
              table: "cms.items_rels",
            }),
          ]),
        );
      });
    });

    it("AL-2266 refuses an unnecessary schema-qualified exception", async () => {
      const doc = exceptionFile.parse(jsonFile(TENANT_RLS_EXCEPTIONS_PATH));

      doc.entries.push({ table: "authz.memberships" });
      const result = await judgeRolledBack("select 1", doc);

      expect(result.failures).toEqual([
        expect.objectContaining({
          code: "STALE_HAS_POLICY",
          table: "authz.memberships",
        }),
      ]);
    });

    it("passes the clean migrated catalog, catches public.support_member_names stripped of its caller check inside a rolled-back transaction, and passes again once undone", async () => {
      const before = runTenantRlsCatalogGate({
        databaseUrl: ADMIN_URL,
        psqlBin,
        authenticatedDefiners: AUTHENTICATED_DEFINERS,
        appliedThrough: undefined,
      });

      expect(before.ok, JSON.stringify(before.failures)).toBe(true);
      expect(before.failures).toEqual([]);

      const stripped = await judgeRolledBack(`
        CREATE OR REPLACE FUNCTION public.support_member_names(p_tenant_id uuid, p_profile_ids uuid[])
        RETURNS TABLE(profile_id uuid, first_name text, last_name text)
        LANGUAGE plpgsql
        STABLE
        SECURITY DEFINER
        SET search_path TO ''
        AS $fn$
        BEGIN
          RETURN QUERY
            SELECT p.id, p.first_name, p.last_name
              FROM public.profiles AS p
             WHERE p.id = ANY (p_profile_ids);
        END;
        $fn$;
      `);

      expect(stripped.ok).toBe(false);
      expect(
        stripped.failures.filter(
          (f) => f.code === "DEFINER_CALLER_CHECK_MISSING",
        ),
      ).toEqual([
        expect.objectContaining({
          code: "DEFINER_CALLER_CHECK_MISSING",
          function:
            "public.support_member_names(p_tenant_id uuid, p_profile_ids uuid[])",
        }),
      ]);

      const after = runTenantRlsCatalogGate({
        databaseUrl: ADMIN_URL,
        psqlBin,
        authenticatedDefiners: AUTHENTICATED_DEFINERS,
        appliedThrough: undefined,
      });

      expect(after.ok, JSON.stringify(after.failures)).toBe(true);
      expect(after.failures).toEqual([]);
    });

    it("catches an unscoped storage.objects gift-files policy inside a rolled-back transaction by policy name and passes again once undone", async () => {
      const unscoped = await judgeRolledBack(`
        CREATE POLICY probe_gift_files_read
          ON storage.objects
          FOR SELECT
          TO authenticated
          USING (bucket_id = 'gift-files');
      `);

      expect(unscoped.ok).toBe(false);

      const policyName: unknown = expect.stringContaining(
        'policy "probe_gift_files_read"',
      );

      expect(
        unscoped.failures.filter((f) => f.code === "STORAGE_POLICY_UNSCOPED"),
      ).toEqual([
        expect.objectContaining({
          code: "STORAGE_POLICY_UNSCOPED",
          table: "storage.objects",
          detail: policyName,
        }),
      ]);

      const after = runTenantRlsCatalogGate({
        databaseUrl: ADMIN_URL,
        psqlBin,
        authenticatedDefiners: AUTHENTICATED_DEFINERS,
        appliedThrough: undefined,
      });

      expect(after.ok, JSON.stringify(after.failures)).toBe(true);
      expect(after.failures).toEqual([]);
    });
  },
);
