/**
 * AL-2674 real-stack acceptance for the catalog gate's new assertions (plan
 * 5.4; WP1 acceptance "the catalog gate's new assertions hold on the migrated
 * database and fail on a planted violation"). The clean run goes through the
 * gate's own runner (psql). Each planted violation is created inside a
 * transaction on this suite's connection, the gate's catalog query runs in
 * that same transaction, the result is judged by the gate's evaluator against
 * the repository's lists, and the transaction is rolled back.
 *
 * Council round 1 (A1 to A5) added the rules that the guard owner owns
 * nothing outside its schema and postgres owns every platform definer; that a
 * function elsewhere calling into a command schema is an invoker wrapper with
 * a fixed path, closed to PUBLIC and anon, and open to signed-in users only
 * around their own lanes; that a fixed path is empty in the command schemas
 * and never names "$user"; that each lane's check is a real first step; and
 * that no table grant in public goes unadmitted. Each has a plant below.
 *
 * Runs against TENANT_GUARD_IT_ADMIN_DATABASE_URL (see ./harness.ts).
 */
import {
  readInteger,
  readRow,
  readStrings,
  readText,
} from "../../../fixtures/pg-results";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import {
  ANON_DEFINER_ALLOWLIST_PATH,
  TENANT_POLICY_EXCEPTIONS_PATH,
  SESSION_CLAIM_REVIEW_PATH,
  TENANT_RLS_EXCEPTIONS_PATH,
  evaluateTenantRlsCatalog,
  queryTenantRlsCatalog,
  runTenantRlsCatalogGate,
  stripComments,
} from "../../../../scripts/verify/tenant-rls-catalog.mjs";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

function allowlistEntries(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.entries)) {
    throw new TypeError("Expected allowlist entries");
  }

  const entries: unknown[] = value.entries;

  return entries;
}

function json(file: string) {
  const value: unknown = JSON.parse(readFileSync(file, "utf-8"));

  if (!isRecord(value)) {
    throw new TypeError("Expected a catalog policy document");
  }

  return value;
}

function catalogSnapshot(result: unknown) {
  if (!isRecord(result) || !Array.isArray(result.rows)) {
    throw new TypeError("Expected a catalog result");
  }

  const row = readRow(result.rows[0]);

  return readRow(JSON.parse(readText(Object.values(row)[0])));
}

const catalogFailures = z.array(
  z.looseObject({
    code: z.string(),
    table: z.string().nullish(),
    function: z.string().nullish(),
  }),
);

/** Every function this suite plants is named acc2674_*. */
const planted = (failures: z.infer<typeof catalogFailures>) =>
  failures
    .flatMap((f) =>
      String(f.function ?? f.table).includes("acc2674_")
        ? [`${f.code} ${f.function ?? f.table}`]
        : [],
    )
    .sort();

const DEF = (schema: string, name: string, extra = "set search_path = ''") =>
  `create function ${schema}.${name}() returns int language sql security definer ${extra} as 'select 1';`;

const REVOKE = (fn: string) =>
  `revoke all on function ${fn} from public, anon, authenticated, service_role;`;

/** A tenant_guard human entry point with the given PL/pgSQL block, owned by the guard. */
const HUMAN_BLOCK = (name: string, block: string) =>
  `create function tenant_guard.${name}(p_tenant_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$ ${block} $$;
   ${REVOKE(`tenant_guard.${name}(uuid)`)}
   grant create on schema tenant_guard to tenant_guard;
   alter function tenant_guard.${name}(uuid) owner to tenant_guard;
   revoke create on schema tenant_guard from tenant_guard;`;

const HUMAN = (name: string, body: string) =>
  HUMAN_BLOCK(name, `begin ${body} return '{}'::jsonb; end`);

const PREAMBLE = "perform tenant_guard.begin_human_command(p_tenant_id);";

const CASES: [string, string, string[], unknown?][] = [
  [
    "a definer without a fixed search path, in public, tenant_guard and platform",
    ["public", "tenant_guard", "platform"]
      .map(
        (s) =>
          `${DEF(s, `acc2674_nosp_${s}`, "")} ${REVOKE(`${s}.acc2674_nosp_${s}()`)}`,
      )
      .join(" "),
    [
      "DEFINER_SEARCH_PATH_UNSET platform.acc2674_nosp_platform()",
      "DEFINER_SEARCH_PATH_UNSET public.acc2674_nosp_public()",
      "DEFINER_SEARCH_PATH_UNSET tenant_guard.acc2674_nosp_tenant_guard()",
    ],
  ],
  [
    "a definer granted to PUBLIC",
    `${DEF("public", "acc2674_public")} grant execute on function public.acc2674_public() to public;`,
    [
      "DEFINER_ANON_EXECUTE public.acc2674_public()",
      "DEFINER_PUBLIC_EXECUTE public.acc2674_public()",
    ],
  ],
  [
    "the hygiene fix undone: PUBLIC EXECUTE on handle_new_user again",
    "grant execute on function public.handle_new_user() to public;",
    [],
  ],
  [
    "a definer granted to anon by name and not allowlisted",
    `${DEF("public", "acc2674_anon")} ${REVOKE("public.acc2674_anon()")} grant execute on function public.acc2674_anon() to anon;`,
    ["DEFINER_ANON_EXECUTE public.acc2674_anon()"],
  ],
  [
    "a platform definer owned by a role that does not bypass RLS",
    `create role acc2674_nobypass nosuperuser nobypassrls; ${DEF("platform", "acc2674_owner")} ${REVOKE("platform.acc2674_owner()")} alter function platform.acc2674_owner() owner to acc2674_nobypass;`,
    [
      "DEFINER_OWNER_NO_BYPASS platform.acc2674_owner()",
      "PLATFORM_DEFINER_OWNER platform.acc2674_owner()",
    ],
  ],
  // Council round 1, A1: the guard owner is exempt only in its own schema,
  // and postgres owns every platform definer.
  [
    "the council's case: a guard-owned definer in public, granted to signed-in users, that enters any tenant",
    `create function public.acc2674_as_guard(p_tenant_id uuid) returns void language plpgsql security definer set search_path = '' as $$ begin perform tenant_guard.enter(p_tenant_id); end $$;
     ${REVOKE("public.acc2674_as_guard(uuid)")} grant execute on function public.acc2674_as_guard(uuid) to authenticated;
     alter function public.acc2674_as_guard(uuid) owner to tenant_guard;`,
    [
      "DEFINER_OWNER_NO_BYPASS public.acc2674_as_guard(p_tenant_id uuid)",
      "GUARD_OWNED_OUTSIDE_SCHEMA public.acc2674_as_guard(p_tenant_id uuid)",
      "WRAPPER_DEFINER public.acc2674_as_guard(p_tenant_id uuid)",
      "WRAPPER_GRANTS_WORKER public.acc2674_as_guard(p_tenant_id uuid)",
    ],
  ],
  [
    "a guard-owned invoker function in private",
    `create function private.acc2674_guard_helper() returns int language sql set search_path = '' as 'select 1';
     ${REVOKE("private.acc2674_guard_helper()")} alter function private.acc2674_guard_helper() owner to tenant_guard;`,
    ["GUARD_OWNED_OUTSIDE_SCHEMA private.acc2674_guard_helper()"],
  ],
  [
    "a platform definer owned by a role that bypasses RLS but is not postgres",
    `create role acc2674_bypass nosuperuser bypassrls; ${DEF("platform", "acc2674_bypass_owner")} ${REVOKE("platform.acc2674_bypass_owner()")} alter function platform.acc2674_bypass_owner() owner to acc2674_bypass;`,
    ["PLATFORM_DEFINER_OWNER platform.acc2674_bypass_owner()"],
  ],
  // A2: wrappers of the command lanes.
  [
    "the council's case: a postgres-owned definer wrapper that hands the workflow claim to signed-in users",
    `create function public.acc2674_claim(p_tenant_id uuid) returns jsonb language sql security definer set search_path = '' as $$ select tenant_guard.acquire_workflow_work_claim(p_tenant_id, 'x', 'y', 'z', 60) $$;
     ${REVOKE("public.acc2674_claim(uuid)")} grant execute on function public.acc2674_claim(uuid) to authenticated;`,
    [
      "WRAPPER_DEFINER public.acc2674_claim(p_tenant_id uuid)",
      "WRAPPER_GRANTS_WORKER public.acc2674_claim(p_tenant_id uuid)",
    ],
  ],
  [
    "an invoker wrapper with no search path, granted to PUBLIC, around the health function",
    "create function public.acc2674_health() returns jsonb language sql as 'select platform.health()'; grant execute on function public.acc2674_health() to public;",
    [
      "WRAPPER_GRANTS_WORKER public.acc2674_health()",
      "WRAPPER_PUBLIC_EXECUTE public.acc2674_health()",
      "WRAPPER_SEARCH_PATH public.acc2674_health()",
    ],
  ],
  // A3: a fixed search path means empty in the command schemas and never "$user".
  [
    'a definer whose search path names "$user", and command-schema definers with a non-empty path',
    `${DEF("public", "acc2674_user_path", `set search_path = "$user", public`)} ${REVOKE("public.acc2674_user_path()")}
     ${DEF("platform", "acc2674_public_path", "set search_path = public")} ${REVOKE("platform.acc2674_public_path()")}`,
    [
      "DEFINER_SEARCH_PATH_UNSAFE platform.acc2674_public_path()",
      "DEFINER_SEARCH_PATH_UNSAFE public.acc2674_user_path()",
    ],
  ],
  // A4: the preamble must be the real first step.
  [
    "a human entry point whose EXCEPTION clause swallows the preamble's refusal",
    `${HUMAN_BLOCK("acc2674_swallow", `begin ${PREAMBLE} return '{}'::jsonb; exception when others then return null; end`)} grant execute on function tenant_guard.acc2674_swallow(uuid) to authenticated;`,
    [
      "COMMAND_HUMAN_NO_PREAMBLE tenant_guard.acc2674_swallow(p_tenant_id uuid)",
    ],
  ],
  [
    "a human entry point whose preamble is only a comment",
    `${HUMAN("acc2674_comment", "-- perform tenant_guard.begin_human_command(p_tenant_id);\n")} grant execute on function tenant_guard.acc2674_comment(uuid) to authenticated;`,
    [
      "COMMAND_HUMAN_NO_PREAMBLE tenant_guard.acc2674_comment(p_tenant_id uuid)",
    ],
  ],
  [
    "a platform command whose operator check sits in a body with an EXCEPTION clause",
    `create function platform.acc2674_swallow(p uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
       begin perform platform.require_operator(); return '{}'::jsonb; exception when others then return null; end $$;
     ${REVOKE("platform.acc2674_swallow(uuid)")} grant execute on function platform.acc2674_swallow(uuid) to authenticated;`,
    ["PLATFORM_COMMAND_NO_OPERATOR_CHECK platform.acc2674_swallow(p uuid)"],
  ],
  // A5: table grants in public.
  [
    "a table in public granted to PUBLIC, granted TRUNCATE, and readable by anon with no policy",
    `create table public.acc2674_t (id int);
     grant select on public.acc2674_t to public;
     grant truncate on public.acc2674_t to authenticated;
     grant select on public.acc2674_t to anon;`,
    [
      "GRANT_TO_PUBLIC acc2674_t",
      "GRANT_UNSAFE_PRIVILEGE acc2674_t",
      "GRANT_WITHOUT_POLICY acc2674_t",
    ],
  ],
  [
    "a human entry point the service key may also execute",
    `${HUMAN("acc2674_mixed", PREAMBLE)} grant execute on function tenant_guard.acc2674_mixed(uuid) to authenticated, service_role;`,
    ["COMMAND_LANE_MIXED tenant_guard.acc2674_mixed(p_tenant_id uuid)"],
  ],
  [
    "a tenant_guard function signed-in users may execute without the preamble",
    `${HUMAN("acc2674_nopre", "")} grant execute on function tenant_guard.acc2674_nopre(uuid) to authenticated;`,
    ["COMMAND_HUMAN_NO_PREAMBLE tenant_guard.acc2674_nopre(p_tenant_id uuid)"],
  ],
  [
    "a platform function signed-in users may execute without the operator check",
    `create function platform.acc2674_cmd(p uuid) returns jsonb language plpgsql security definer set search_path = '' as $$ begin return '{}'::jsonb; end $$;
     ${REVOKE("platform.acc2674_cmd(uuid)")} grant execute on function platform.acc2674_cmd(uuid) to authenticated;`,
    ["PLATFORM_COMMAND_NO_OPERATOR_CHECK platform.acc2674_cmd(p uuid)"],
  ],
  [
    "an invoker helper in tenant_guard granted to PUBLIC",
    "create function tenant_guard.acc2674_helper() returns int language sql set search_path = '' as 'select 1'; grant execute on function tenant_guard.acc2674_helper() to public;",
    // PUBLIC reaches both lanes, so the lane rules fire as well.
    [
      "COMMAND_HUMAN_NO_PREAMBLE tenant_guard.acc2674_helper()",
      "COMMAND_LANE_MIXED tenant_guard.acc2674_helper()",
      "COMMAND_PUBLIC_EXECUTE tenant_guard.acc2674_helper()",
    ],
  ],
  [
    "an allowlisted anon read function that is volatile",
    `${DEF("public", "acc2674_read")} ${REVOKE("public.acc2674_read()")} grant execute on function public.acc2674_read() to anon;`,
    ["ANON_ALLOWLISTED_UNSAFE public.acc2674_read()"],
    { entries: [{ function: "public.acc2674_read()", reason: "fixture" }] },
  ],
  // Council round 2, A3: SQL-standard bodies, a command schema on the search
  // path, a preamble that never runs, and grants on views and columns.
  [
    "a definer with a SQL-standard body (BEGIN ATOMIC, and RETURN) that hands the workflow claim to signed-in users",
    `create function public.acc2674_atomic(p_tenant_id uuid) returns jsonb language sql security definer set search_path = ''
       begin atomic select tenant_guard.acquire_workflow_work_claim(p_tenant_id, 'x', 'y', 'z', 60); end;
     ${REVOKE("public.acc2674_atomic(uuid)")} grant execute on function public.acc2674_atomic(uuid) to authenticated;
     create function public.acc2674_return(p_tenant_id uuid) returns jsonb language sql security definer set search_path = ''
       return tenant_guard.acquire_workflow_work_claim(p_tenant_id, 'x', 'y', 'z', 60);
     ${REVOKE("public.acc2674_return(uuid)")} grant execute on function public.acc2674_return(uuid) to authenticated;`,
    [
      "WRAPPER_DEFINER public.acc2674_atomic(p_tenant_id uuid)",
      "WRAPPER_DEFINER public.acc2674_return(p_tenant_id uuid)",
      "WRAPPER_GRANTS_WORKER public.acc2674_atomic(p_tenant_id uuid)",
      "WRAPPER_GRANTS_WORKER public.acc2674_return(p_tenant_id uuid)",
    ],
  ],
  [
    "a definer in public with SET search_path = tenant_guard that calls the worker unqualified (D-18, AL-2910 fix round H2: every application definer needs search_path '' since 20270142010000, so the path is also unsafe)",
    `create function public.acc2674_path(p_tenant_id uuid) returns jsonb language plpgsql security definer set search_path = tenant_guard
       as $$ begin return acquire_workflow_work_claim(p_tenant_id, 'x', 'y', 'z', 60); end $$;
     ${REVOKE("public.acc2674_path(uuid)")} grant execute on function public.acc2674_path(uuid) to authenticated;`,
    [
      "COMMAND_SCHEMA_ON_SEARCH_PATH public.acc2674_path(p_tenant_id uuid)",
      "DEFINER_SEARCH_PATH_UNSAFE public.acc2674_path(p_tenant_id uuid)",
    ],
  ],
  [
    "a human entry point whose preamble is PERFORM ... WHERE false",
    `${HUMAN("acc2674_where_false", "perform tenant_guard.begin_human_command(p_tenant_id) where false;")} grant execute on function tenant_guard.acc2674_where_false(uuid) to authenticated;`,
    [
      "COMMAND_HUMAN_NO_PREAMBLE tenant_guard.acc2674_where_false(p_tenant_id uuid)",
    ],
  ],
  [
    "a view in public readable by signed-in users, and a column grant on a table no policy admits",
    `create view public.acc2674_view as select 1 as x;
     grant select on public.acc2674_view to authenticated;
     create table public.acc2674_cols (id int, note text);
     grant select (id) on public.acc2674_cols to anon;`,
    ["GRANT_ON_VIEW acc2674_view", "GRANT_WITHOUT_POLICY acc2674_cols"],
  ],
  // Council round 3, lens 1 I2: three defeats of the scanner that are cheap
  // to close. Each passes the gate of round 2.
  [
    "(b) a definer that hands the workflow claim to signed-in users through dynamic SQL no call parses",
    `create function public.acc2674_dynamic(p_tenant_id uuid) returns jsonb language plpgsql security definer set search_path = ''
       as $$ declare r jsonb; begin execute 'select tenant_guard.' || 'acquire_workflow_work_claim($1, ''x'', ''y'', ''z'', 60)' into r using p_tenant_id; return r; end $$;
     ${REVOKE("public.acc2674_dynamic(uuid)")} grant execute on function public.acc2674_dynamic(uuid) to authenticated;`,
    ["WRAPPER_DEFINER public.acc2674_dynamic(p_tenant_id uuid)"],
  ],
  [
    "(c) a definer whose call has a comment between the schema and its dot",
    `create function public.acc2674_comment_dot(p_tenant_id uuid) returns jsonb language sql security definer set search_path = ''
       as $$ select tenant_guard/**/.acquire_workflow_work_claim(p_tenant_id, 'x', 'y', 'z', 60) $$;
     ${REVOKE("public.acc2674_comment_dot(uuid)")} grant execute on function public.acc2674_comment_dot(uuid) to authenticated;`,
    [
      "WRAPPER_DEFINER public.acc2674_comment_dot(p_tenant_id uuid)",
      "WRAPPER_GRANTS_WORKER public.acc2674_comment_dot(p_tenant_id uuid)",
    ],
  ],
  [
    '(e) a human entry point whose outer EXCEPTION section a quoted "end" hides',
    `${HUMAN_BLOCK(
      "acc2674_quoted_end",
      `declare "end" int := 0; begin ${PREAMBLE} "end" := 1; return '{}'::jsonb; exception when others then return '{}'::jsonb; end`,
    )} grant execute on function tenant_guard.acc2674_quoted_end(uuid) to authenticated;`,
    [
      "COMMAND_HUMAN_NO_PREAMBLE tenant_guard.acc2674_quoted_end(p_tenant_id uuid)",
    ],
  ],
  // A function that names a command schema only in a comment is not a
  // wrapper: the pre-filter's comments are ignored.
  [
    "a definer that names a command function only in its comment, beside one (c) above",
    `create function public.acc2674_comment_only() returns int language plpgsql security definer set search_path = ''
       as $$ begin -- tenant_guard.acquire_workflow_work_claim(...) is not called here
       return 1; end $$;
     ${REVOKE("public.acc2674_comment_only()")}
     create function public.acc2674_comment_dot(p_tenant_id uuid) returns jsonb language sql security definer set search_path = ''
       as $$ select tenant_guard/**/.acquire_workflow_work_claim(p_tenant_id, 'x', 'y', 'z', 60) $$;
     ${REVOKE("public.acc2674_comment_dot(uuid)")}`,
    ["WRAPPER_DEFINER public.acc2674_comment_dot(p_tenant_id uuid)"],
  ],
  // AL-2674 A9 (plan 15.2): the guard holds nothing on auth, so nothing in a
  // command schema may name it.
  [
    "a guard helper that reads the caller through auth.uid(), and a platform check that reads auth.jwt()",
    `create function tenant_guard.acc2674_auth_caller() returns uuid language sql stable set search_path = ''
       as $$ select auth.uid() $$;
     revoke all on function tenant_guard.acc2674_auth_caller() from public, anon, authenticated, service_role;
     create function platform.acc2674_auth_claims() returns jsonb language sql stable set search_path = ''
       begin atomic select auth.jwt(); end;
     revoke all on function platform.acc2674_auth_claims() from public, anon, authenticated, service_role;`,
    [
      "COMMAND_READS_AUTH platform.acc2674_auth_claims()",
      "COMMAND_READS_AUTH tenant_guard.acc2674_auth_caller()",
    ],
  ],
  [
    "an allowlist entry for a function that does not exist",
    "",
    ["ANON_ALLOWLIST_STALE public.acc2674_gone()"],
    { entries: [{ function: "public.acc2674_gone()", reason: "fixture" }] },
  ],
];

describe.skipIf(!ADMIN_URL)("AL-2674 catalog gate (real stack)", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  /** The gate's verdict on the catalog with `sql` applied, in a rolled-back transaction. */
  async function judge(
    sql: string,
    allowlist = json(ANON_DEFINER_ALLOWLIST_PATH),
  ) {
    await db.query("begin");

    try {
      if (sql) {
        await db.query(sql);
      }

      const snapshot = catalogSnapshot(await queryTenantRlsCatalog(db));

      // Amended by AL-2675 (WP2b, second release; record D-18): the gate
      // reads a fourth list, the reviewed policy exceptions, as its runner
      // does, so each case still sees exactly the violations it plants.
      return evaluateTenantRlsCatalog(
        snapshot,
        json(TENANT_RLS_EXCEPTIONS_PATH),
        allowlist,
        json(TENANT_POLICY_EXCEPTIONS_PATH),
        undefined,
        undefined,
        undefined,
        undefined,
        json(SESSION_CLAIM_REVIEW_PATH),
      );
    } finally {
      await db.query("rollback");
    }
  }

  // Amended by council round 2 (A4; plan 7.1): the counts were pinned to WP1's
  // inventory (one human entry point, no platform command, four wrappers), so
  // a later package's first command failed this case. They are now compared
  // with the catalog, read here by SQL of its own: the functions signed-in
  // users may execute in each command schema, and the functions elsewhere
  // whose text calls into one. The clean run passes the missionaries column
  // grant, which a policy admits.
  /**
   * The suite's own counts: the functions signed-in users may execute in each
   * command schema, and the functions elsewhere whose code calls into one.
   * Amended by council round 3 (lens 1 A4; record D-18): the wrappers are
   * counted on their text with comments removed, by this suite's own call
   * pattern, so a comment that names `tenant_guard.x(` is not a call.
   */
  async function ownCounts() {
    const { rows } = await db.query(
      `select count(*) filter (where n.nspname = 'tenant_guard' and has_function_privilege('authenticated', p.oid, 'EXECUTE'))::int human,
              count(*) filter (where n.nspname = 'platform' and has_function_privilege('authenticated', p.oid, 'EXECUTE'))::int platform,
              coalesce(array_agg(p.prosrc || coalesce(pg_get_function_sqlbody(p.oid), ''))
                filter (where n.nspname not in ('tenant_guard', 'platform', 'pg_catalog', 'information_schema')
                  and (p.prosrc || coalesce(pg_get_function_sqlbody(p.oid), '')) ~* '(tenant_guard|platform)'), '{}') bodies
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace`,
    );

    const CALL =
      /(?:^|[^A-Za-z0-9_$."])"?(?:tenant_guard|platform)"?\s*\.\s*"?[a-z_][a-z0-9_$]*"?\s*\(/i;

    const row = readRow(rows[0]);

    return {
      human: readInteger(row.human),
      platform: readInteger(row.platform),
      wrappers: readStrings(row.bodies).filter((body) =>
        CALL.test(stripComments(body)),
      ).length,
    };
  }

  it("the migrated database passes the gate's runner, and its counts match the catalog", async () => {
    const r = runTenantRlsCatalogGate({
      databaseUrl: ADMIN_URL,
      appliedThrough: undefined,
      authenticatedDefiners: undefined,
    });

    expect(r.failures).toEqual([]);
    expect(r.ok).toBe(true);
    const own = await ownCounts();
    expect(r.counts).toMatchObject({
      anonAllowed: allowlistEntries(json(ANON_DEFINER_ALLOWLIST_PATH)).length,
      humanEntryPoints: own.human,
      platformCommands: own.platform,
      wrappers: own.wrappers,
    });
    // WP1 ships the proof command and its wrapper, the claim pair's two
    // wrappers and the health wrapper, so neither count is vacuous.
    expect(own.human).toBeGreaterThanOrEqual(1);
    expect(own.wrappers).toBeGreaterThanOrEqual(4);
  });

  /* Council round 3, lens 1 A4: the counts match code, not comments. Amended under D-18 (AL-2681, TP2 section 11, ruling W8-R36): acc2674_calls_worker takes no tenant parameter and forwards the tenant it reads from a stored row, the one shape the worker-wrapper checks accept, so it still tests comment-dot wrapper counting. */
  it("counts a function that calls into a command schema as a wrapper, and not one that names it only in a comment", async () => {
    await db.query("begin");

    try {
      const before = await ownCounts();
      await db.query(
        `create function public.acc2674_comment_only() returns int language plpgsql set search_path = ''
           as $$ begin -- tenant_guard.acquire_workflow_work_claim(...) is not called here
           return 1; end $$;
         revoke all on function public.acc2674_comment_only() from public, anon, authenticated, service_role;
         create function public.acc2674_calls_worker(p_claim_id uuid) returns jsonb language sql set search_path = ''
           as $$ select tenant_guard/**/.acquire_workflow_work_claim((select c.tenant_id from public.workflow_work_claims as c where c.id = p_claim_id), 'x', 'y', 'z', 60) $$;
         revoke all on function public.acc2674_calls_worker(uuid) from public, anon, authenticated, service_role;
         grant execute on function public.acc2674_calls_worker(uuid) to service_role;`,
      );
      const after = await ownCounts();
      expect(after.wrappers).toBe(before.wrappers + 1);
      const snapshot = catalogSnapshot(await queryTenantRlsCatalog(db));

      const gate = evaluateTenantRlsCatalog(
        snapshot,
        json(TENANT_RLS_EXCEPTIONS_PATH),
        json(ANON_DEFINER_ALLOWLIST_PATH),
        json(TENANT_POLICY_EXCEPTIONS_PATH),
        undefined,
        undefined,
        undefined,
        undefined,
        json(SESSION_CLAIM_REVIEW_PATH),
      );

      expect(gate.failures).toEqual([]);
      expect(gate.counts.wrappers).toBe(after.wrappers);
    } finally {
      await db.query("rollback");
    }
  });

  it("only the verified-host lookup, the home read, the checkout config read, and the public org-funds list are on the anonymous definer allowlist (D-18: AL-2676: WP3b part 2 adds public.resolve_home_host, ruling Q6; AL-2681 PR 2a adds public.checkout_giving_config, ruling W8-R18; AL-2681 PR 2b names it in its four-argument form; AL-2681 WP8d PR 1 adds public.list_public_organization_funds, Ruling 4; AL-2671 N5 part 2 PR 1 adds public.check_website_hand_off; AL-2680 WP7 4c adds public.admit_public_request; AL-2680 WP7 4d adds public.read_public_release; AL-2680 WP7 4e part 1 adds public.read_public_worker_frame and public.read_public_project_frame; AL-2680 WP7 4e part 2 adds public.read_public_site; AL-2680 WP7 4f part 1 adds public.admit_public_media; AL-2671 FR-59 adds public.resolve_donor_account_name)", () => {
    expect(json(ANON_DEFINER_ALLOWLIST_PATH)).toMatchObject({
      entries: [
        { function: "public.resolve_verified_host(p_host text)" },
        { function: "public.resolve_home_host(p_host text)" },
        {
          function:
            "public.checkout_giving_config(p_host text, p_targets jsonb, p_surface text, p_source_site uuid)",
        },
        { function: "public.list_public_organization_funds(p_host text)" },
        {
          function:
            "public.check_website_hand_off(p_site_id uuid, p_host text)",
        },
        { function: "public.admit_public_request(p_host text, p_path text)" },
        {
          function: "public.admit_public_request_v2(p_host text, p_path text)",
        },
        {
          function:
            "public.read_public_release(p_host text, p_path text, p_release_id uuid)",
        },
        {
          function:
            "public.read_public_worker_frame(p_host text, p_path text, p_release_id uuid)",
        },
        {
          function:
            "public.read_public_project_frame(p_host text, p_path text, p_release_id uuid)",
        },
        { function: "public.read_public_site(p_host text)" },
        { function: "public.admit_public_media(p_host text, p_asset_id uuid)" },
        { function: "public.resolve_donor_account_name(p_label text)" },
      ],
    });
    expect(allowlistEntries(json(ANON_DEFINER_ALLOWLIST_PATH))).toHaveLength(
      13,
    );
  });

  it.each(CASES)(
    "fails on a planted violation: %s",
    async (_name, sql, expected, allowlist) => {
      const r = await judge(
        sql,
        allowlist === undefined
          ? json(ANON_DEFINER_ALLOWLIST_PATH)
          : {
              entries: [
                ...allowlistEntries(json(ANON_DEFINER_ALLOWLIST_PATH)),
                ...allowlistEntries(allowlist),
              ],
            },
      );

      const failures = catalogFailures.parse(r.failures);

      const observed =
        expected.length > 0
          ? planted(failures)
          : failures.map((f) => `${f.code} ${f.function ?? f.table}`);

      const wanted =
        expected.length > 0
          ? expected
          : [
              "DEFINER_PUBLIC_EXECUTE public.handle_new_user()",
              "DEFINER_ANON_EXECUTE public.handle_new_user()",
            ];

      expect(observed).toEqual(wanted);
      expect(r.ok).toBe(false);
    },
  );

  it.each([
    [
      "a view that names authz.agent_tokens",
      "create view public.acc2674_tokens as select t.id from authz.agent_tokens as t; revoke all on public.acc2674_tokens from public, anon, authenticated, service_role;",
      "AGENT_TOKEN_RELATION public.acc2674_tokens",
    ],
    [
      "an agents' read that may run without an end",
      "alter function public.agent_read_accounting_report(bytea, text, date, date) reset statement_timeout;",
      "AGENT_TOKEN_READER_LIMIT public.agent_read_accounting_report(p_access_digest bytea, p_address text, p_first_month date, p_last_month date)",
    ],
    [
      "a wrapper that finds the organization by its slug and has no limits",
      `create function public.acc2674_by_slug(p_slug text, p_access_digest bytea, p_address text) returns jsonb language sql set search_path = ''
         as $$ select tenant_guard.agent_read_accounting_report((select t.id from public.tenants as t where t.slug = p_slug), p_access_digest, p_address, null, null) $$;
       ${REVOKE("public.acc2674_by_slug(text, bytea, text)")} grant execute on function public.acc2674_by_slug(text, bytea, text) to service_role;`,
      "AGENT_TOKEN_READER public.acc2674_by_slug(p_slug text, p_access_digest bytea, p_address text)",
    ],
  ])("fails on %s (AL-2898)", async (_name, sql, expected) => {
    const { failures } = await judge(sql);

    expect(
      catalogFailures
        .parse(failures)
        .map((f) => `${f.code} ${f.function ?? String(f.relation)}`),
    ).toEqual([expected]);
  });

  it("reads a function's own limits into both lists that the agents' rules judge (AL-2898)", async () => {
    await db.query("begin");

    try {
      await db.query(
        "alter function public.agent_read_accounting_report(bytea, text, date, date) reset statement_timeout",
      );
      const snapshot = catalogSnapshot(await queryTenantRlsCatalog(db));

      const settingsIn = (list: string) =>
        z
          .array(z.looseObject({ function: z.string(), settings: z.unknown() }))
          .parse(snapshot[list])
          .filter((row) =>
            row.function.startsWith("public.agent_read_accounting_report("),
          )
          .map((row) => row.settings);

      const left = [['search_path=""', "lock_timeout=2s"]];
      expect(settingsIn("agent_token_readers")).toEqual(left);
      expect(settingsIn("wrappers")).toEqual(left);
    } finally {
      await db.query("rollback");
    }
  });

  it("an allowlisted read function that is STABLE with an empty search path passes (D-18: AL-2676: the repository's allowlist holds two entries since WP3b part 2; AL-2681 PR 2a's config read makes three, its public fund list four, and AL-2671 N5 part 2's website hand-off check five, and AL-2680 WP7 4c's public admission read six, and WP7 4d's public body read seven, and WP7 4e part 1's two frames nine, and WP7 4e part 2's Site read ten, and WP7 4f part 1's media admission eleven, A7b's page and Site read twelve, AL-2671 FR-59's donor account address read thirteen, so the fixture's makes fourteen)", async () => {
    const r = await judge(
      `create function public.acc2674_ok() returns int language sql stable security definer set search_path = '' as 'select 1';
       ${REVOKE("public.acc2674_ok()")} grant execute on function public.acc2674_ok() to anon;`,
      {
        entries: [
          ...allowlistEntries(json(ANON_DEFINER_ALLOWLIST_PATH)),
          { function: "public.acc2674_ok()", reason: "fixture" },
        ],
      },
    );

    expect(r.failures).toEqual([]);
    expect(r.counts.anonAllowed).toBe(14);
  });
});
