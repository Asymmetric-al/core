import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import * as pg from "pg";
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

import {
  AUTHENTICATED_DEFINERS,
  runTenantRlsCatalogGate,
} from "../../../../scripts/verify/tenant-rls-catalog.mjs";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { stepsAfter } from "../issue-2674/harness";
import { fixtureSessionId } from "../shared/provider-session";
import {
  PHASE_30_TABLE_PREFIX,
  RETENTION_TYPE,
  STATE_GUARD,
  readPhase30Contract,
} from "./harness";
import type {
  GlobalScopeTable,
  Phase30Contract,
  ReviewedHelper,
} from "./harness";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const NAME = "20270268160500_al2546_imports_migration_storage_contract.sql";
const SWITCHES = "20270313050000_al2552_import_switches.sql";
const NAMESPACES = "20270322510000_al2554_import_source_namespaces.sql";
const IMPORTS = "20270357313500_al2557_import_records.sql";
const IMPORT_JOB = "20270357352550_al2557_import_job.sql";
const REVIEW_PLAN = "20270357360500_al2561_review_plan.sql";
const HELD_ROWS = "20270357363180_al2570_held_rows.sql";
const FIRE_TIME = "20270357364200_al2259_fire_time_assignment.sql";
const COLUMN_OVERRIDES = "20270357364400_al2559_column_overrides.sql";
const IMPORTS_LIST = "20270357365565_al2562_imports_list.sql";
const RETENTION_SWEEP = "20270357365580_al2555_retention_sweep.sql";
const LEGAL_HOLD = "20270357365581_al2555_legal_hold.sql";
const MATCHING = "20270357366524_al2569_matching.sql";
const ADD_ONLY = "20270357366525_al2568_add_only.sql";
const LIST_OUTCOMES = "20270357366526_al2568_imports_list_outcomes.sql";
const IMPORT_FILES = "20270357366599_al2558_import_files.sql";
const CONFIRM = "20270357366638_al2571_confirm_what_was_seen.sql";
const ONE_HEAVY_JOB = "20270357366639_al2571_one_heavy_job.sql";
const COLUMNS_STEP = "20270357366663_al2560_columns_step.sql";
const EVERY_END = "20270357366677_al2576_every_end.sql";

const CHECK_OF_NOW = {
  checking_revision: "1",
  checking_operation_id: "gen_random_uuid()",
  checking_profile_id: "gen_random_uuid()",
  checking_actor_id: "gen_random_uuid()",
  checking_started_at: "now()",
} as const;

const PLAN_OF_ONE = {
  plan_revision: "1",
  row_count: "1",
  new_count: "1",
  needs_fixing_count: "0",
} as const;

const PLAN_EDITS = "20270357366709_al2567_plan_edits.sql";
const XLSX_FILES = "20270357366678_al2564_xlsx_files.sql";
const LOG = `public.${PHASE_30_TABLE_PREFIX}deletion_log`;

const A = randomUUID();
const B = randomUUID();

const STATE_RULE = JSON.stringify({
  states: ["draft", "importing", "needs_attention", "done"],
  forward: ["draft>importing", "importing>needs_attention", "importing>done"],
  terminal: ["done"],
  exceptions: ["needs_attention>importing"],
});

const NO_EXCEPTION_RULE = JSON.stringify({
  states: ["draft", "importing", "needs_attention", "done"],
  forward: ["draft>importing", "importing>needs_attention", "importing>done"],
  terminal: ["needs_attention", "done"],
});

const table = (name: string) => `public.${PHASE_30_TABLE_PREFIX}${name}`;

const batch = (file: string) =>
  readFileSync(`supabase/migrations/${file}`, "utf-8").replaceAll(
    /^(?:BEGIN|COMMIT);$/gm,
    "",
  );

const stateGuard = (name: string, rule = STATE_RULE) => `
  create trigger state_guard after update on ${table(name)}
    for each row execute function ${STATE_GUARD}('status', '${rule}');
  alter table ${table(name)} enable always trigger state_guard;`;

const guardedOnly = (name: string, when: string, event = "update") => `
  drop trigger state_guard on ${table(name)};
  create trigger state_guard after ${event} on ${table(name)}
    for each row when (${when})
    execute function ${STATE_GUARD}('status', '${STATE_RULE}');
  alter table ${table(name)} enable always trigger state_guard;`;

const MOVED = "old.status is distinct from new.status";

const tenantTable = (name: string, extra = "") => `
  create table ${table(name)} (
    tenant_id uuid not null references public.tenants (id) on delete restrict,
    environment text not null check (environment in ('production', 'preview')),
    id uuid not null default gen_random_uuid(),
    parent_id uuid,
    status text not null default 'draft'
      check (status in ('draft', 'importing', 'needs_attention', 'done')),
    retention_class public.${RETENTION_TYPE} not null,
    primary key (tenant_id, id),
    unique (tenant_id, environment, id)
  );
  comment on table ${table(name)} is
    'tenant_guard grants: SELECT, INSERT, UPDATE on ${table(name)}';
  alter table ${table(name)} enable row level security, force row level security;
  revoke all on ${table(name)} from public, anon, authenticated, service_role;
  grant select, insert, update on ${table(name)} to tenant_guard;
  create policy tenant_guard_isolation on ${table(name)} for all to tenant_guard
    using (tenant_id = tenant_guard.current_tenant_id())
    with check (tenant_id = tenant_guard.current_tenant_id());
  ${stateGuard(name)}
  ${extra}`;

const globalTable = (name: string, extra = "") => `
  create table ${table(name)} (
    environment text not null check (environment in ('production', 'preview')),
    revision integer not null,
    switched_on boolean not null,
    primary key (environment, revision)
  );
  alter table ${table(name)} enable row level security, force row level security;
  revoke all on ${table(name)} from public, anon, authenticated, service_role;
  create trigger no_change before update or delete on ${table(name)}
    for each row execute function private.refuse_posted_fact_mutation();
  create trigger no_truncate before truncate on ${table(name)}
    for each statement execute function private.refuse_posted_fact_mutation();
  alter table ${table(name)} enable always trigger no_change;
  alter table ${table(name)} enable always trigger no_truncate;
  ${extra}`;

const entryPoint = (signature: string, role: string, ending: string) => `
  revoke all on function tenant_guard.${signature}, public.${ending}
    from public, anon, authenticated, service_role;
  grant execute on function tenant_guard.${signature}, public.${ending} to ${role};
  grant create on schema tenant_guard to tenant_guard;
  alter function tenant_guard.${signature} owner to tenant_guard;
  revoke create on schema tenant_guard from tenant_guard;`;

const LANES = `
  create function tenant_guard.acc2546_step(
    p_tenant_id uuid, p_request_id uuid, p_action text, p_id uuid
  ) returns jsonb language plpgsql security definer set search_path = '' as $$
  declare v_changed integer; v_seen integer;
  begin
    perform tenant_guard.enter(p_tenant_id);
    perform from public.workflow_dispatch_requests as r
      where r.id = p_request_id and r.tenant_id = p_tenant_id for no key update;
    if not found then
      raise exception 'the request is not in the entered tenant' using errcode = '42501';
    end if;
    if p_action = 'add' then
      insert into ${table("fx_good")} (tenant_id, environment, id, retention_class)
      values (tenant_guard.current_tenant_id(), 'preview', p_id, 'run_evidence');
      get diagnostics v_changed = row_count;
    elsif p_action = 'start' then
      update ${table("fx_good")} set status = 'importing' where id = p_id;
      get diagnostics v_changed = row_count;
    end if;
    select count(*) into v_seen from ${table("fx_good")};
    return pg_catalog.jsonb_build_object('tenant_id', tenant_guard.current_tenant_id(),
      'changed', coalesce(v_changed, 0), 'seen', v_seen);
  end $$;
  create function public.acc2546_step(p_request_id uuid, p_action text, p_id uuid)
  returns jsonb language plpgsql set search_path = '' as $$
  declare v_tenant uuid;
  begin
    select r.tenant_id into v_tenant
      from public.workflow_dispatch_requests as r where r.id = p_request_id;
    if v_tenant is null then
      return pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
    end if;
    return tenant_guard.acc2546_step(v_tenant, p_request_id, p_action, p_id);
  end $$;
  ${entryPoint("acc2546_step(uuid, uuid, text, uuid)", "service_role", "acc2546_step(uuid, text, uuid)")}
  create function tenant_guard.acc2546_add(p_tenant_id uuid, p_id uuid)
  returns jsonb language plpgsql security definer set search_path = '' as $$
  declare v_ctx tenant_guard.command_context; v_seen integer;
  begin
    v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
    insert into ${table("fx_good")} (tenant_id, environment, id, retention_class)
    values (v_ctx.tenant_id, 'preview', p_id, 'run_evidence');
    select count(*) into v_seen from ${table("fx_good")};
    return pg_catalog.jsonb_build_object('tenant_id', v_ctx.tenant_id, 'seen', v_seen);
  end $$;
  create function public.acc2546_add(p_tenant_id uuid, p_id uuid)
  returns jsonb language sql set search_path = '' as
    $$ select tenant_guard.acc2546_add(p_tenant_id, p_id) $$;
  ${entryPoint("acc2546_add(uuid, uuid)", "authenticated", "acc2546_add(uuid, uuid)")}`;

const LANE_SIGNATURES = [
  "public.acc2546_add(p_tenant_id uuid, p_id uuid)",
  "public.acc2546_step(p_request_id uuid, p_action text, p_id uuid)",
  "tenant_guard.acc2546_add(p_tenant_id uuid, p_id uuid)",
  "tenant_guard.acc2546_step(p_tenant_id uuid, p_request_id uuid, p_action text, p_id uuid)",
];

const count = (name: string) => `select count(*) from ${table(name)}`;

const guardedHelper = (name: string, view: string) => `
  create function tenant_guard.${name}() returns bigint
    language sql security definer set search_path = '' as
    $$ select count(*) from ${view} $$;
  revoke all on function tenant_guard.${name}()
    from public, anon, authenticated, service_role;
  grant create on schema tenant_guard to tenant_guard;
  alter function tenant_guard.${name}() owner to tenant_guard;
  revoke create on schema tenant_guard from tenant_guard;`;

const platformCommand = (name: string, work: string) => `
  create function platform.${name}(p_on boolean) returns uuid
    language plpgsql security definer set search_path = '' as $$
    declare v_operator uuid := platform.require_operator();
    begin ${work} return v_operator; end $$;
  revoke all on function platform.${name}(boolean)
    from public, anon, authenticated, service_role;
  grant execute on function platform.${name}(boolean) to authenticated;
  create function public.${name}(p_on boolean) returns uuid
    language sql set search_path = '' as $$ select platform.${name}(p_on) $$;
  revoke all on function public.${name}(boolean)
    from public, anon, authenticated, service_role;
  grant execute on function public.${name}(boolean) to authenticated;`;

const ownerHelper = (name: string, work: string) => `
  create function tenant_guard.${name}() returns void
    language sql set search_path = '' as $$ ${work} $$;
  revoke all on function tenant_guard.${name}()
    from public, anon, authenticated, service_role;
  grant execute on function tenant_guard.${name}() to tenant_guard;
  ${platformCommand(name, `perform tenant_guard.${name}();`)}`;

const PIECED_TOGETHER = `perform tenant_guard.acc2546_step(null, null, 'read', null);
  execute 'select from ${table("")}' || 'fx_good';`;

const SWITCH = `insert into ${table("fx_global")} (environment, revision, switched_on)
  values ('preview', 1, p_on);`;

const WRITER = "platform.acc2546_switch(p_on boolean)";

const UNREVIEWED = "calls a helper that is not reviewed for it";

const BROKEN_FUNCTIONS: readonly (readonly [string, string, string, string])[] =
  [
    [
      "a worker wrapper that takes the tenant as an argument",
      "public.acc2546_tenant(p_tenant_id uuid, p_id uuid)",
      `create function public.acc2546_tenant(p_tenant_id uuid, p_id uuid) returns jsonb
         language sql set search_path = '' as
         $$ select tenant_guard.acc2546_step(p_tenant_id, p_id, 'add', p_id) $$;
       revoke all on function public.acc2546_tenant(uuid, uuid) from public, anon, authenticated;
       grant execute on function public.acc2546_tenant(uuid, uuid) to service_role;`,
      "WORKER_WRAPPER_TENANT_ARGUMENT",
    ],
    [
      "a worker wrapper that a signed-in user may call",
      "public.acc2546_signed_in(p_id uuid)",
      `create function public.acc2546_signed_in(p_id uuid) returns jsonb
         language sql set search_path = '' as
         $$ select tenant_guard.acc2546_step(p_id, p_id, 'add', p_id) $$;
       revoke all on function public.acc2546_signed_in(uuid) from public, anon, service_role;
       grant execute on function public.acc2546_signed_in(uuid) to authenticated;`,
      "WRAPPER_GRANTS_WORKER",
    ],
    [
      "a human wrapper that the service key may call",
      "public.acc2546_service(p_tenant_id uuid)",
      `create function public.acc2546_service(p_tenant_id uuid) returns jsonb
         language sql set search_path = '' as
         $$ select tenant_guard.acc2546_add(p_tenant_id, p_tenant_id) $$;
       revoke all on function public.acc2546_service(uuid) from public, anon, authenticated;
       grant execute on function public.acc2546_service(uuid) to service_role;`,
      "WRAPPER_GRANTS_HUMAN",
    ],
    [
      "a human entry point that does not open the command",
      "tenant_guard.acc2546_open(p_tenant_id uuid)",
      `create function tenant_guard.acc2546_open(p_tenant_id uuid) returns bigint
         language sql security definer set search_path = '' as $$ ${count("fx_good")} $$;
       revoke all on function tenant_guard.acc2546_open(uuid) from public, anon, service_role;
       grant execute on function tenant_guard.acc2546_open(uuid) to authenticated;`,
      "COMMAND_HUMAN_NO_PREAMBLE",
    ],
    [
      "a worker entry point that does not enter the guard",
      "tenant_guard.acc2546_unguarded(p_tenant_id uuid)",
      `create function tenant_guard.acc2546_unguarded(p_tenant_id uuid) returns bigint
         language sql security definer set search_path = '' as $$ ${count("fx_good")} $$;
       revoke all on function tenant_guard.acc2546_unguarded(uuid) from public, anon, authenticated;
       grant execute on function tenant_guard.acc2546_unguarded(uuid) to service_role;`,
      "COMMAND_HELPER_EXPOSED",
    ],
    [
      "a helper in the guard's schema that runs as its owner",
      "tenant_guard.acc2546_helper()",
      `create function tenant_guard.acc2546_helper() returns bigint
         language sql security definer set search_path = '' as $$ ${count("fx_good")} $$;
       revoke all on function tenant_guard.acc2546_helper() from public, anon, authenticated, service_role;
       grant execute on function tenant_guard.acc2546_helper() to tenant_guard;`,
      "does not run as tenant_guard",
    ],
    [
      "the statistics routine reading staged records",
      "private.analyze_import_rows_once()",
      `create or replace function private.analyze_import_rows_once() returns void
         language plpgsql security definer set search_path = '' as
         $$ begin perform 1 from public.imports_migration_staged_rows; end $$;`,
      "does not run as tenant_guard",
    ],
    [
      "the statistics routine reading stored effects",
      "private.analyze_import_effects_once()",
      `create or replace function private.analyze_import_effects_once() returns void
         language plpgsql security definer set search_path = '' as
         $$ begin perform 1 from public.imports_migration_import_effects; end $$;`,
      "does not run as tenant_guard",
    ],
    [
      "a function outside the guard",
      "public.acc2546_bypass()",
      `create function public.acc2546_bypass() returns bigint
         language sql security definer set search_path = '' as $$ ${count("fx_good")} $$;`,
      "does not run as tenant_guard",
    ],
    [
      "a trigger function that runs as its owner",
      "public.acc2546_trigger()",
      `create function public.acc2546_trigger() returns trigger
         language plpgsql security definer set search_path = '' as
         $$ begin delete from ${table("fx_good")}; return null; end $$;`,
      "does not run as tenant_guard",
    ],
    [
      "a function that puts the table name together",
      "public.acc2546_dynamic(p_name text)",
      `create function public.acc2546_dynamic(p_name text) returns bigint
         language plpgsql security definer set search_path = '' as $$
         declare v_seen bigint;
         begin
           execute 'select count(*) from ${table("")}' || p_name into v_seen;
           return v_seen;
         end $$;`,
      "holds the Phase 30 prefix without a table this check knows",
    ],
    [
      "a function that reads a view over a view of the table",
      "public.acc2546_view()",
      `create view private.acc2546_inner as select * from ${table("fx_good")};
       create view private.acc2546_outer as select id from private.acc2546_inner;
       create function public.acc2546_view() returns bigint
         language sql security definer set search_path = '' as
         $$ select count(*) from private.acc2546_outer $$;`,
      "does not run as tenant_guard",
    ],
    [
      "a function that runs as its caller and reads a view",
      "public.acc2546_caller()",
      `create view private.acc2546_open as select id from ${table("fx_good")};
       create function public.acc2546_caller() returns bigint
         language sql set search_path = '' as
         $$ select count(*) from private.acc2546_open $$;`,
      "does not run as tenant_guard",
    ],
    [
      "a function that runs as its owner and reads a view that runs as its caller",
      "public.acc2546_owner()",
      `create view private.acc2546_closed with (security_invoker = true) as
         select id from ${table("fx_good")};
       create function public.acc2546_owner() returns bigint
         language sql security definer set search_path = '' as
         $$ select count(*) from private.acc2546_closed $$;`,
      "does not run as tenant_guard",
    ],
    [
      "a guarded function that reads a view that runs as its owner",
      "tenant_guard.acc2546_around()",
      guardedHelper("acc2546_around", "private.acc2546_open"),
      "reads a view that runs as its owner",
    ],
    [
      "a guarded function that reads a caller's view over a view that runs as its owner",
      "tenant_guard.acc2546_beneath()",
      `create view private.acc2546_over with (security_invoker = true) as
         select id from private.acc2546_open;
       ${guardedHelper("acc2546_beneath", "private.acc2546_over")}`,
      "reads a view that runs as its owner",
    ],
    [
      "a platform command that the table does not name as a writer",
      "platform.acc2546_undeclared(p_on boolean)",
      platformCommand("acc2546_undeclared", SWITCH),
      "does not run as tenant_guard",
    ],
    [
      "a declared writer that also names an organization's table",
      "platform.acc2546_mixed(p_on boolean)",
      platformCommand(
        "acc2546_mixed",
        `${SWITCH} perform from ${table("fx_good")};`,
      ),
      "does not run as tenant_guard",
    ],
    [
      "a platform command that calls a guarded function and puts a table name together",
      "platform.acc2546_pieced(p_on boolean)",
      platformCommand("acc2546_pieced", PIECED_TOGETHER),
      "holds the Phase 30 prefix without a table this check knows",
    ],
    [
      "a platform command that reads through a helper nobody reviewed",
      "platform.acc2546_reads(p_on boolean)",
      ownerHelper("acc2546_reads", count("fx_good")),
      UNREVIEWED,
    ],
    [
      "a platform command that deletes through a helper nobody reviewed",
      "platform.acc2546_deletes(p_on boolean)",
      ownerHelper("acc2546_deletes", `delete from ${table("fx_good")}`),
      UNREVIEWED,
    ],
    [
      "a platform command whose helper puts the table name together",
      "platform.acc2546_builds(p_on boolean)",
      `create function tenant_guard.acc2546_builds() returns void
         language plpgsql set search_path = '' as
         $$ begin execute 'delete from ${table("")}' || 'fx_good'; end $$;
       revoke all on function tenant_guard.acc2546_builds()
         from public, anon, authenticated, service_role;
       grant execute on function tenant_guard.acc2546_builds() to tenant_guard;
       ${platformCommand("acc2546_builds", "perform tenant_guard.acc2546_builds();")}`,
      UNREVIEWED,
    ],
    [
      "a platform command that also calls a helper reviewed for another command",
      "platform.acc2546_borrows(p_on boolean)",
      platformCommand(
        "acc2546_borrows",
        "perform tenant_guard.acc2546_within(); perform tenant_guard.acc2546_reviewed();",
      ),
      UNREVIEWED,
    ],
  ];

const HELPER_FIXTURES: readonly ReviewedHelper[] = [
  {
    helper: "tenant_guard.acc2546_reviewed()",
    reason: "fixture",
    callers: [
      "platform.acc2546_reviewed(p_on boolean)",
      "platform.acc2546_caller_gone(p_on boolean)",
      "platform.acc2546_delegate(p_on boolean)",
    ],
  },
  {
    helper: "tenant_guard.acc2546_helper_gone()",
    reason: "fixture",
    callers: [],
  },
];

const DELEGATE = "platform.acc2546_delegate(p_on boolean)";

const HARMLESS = `
  create function private.acc2546_refuse() returns void
    language plpgsql set search_path = '' as
    $$ begin raise exception '${PHASE_30_TABLE_PREFIX}refused'; end $$;
  create function private.acc2546_stamp() returns trigger
    language plpgsql set search_path = '' as
    $$ begin perform from ${table("fx_good")}; return null; end $$;
  create function private.acc2546_clock() returns timestamptz
    language sql security definer set search_path = '' as $$ select now() $$;
  create view private.acc2546_inside with (security_invoker = true) as
    select id from ${table("fx_good")};
  ${guardedHelper("acc2546_within", "private.acc2546_inside")}
  ${platformCommand("acc2546_delegate", "perform tenant_guard.acc2546_within();")}`;

const GLOBAL_FIXTURES: readonly GlobalScopeTable[] = [
  {
    table: "fx_global",
    reason: "fixture",
    appendOnly: true,
    writers: [WRITER, "platform.acc2546_mixed(p_on boolean)"],
  },
  { table: "fx_global_no_force", reason: "fixture", appendOnly: true },
  { table: "fx_global_no_rls", reason: "fixture", appendOnly: true },
  { table: "fx_global_no_environment", reason: "fixture", appendOnly: true },
  { table: "fx_global_open", reason: "fixture", appendOnly: true },
  { table: "fx_global_mutable", reason: "fixture", appendOnly: true },
  {
    table: "fx_global_no_guard",
    reason: "fixture",
    appendOnly: false,
    stateColumn: "phase",
  },
  { table: "fx_global_gone", reason: "fixture", appendOnly: true },
].map((entry) => ({
  ...entry,
  table: `${PHASE_30_TABLE_PREFIX}${entry.table}`,
}));

const rowsOfImports = (name: string) => `
  alter table ${table(name)} add column import_id uuid not null, add column row_number integer not null,
    drop constraint ${PHASE_30_TABLE_PREFIX}${name}_pkey,
    add primary key (tenant_id, environment, import_id, row_number),
    add unique (tenant_id, environment, import_id, id),
    add foreign key (tenant_id, environment, import_id, row_number) references ${table(name)};`;

const BROKEN: readonly (readonly [string, string, string])[] = [
  [
    "no_tenant",
    `alter table ${table("fx_no_tenant")} drop column tenant_id cascade;`,
    "has no required tenant and is not on the global list",
  ],
  [
    "no_environment",
    `alter table ${table("fx_no_environment")} drop column environment cascade;`,
    "has no required environment",
  ],
  [
    "not_environment",
    `alter table ${table("fx_not_environment")} drop constraint imports_migration_fx_not_environment_environment_check, add check (environment not in ('production', 'preview'));`,
    "has no required environment",
  ],
  [
    "optional_environment",
    `alter table ${table("fx_optional_environment")} alter column environment drop not null;`,
    "has no required environment",
  ],
  [
    "key_order",
    `alter table ${table("fx_key_order")} drop constraint imports_migration_fx_key_order_pkey, add primary key (id, tenant_id);`,
    "its primary key does not start with the tenant",
  ],
  [
    "unscoped_key",
    `alter table ${table("fx_unscoped_key")} add foreign key (tenant_id, parent_id) references ${table("fx_good")} (tenant_id, id);`,
    "does not carry its scope",
  ],
  [
    "tenant_delete",
    `alter table ${table("fx_tenant_delete")} drop constraint imports_migration_fx_tenant_delete_tenant_id_fkey, add foreign key (tenant_id) references public.tenants (id) on delete cascade;`,
    "TENANT_DELETE_ACTION",
  ],
  [
    "no_rls",
    `alter table ${table("fx_no_rls")} disable row level security;`,
    "RLS_DISABLED",
  ],
  [
    "no_force",
    `alter table ${table("fx_no_force")} no force row level security;`,
    "FORCE_MISSING",
  ],
  [
    "no_policy",
    `drop policy tenant_guard_isolation on ${table("fx_no_policy")};`,
    "NO_POLICY_UNLISTED",
  ],
  [
    "open_policy",
    `alter policy tenant_guard_isolation on ${table("fx_open_policy")} using (true);`,
    "tenant_guard_isolation is not its one policy",
  ],
  [
    "public_grant",
    `grant select on ${table("fx_public_grant")} to public;`,
    "PUBLIC holds SELECT",
  ],
  [
    "anon_grant",
    `grant insert on ${table("fx_anon_grant")} to anon;`,
    "anon holds INSERT",
  ],
  [
    "column_grant",
    `grant select (id) on ${table("fx_column_grant")} to authenticated;`,
    "authenticated holds SELECT",
  ],
  [
    "server_grant",
    `grant select on ${table("fx_server_grant")} to service_role;`,
    "service_role holds SELECT without a declaration",
  ],
  [
    "extra_grant",
    `grant delete on ${table("fx_extra_grant")} to tenant_guard;`,
    "tenant_guard does not hold exactly what is declared",
  ],
  [
    "table_delete",
    `grant delete on ${table("fx_table_delete")} to tenant_guard;
     comment on table ${table("fx_table_delete")} is
       'tenant_guard grants: SELECT, INSERT, UPDATE, DELETE on ${table("fx_table_delete")}';`,
    "tenant_guard does not hold exactly what is declared",
  ],
  [
    "no_retention",
    `alter table ${table("fx_no_retention")} drop column retention_class;`,
    "has no required retention class",
  ],
  [
    "default_retention",
    `alter table ${table("fx_default_retention")} alter column retention_class set default 'run_evidence';`,
    "has no required retention class",
  ],
  [
    "no_guard",
    `drop trigger state_guard on ${table("fx_no_guard")};`,
    "status has no forward-only guard",
  ],
  [
    "guard_off",
    `alter table ${table("fx_guard_off")} disable trigger state_guard;`,
    "the guard on status does not run after every update",
  ],
  ...[
    ["guard_other_column", "old.parent_id is distinct from new.parent_id"],
    ["guard_less", `${MOVED} and new.status <> 'done'`],
    ["guard_one_value", "new.status = 'done'"],
    ["guard_of_column", MOVED, "update of parent_id"],
  ].map(([name = "", when = "", event]): [string, string, string] => [
    name,
    guardedOnly(`fx_${name}`, when, event),
    "the guard on status does not run after every update",
  ]),
  [
    "guard_differs",
    `alter table ${table("fx_guard_differs")} add constraint wider check (status <> 'held');`,
    "the check on status and its state rule differ",
  ],
  [
    "not_states",
    `alter table ${table("fx_not_states")} drop constraint imports_migration_fx_not_states_status_check, add check (status not in ('draft', 'importing', 'needs_attention', 'done'));`,
    "the check on status and its state rule differ",
  ],
  [
    "open_stage",
    `alter table ${table("fx_open_stage")} add column stage text not null default 'preparing' check (stage in ('preparing', 'closed'));`,
    "stage has no forward-only guard",
  ],
  [
    "uncounted_rows",
    rowsOfImports("fx_uncounted_rows"),
    "has no statistics about the columns of an import together",
  ],
];

const HIDDEN = `${PHASE_30_TABLE_PREFIX}fx_hidden`;

const FIXTURES = [
  tenantTable("fx_good"),
  tenantTable("fx_moved", guardedOnly("fx_moved", MOVED)),
  tenantTable(
    "fx_child",
    `alter table ${table("fx_child")} add foreign key (tenant_id, environment, parent_id) references ${table("fx_good")} (tenant_id, environment, id);`,
  ),
  tenantTable(
    "fx_counted_rows",
    `${rowsOfImports("fx_counted_rows")}
     create statistics public.fx_counted_rows (dependencies) on tenant_id, environment, import_id from ${table("fx_counted_rows")};`,
  ),
  ...BROKEN.map(([name, change]) => tenantTable(`fx_${name}`, change)),
  globalTable("fx_global"),
  globalTable(
    "fx_global_no_force",
    `alter table ${table("fx_global_no_force")} no force row level security;`,
  ),
  globalTable(
    "fx_global_no_rls",
    `alter table ${table("fx_global_no_rls")} disable row level security;`,
  ),
  globalTable(
    "fx_global_no_environment",
    `alter table ${table("fx_global_no_environment")} drop column environment cascade;`,
  ),
  globalTable(
    "fx_global_open",
    `grant select on ${table("fx_global_open")} to authenticated;`,
  ),
  globalTable(
    "fx_global_mutable",
    `drop trigger no_change on ${table("fx_global_mutable")};`,
  ),
  globalTable(
    "fx_global_no_guard",
    `alter table ${table("fx_global_no_guard")} add column phase text not null default 'off';`,
  ),
  globalTable("fx_unlisted"),
  `create table private.${HIDDEN} (id uuid);
   create table ${table("fx_split")} (id uuid, status text) partition by list (status);
   create table ${table("fx_part")} partition of ${table("fx_split")} default;`,
  LANES,
  platformCommand("acc2546_switch", SWITCH),
  HARMLESS,
  ownerHelper("acc2546_reviewed", count("fx_good")),
  ...BROKEN_FUNCTIONS.map((fixture) => fixture[2]),
].join("\n");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2546: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2546 Phase 30 storage contract", () => {
  const database = `acc2546_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(ADMIN_URL || "postgresql://localhost");
  url.pathname = `/${database}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  const db = new pg.Client({ connectionString: url.toString() });

  beforeAll(async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
    execFileSync(process.execPath, ["scripts/verify/supabase-migrations.mjs"], {
      env: { ...process.env, DATABASE_URL: url.toString() },
      maxBuffer: 256 * 1024 * 1024,
      stdio: "pipe",
    });
    await db.connect();
  }, 600_000);

  beforeEach(async () => {
    await db.query("begin");
    await db.query(
      "insert into public.tenants (id, name, slug) values ($1, 'acc2546 A', $3), ($2, 'acc2546 B', $4)",
      [A, B, `acc2546-${A}`, `acc2546-${B}`],
    );
  });

  afterEach(async () => {
    await db.query("rollback");
  });

  afterAll(async () => {
    try {
      await db.end();
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await admin.end();
    }
  }, 60_000);

  async function attempt(
    role: string,
    sql: string,
    values: unknown[] = [],
    tenant?: string,
  ) {
    await db.query("savepoint attempt");

    try {
      await db.query(
        "select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true), set_config('app.current_tenant_id', $3, true)",
        [
          JSON.stringify({
            sub: randomUUID(),
            role,
            app_metadata: { tenant_id: A },
          }),
          JSON.stringify({ "x-asym-tenant": A }),
          role === "tenant_guard" ? (tenant ?? "") : "",
        ],
      );
      await db.query(`set local role ${role}`);
      const result = await db.query(sql, values);
      await db.query("reset role");
      await db.query("release savepoint attempt");

      return { code: "", count: result.rowCount };
    } catch (error) {
      await db.query("rollback to savepoint attempt");

      const { code, detail } = z
        .looseObject({ code: z.string(), detail: z.string().optional() })
        .parse(error);

      return { code, count: null, detail };
    }
  }

  const addRow = async (
    tenant: string,
    { name = "fx_good", id = randomUUID(), status = "draft" } = {},
  ) => {
    await db.query(
      `insert into ${table(name)} (tenant_id, environment, id, status, retention_class) values ($1, 'production', $2, $3, 'run_staging')`,
      [tenant, id, status],
    );

    return id;
  };

  const LOG_ROW = `insert into ${LOG}
    (tenant_id, environment, artifact_id, artifact_retention_class, size_bytes, rule_version,
     deleted_at, verified_at, verification_result, retention_class)
    values ($1, 'production', $2, 'import_file', 2048, 1, now() - interval '1 minute', now(),
      'confirmed_absent', 'run_evidence')`;

  const logRows = async () =>
    z
      .array(z.looseObject({ artifact_id: z.string() }))
      .parse(
        (await db.query(`select * from ${LOG} where tenant_id = $1`, [A])).rows,
      );

  describe("catalogue", () => {
    let contract: Phase30Contract = { tables: [], functions: [], problems: {} };

    const problemsOf = (name: string) =>
      (contract.problems[name] ?? ["not found"]).join("\n");

    beforeAll(async () => {
      await db.query("begin");

      try {
        await db.query(FIXTURES);
        contract = await readPhase30Contract(
          db,
          GLOBAL_FIXTURES,
          HELPER_FIXTURES,
        );
      } finally {
        await db.query("rollback");
      }
    }, 180_000);

    it("every Phase 30 table and guarded function of this database keeps the contract", async () => {
      const real = await readPhase30Contract(db);

      expect(real.tables).toContain(`${PHASE_30_TABLE_PREFIX}deletion_log`);
      expect(
        Object.entries(real.problems).filter(([, found]) => found.length > 0),
      ).toEqual([]);
    }, 120_000);

    it.each([
      "fx_good",
      "fx_moved",
      "fx_child",
      "fx_counted_rows",
      "fx_global",
    ])("%s passes every check", (name) => {
      expect(problemsOf(`${PHASE_30_TABLE_PREFIX}${name}`)).toBe("");
    });

    it.each(BROKEN)("a table with %s fails", (name, _change, problem) => {
      expect(problemsOf(`${PHASE_30_TABLE_PREFIX}fx_${name}`)).toContain(
        problem,
      );
    });

    it.each([
      ["fx_global_no_force", "FORCE_MISSING"],
      ["fx_global_no_rls", "RLS_DISABLED"],
      ["fx_global_no_environment", "has no required environment"],
      ["fx_global_open", "authenticated holds SELECT"],
      ["fx_global_mutable", "is declared append-only and can be changed"],
      ["fx_global_no_guard", "phase has no forward-only guard"],
      ["fx_global_gone", "is on the global list and does not exist"],
      ["fx_unlisted", "is not on the global list"],
      ["fx_hidden", "is not a plain table in public"],
      ["fx_split", "is not a plain table in public"],
      ["fx_part", "is not a plain table in public"],
    ])("%s fails", (name, problem) => {
      expect(problemsOf(`${PHASE_30_TABLE_PREFIX}${name}`)).toContain(problem);
    });

    it("finds the human and the worker entry point with their wrappers, and both lanes pass", () => {
      expect(contract.functions).toEqual(
        expect.arrayContaining(LANE_SIGNATURES),
      );

      for (const signature of LANE_SIGNATURES) {
        expect(problemsOf(signature), signature).toBe("");
      }
    });

    it.each(BROKEN_FUNCTIONS)(
      "%s fails",
      (_label, signature, _sql, problem) => {
        expect(problemsOf(signature)).toContain(problem);
      },
    );

    it("a platform command passes when the global table names it as a writer", () => {
      expect(problemsOf(WRITER)).toBe("");
    });

    it("a platform command that names no table may call a guarded function", () => {
      expect(contract.functions).toContain(DELEGATE);
      expect(problemsOf(DELEGATE)).toBe("");
    });

    it("a platform command may call a helper that is reviewed for it", () => {
      expect(problemsOf("tenant_guard.acc2546_reviewed()")).toBe("");
      expect(problemsOf("platform.acc2546_reviewed(p_on boolean)")).toBe("");
    });

    it.each([
      ["tenant_guard.acc2546_helper_gone()", "does not exist"],
      [
        "tenant_guard.acc2546_reviewed() for platform.acc2546_caller_gone(p_on boolean)",
        "is not called by it",
      ],
      [
        "tenant_guard.acc2546_reviewed() for platform.acc2546_delegate(p_on boolean)",
        "is not called by it",
      ],
    ])("the reviewed entry %s fails when it is stale", (entry, problem) => {
      expect(problemsOf(entry)).toBe(
        `is on the reviewed helper list and ${problem}`,
      );
    });

    it("a guarded function may read a view that runs as its caller", () => {
      expect(problemsOf("tenant_guard.acc2546_within()")).toBe("");
    });

    it("leaves alone a helper that raises a code with the prefix, a trigger that runs as its caller and an unrelated definer", () => {
      expect(
        Object.keys(contract.problems).filter((name) =>
          /acc2546_(?:refuse|stamp|clock)/.test(name),
        ),
      ).toEqual([]);
    });

    it("the required catalogue gate accepts both lanes and refuses a broken one", async () => {
      const gate = () =>
        runTenantRlsCatalogGate({
          databaseUrl: url.toString(),
          authenticatedDefiners: AUTHENTICATED_DEFINERS,
          appliedThrough: undefined,
        });

      await db.query("rollback");

      try {
        const before = gate();
        await db.query(`${tenantTable("fx_good")} ${LANES}`);
        const lanes = gate();

        expect(lanes).toMatchObject({ ok: true, failures: [] });
        expect(lanes.counts.humanEntryPoints).toBe(
          before.counts.humanEntryPoints + 1,
        );
        expect(lanes.counts.wrappers).toBe(before.counts.wrappers + 2);

        await db.query(BROKEN_FUNCTIONS[0]?.[2] ?? "");

        expect(gate()).toMatchObject({
          ok: false,
          failures: [
            {
              code: BROKEN_FUNCTIONS[0]?.[3],
              function: BROKEN_FUNCTIONS[0]?.[1],
            },
          ],
        });
      } finally {
        await db.query(`drop function if exists public.acc2546_tenant(uuid, uuid);
          drop function if exists public.acc2546_step(uuid, text, uuid);
          drop function if exists tenant_guard.acc2546_step(uuid, uuid, text, uuid);
          drop function if exists public.acc2546_add(uuid, uuid);
          drop function if exists tenant_guard.acc2546_add(uuid, uuid);
          drop table if exists ${table("fx_good")}`);
      }
    }, 240_000);
  });

  describe("another organization", () => {
    it.each(["anon", "authenticated"])(
      "%s cannot read, add, change or delete a row of any Phase 30 table",
      async (role) => {
        const { tables } = await readPhase30Contract(db);
        await db.query(LOG_ROW, [B, randomUUID()]);

        for (const name of tables) {
          for (const sql of [
            `select * from public.${name}`,
            `insert into public.${name} default values`,
            `update public.${name} set environment = environment`,
            `delete from public.${name}`,
          ]) {
            await expect(attempt(role, sql), sql).resolves.toMatchObject({
              code: "42501",
            });
          }
        }
      },
      120_000,
    );

    it("row security still hides every row when a client role is given a grant by mistake", async () => {
      await db.query(LOG_ROW, [A, randomUUID()]);
      await db.query(LOG_ROW, [B, randomUUID()]);
      await db.query(`grant select, insert on ${LOG} to anon, authenticated`);

      for (const role of ["anon", "authenticated"]) {
        await expect(attempt(role, `select * from ${LOG}`)).resolves.toEqual({
          code: "",
          count: 0,
        });
        await expect(
          attempt(role, LOG_ROW, [B, randomUUID()]),
        ).resolves.toMatchObject({ code: "42501" });
      }
    });

    it("no row can point at a parent in another organization or environment", async () => {
      await db.query(FIXTURES);
      const parent = await addRow(B);

      const child = `insert into ${table("fx_child")} (tenant_id, environment, parent_id, retention_class) values ($1, $2, $3, 'run_staging')`;

      await expect(
        attempt("postgres", child, [A, "production", parent]),
      ).resolves.toMatchObject({ code: "23503" });
      await expect(
        attempt("postgres", child, [B, "preview", parent]),
      ).resolves.toMatchObject({ code: "23503" });
      await expect(
        attempt("postgres", child, [B, "production", parent]),
      ).resolves.toEqual({ code: "", count: 1 });
    });
  });

  describe("guarded data path", () => {
    const users = new Map([
      [A, randomUUID()],
      [B, randomUUID()],
    ]);

    const requests = new Map([
      [A, randomUUID()],
      [B, randomUUID()],
    ]);

    beforeEach(async () => {
      await db.query(FIXTURES);

      for (const [tenant, user] of users) {
        await db.query("insert into auth.users (id) values ($1)", [user]);
        await db.query("delete from authz.memberships where user_id = $1", [
          user,
        ]);
        await db.query(
          "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ($1, $2, 'staff', 'development', true, true)",
          [user, tenant],
        );
        await db.query(
          "insert into public.workflow_dispatch_requests (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key) values ($1, $2, 'imports', 'acc2546', 'acc2546', 'acc2546', 'acc2546')",
          [requests.get(tenant), tenant],
        );
      }
    });

    const call = async (
      role: string,
      sql: string,
      values: unknown[],
      { user = "", tenant = "" } = {},
    ) => {
      await db.query("savepoint lane");

      try {
        const session = await fixtureSessionId(db, role, user, tenant);
        await db.query(
          "select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true), set_config('app.current_tenant_id', '', true)",
          [
            user === ""
              ? ""
              : JSON.stringify({ sub: user, role, session_id: session }),
            tenant === "" ? "" : JSON.stringify({ "x-asym-tenant": tenant }),
          ],
        );
        await db.query(`set local role ${role}`);
        const { rows } = await db.query(sql, values);
        await db.query("reset role");

        return z.object({ data: z.json() }).parse(rows[0]).data;
      } catch (error) {
        await db.query("rollback to savepoint lane");

        return z.looseObject({ code: z.string() }).parse(error).code;
      }
    };

    const step = (request: string | undefined, action: string, id: string) =>
      call("service_role", "select public.acc2546_step($1, $2, $3) as data", [
        request,
        action,
        id,
      ]);

    const ADD = "select public.acc2546_add($1, $2) as data";

    it("a job reads and writes only for the organization of its stored request", async () => {
      const id = randomUUID();

      await expect(step(requests.get(A), "add", id)).resolves.toEqual({
        tenant_id: A,
        changed: 1,
        seen: 1,
      });
      await expect(step(requests.get(B), "start", id)).resolves.toEqual({
        tenant_id: B,
        changed: 0,
        seen: 0,
      });
      await expect(step(requests.get(A), "start", id)).resolves.toEqual({
        tenant_id: A,
        changed: 1,
        seen: 1,
      });
      await expect(step(randomUUID(), "add", id)).resolves.toEqual({
        outcome: "unknown_anchor",
      });
    });

    it("a job that names one organization with another's request is refused", async () => {
      await expect(
        call(
          "service_role",
          "select tenant_guard.acc2546_step($1, $2, 'add', $3) as data",
          [B, requests.get(A), randomUUID()],
        ),
      ).resolves.toBe("42501");
    });

    it("a signed-in administrator reads and writes only in their own organization", async () => {
      await addRow(B);
      const user = users.get(A);

      await expect(
        call("authenticated", ADD, [A, randomUUID()], { user, tenant: A }),
      ).resolves.toEqual({ tenant_id: A, seen: 1 });

      for (const tenant of [A, B]) {
        await expect(
          call("authenticated", ADD, [B, randomUUID()], { user, tenant }),
        ).resolves.toBe("42501");
      }
    });

    it("each lane refuses the other lane's role, and anon", async () => {
      const user = users.get(A);

      for (const role of ["anon", "service_role"]) {
        await expect(
          call(role, ADD, [A, randomUUID()], { user, tenant: A }),
        ).resolves.toBe("42501");
      }

      for (const role of ["anon", "authenticated"]) {
        await expect(
          call(
            role,
            "select public.acc2546_step($1, 'add', $2) as data",
            [requests.get(A), randomUUID()],
            { user, tenant: A },
          ),
        ).resolves.toBe("42501");
      }
    });

    it("sees no row with the guard unset and refuses another organization's row", async () => {
      const read = `select * from ${LOG}`;
      await db.query(LOG_ROW, [A, randomUUID()]);

      await expect(attempt("tenant_guard", read)).resolves.toEqual({
        code: "",
        count: 0,
      });
      await expect(attempt("tenant_guard", read, [], A)).resolves.toEqual({
        code: "",
        count: 1,
      });
      await expect(attempt("tenant_guard", read, [], B)).resolves.toEqual({
        code: "",
        count: 0,
      });
      await expect(
        attempt("tenant_guard", LOG_ROW, [B, randomUUID()], A),
      ).resolves.toMatchObject({ code: "42501" });
      await expect(
        attempt("tenant_guard", LOG_ROW, [A, randomUUID()], A),
      ).resolves.toEqual({ code: "", count: 1 });
    });
  });

  describe("forward-only states", () => {
    beforeEach(async () => {
      await db.query(FIXTURES);
      await db.query(`drop trigger state_guard on ${table("fx_no_retention")};
        ${stateGuard("fx_no_retention", NO_EXCEPTION_RULE)}
        alter table ${table("fx_no_retention")} add column retention_class text;
        grant select, update on ${table("fx_good")}, ${table("fx_no_retention")} to service_role`);
    });

    const move = async (
      from: string,
      to: string,
      role = "service_role",
      name = "fx_good",
    ) => {
      const id = await addRow(A, { name, status: from });

      return await attempt(
        role,
        `update ${table(name)} set status = $2 where id = $1`,
        [id, to],
      );
    };

    it.each([
      ["draft", "importing"],
      ["importing", "done"],
      ["needs_attention", "importing"],
      ["done", "done"],
    ])("%s to %s is allowed", async (from, to) => {
      await expect(move(from, to)).resolves.toEqual({ code: "", count: 1 });
    });

    it.each([
      ["importing", "draft", "backwards"],
      ["draft", "done", "undeclared"],
      ["done", "importing", "out of a terminal state"],
    ])("%s to %s is refused: %s", async (from, to) => {
      await expect(move(from, to)).resolves.toMatchObject({
        code: "23514",
        detail: `${table("fx_good")} does not declare the move of status from '${from}' to '${to}'.`,
      });
      await expect(move(from, to, "postgres")).resolves.toMatchObject({
        code: "23514",
      });
    });

    it("an exception edge is refused on a table that does not declare it", async () => {
      await expect(
        move("needs_attention", "importing", "service_role", "fx_no_retention"),
      ).resolves.toMatchObject({ code: "23514" });
    });

    it("the guard holds in replica mode and when a later trigger changes the state", async () => {
      const id = await addRow(A, { status: "importing" });
      await db.query("set local session_replication_role = replica");
      await expect(
        attempt(
          "postgres",
          `update ${table("fx_good")} set status = 'draft' where id = $1`,
          [id],
        ),
      ).resolves.toMatchObject({ code: "23514" });
      await db.query("set local session_replication_role = origin");
      await db.query(`create function pg_temp.rewind() returns trigger language plpgsql as
          $$ begin new.status := 'draft'; return new; end $$;
        create trigger zz_rewind before update on ${table("fx_good")}
          for each row execute function pg_temp.rewind()`);
      await expect(
        attempt(
          "postgres",
          `update ${table("fx_good")} set status = 'done' where id = $1`,
          [id],
        ),
      ).resolves.toMatchObject({ code: "23514" });
    });

    it("a guard that names a missing column refuses every update", async () => {
      const id = await addRow(A);
      await db.query(
        `create trigger misnamed after update on ${table("fx_good")} for each row execute function ${STATE_GUARD}('stage', '${STATE_RULE}')`,
      );
      await expect(
        attempt(
          "postgres",
          `update ${table("fx_good")} set status = 'importing' where id = $1`,
          [id],
        ),
      ).resolves.toMatchObject({
        code: "23514",
        detail: `${table("fx_good")} does not declare the move of stage from NULL to NULL.`,
      });
    });
  });

  describe("Retention class", () => {
    it("is the ratified list and the run-evidence class", async () => {
      const { rows } = await db.query(
        "select enumlabel::text as name from pg_enum where enumtypid = $1::regtype order by enumsortorder",
        [`public.${RETENTION_TYPE}`],
      );

      expect(rows).toEqual(
        [
          "final_export",
          "superseded_export",
          "run_staging",
          "unfinished_upload",
          "import_draft",
          "import_file",
          "reversal_prior_values",
          "plan_edit_cell_values",
          "run_evidence",
        ].map((name) => ({ name })),
      );
    });

    it("an artifact without a class, or with an unknown one, is refused", async () => {
      await db.query(FIXTURES);

      const store = `insert into ${table("fx_good")} (tenant_id, environment, retention_class) values ($1, 'production', $2)`;

      await expect(
        attempt(
          "postgres",
          `insert into ${table("fx_good")} (tenant_id, environment) values ($1, 'production')`,
          [A],
        ),
      ).resolves.toMatchObject({ code: "23502" });
      await expect(
        attempt("postgres", store, [A, null]),
      ).resolves.toMatchObject({ code: "23502" });
      await expect(
        attempt("postgres", store, [A, "keep_forever"]),
      ).resolves.toMatchObject({ code: "22P02" });
      await expect(
        attempt("postgres", store, [A, "import_file"]),
      ).resolves.toEqual({ code: "", count: 1 });
    });
  });

  describe("deletion log", () => {
    it("takes an entry and keeps it as written", async () => {
      const artifact = randomUUID();
      await db.query(LOG_ROW, [A, artifact]);

      const [entry] = await logRows();

      expect(entry).toMatchObject({
        artifact_id: artifact,
        artifact_retention_class: "import_file",
        size_bytes: "2048",
        rule_version: 1,
        verification_result: "confirmed_absent",
        retention_class: "run_evidence",
      });

      for (const sql of [
        `update ${LOG} set size_bytes = 1`,
        `delete from ${LOG}`,
        `truncate ${LOG}`,
      ]) {
        await expect(attempt("postgres", sql)).resolves.toMatchObject({
          code: "23514",
        });
      }

      await expect(logRows()).resolves.toEqual([entry]);
    });

    it("takes one entry for each artifact and class, and a retry changes nothing", async () => {
      const artifact = randomUUID();
      const again = `${LOG_ROW} on conflict do nothing`;

      await expect(
        attempt("tenant_guard", LOG_ROW, [A, artifact], A),
      ).resolves.toEqual({ code: "", count: 1 });
      await expect(
        attempt("tenant_guard", LOG_ROW, [A, artifact], A),
      ).resolves.toMatchObject({ code: "23505" });
      await expect(
        attempt("tenant_guard", again, [A, artifact], A),
      ).resolves.toEqual({ code: "", count: 0 });
      await expect(
        attempt(
          "tenant_guard",
          LOG_ROW.replace("'import_file'", "'run_staging'"),
          [A, artifact],
          A,
        ),
      ).resolves.toEqual({ code: "", count: 1 });
    });

    it("has no column that could hold a name or a value", async () => {
      const { rows } = await db.query(
        `select a.attname::text as name, format_type(a.atttypid, null) as type
           from pg_attribute a
          where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped
          order by a.attnum`,
        [LOG],
      );

      expect(rows).toEqual([
        { name: "tenant_id", type: "uuid" },
        { name: "environment", type: "text" },
        { name: "id", type: "uuid" },
        { name: "artifact_id", type: "uuid" },
        { name: "artifact_retention_class", type: RETENTION_TYPE },
        { name: "size_bytes", type: "bigint" },
        { name: "rule_version", type: "integer" },
        { name: "deleted_at", type: "timestamp with time zone" },
        { name: "verified_at", type: "timestamp with time zone" },
        { name: "verification_result", type: "text" },
        { name: "retention_class", type: RETENTION_TYPE },
        { name: "recorded_at", type: "timestamp with time zone" },
      ]);

      for (const [column, value] of [
        ["'production'", "'Smith family donors.csv'"],
        ["'confirmed_absent'", "'Smith family donors.csv'"],
        ["'confirmed_absent'", "'still_present'"],
        ["'run_evidence')", "'import_file')"],
      ] as const) {
        await expect(
          attempt("postgres", LOG_ROW.replace(column, value), [
            A,
            randomUUID(),
          ]),
        ).resolves.toMatchObject({ code: "23514" });
      }
    });
  });

  describe("recovery", () => {
    const definition = async () => {
      const contract = await readPhase30Contract(db);

      const { rows } = await db.query(
        `select pg_get_functiondef('${STATE_GUARD}()'::regprocedure) as body,
          (select jsonb_agg(pg_get_functiondef(p.oid) order by p.proname)
             from pg_proc p where p.oid in (
               'private.imports_deletion_rule_version'::regproc,
               'tenant_guard.sweep_sources'::regproc,
               'tenant_guard.list_sweep_artifacts'::regproc,
               'tenant_guard.sweep_artifact_size'::regproc,
               'tenant_guard.delete_sweep_piece'::regproc,
               'tenant_guard.standing_legal_holds'::regproc,
               'tenant_guard.import_stored_files'::regproc)) as retention_functions,
          (select jsonb_agg(p.field_key || p.surface order by p.field_key, p.surface)
             from public.field_policies p where p.record_type = $1) as fields,
          (select jsonb_agg(pg_get_triggerdef(t.oid) || t.tgenabled::text order by t.tgname)
             from pg_trigger t where t.tgrelid = $2::regclass and not t.tgisinternal) as triggers`,
        [`${PHASE_30_TABLE_PREFIX}deletion_log`, LOG],
      );

      return { contract, rows };
    };

    it("applying the migration again changes nothing and keeps the rows", async () => {
      await db.query(LOG_ROW, [A, randomUUID()]);
      const before = { ...(await definition()), log: await logRows() };
      await db.query(batch(NAME));
      await db.query("reset search_path");

      expect({ ...(await definition()), log: await logRows() }).toEqual(before);
    }, 120_000);

    it("opens Confirm only with its Data Tools check through rollback and replay", async () => {
      const check = async (arity: number, open = false) => {
        const { rows } = await db.query(
          `select n.nspname as schema, p.pronargs as arity,
                  has_function_privilege('anon', p.oid, 'execute') as anon,
                  has_function_privilege('authenticated', p.oid, 'execute') as member,
                  has_function_privilege('service_role', p.oid, 'execute') as worker
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where p.proname = 'confirm_data_import' order by 1`,
        );

        expect(rows).toEqual([
          {
            schema: "public",
            arity,
            anon: false,
            member: open,
            worker: false,
          },
          {
            schema: "tenant_guard",
            arity,
            anon: false,
            member: true,
            worker: false,
          },
        ]);
      };

      await check(8, true);
      await db.query(stepsAfter(PLAN_EDITS).back);
      await check(8);
      await db.query(batch(`rollback_${PLAN_EDITS}`));
      await db.query(batch(`rollback_${XLSX_FILES}`));
      await db.query(batch(`rollback_${EVERY_END}`));
      await check(7);
      await db.query(batch(`rollback_${COLUMNS_STEP}`));
      await check(6);
      await db.query(batch(`rollback_${ONE_HEAVY_JOB}`));
      await check(5);
      await db.query(batch(`rollback_${CONFIRM}`));
      await check(4);
      await db.query(batch(CONFIRM));
      await check(5);
      await db.query(batch(ONE_HEAVY_JOB));
      await check(6);
      await db.query(batch(COLUMNS_STEP));
      await check(7);
      await db.query(batch(EVERY_END));
      await db.query(batch(XLSX_FILES));
      await db.query(batch(PLAN_EDITS));
      await check(8);
      await db.query(stepsAfter(PLAN_EDITS).forward);
      await check(8, true);
    });

    it("the rollback removes the contract, and the migration restores it", async () => {
      const before = await definition();
      await db.query(stepsAfter(PLAN_EDITS).back);
      await db.query(batch(`rollback_${PLAN_EDITS}`));
      await db.query(batch(`rollback_${XLSX_FILES}`));
      await db.query(batch(`rollback_${EVERY_END}`));
      await db.query(batch(`rollback_${COLUMNS_STEP}`));
      await db.query(batch(`rollback_${ONE_HEAVY_JOB}`));
      await db.query(batch(`rollback_${CONFIRM}`));
      await db.query(batch(`rollback_${IMPORT_FILES}`));
      await db.query(batch(`rollback_${LIST_OUTCOMES}`));
      await db.query(batch(`rollback_${ADD_ONLY}`));
      await db.query(batch(`rollback_${MATCHING}`));
      await db.query(batch(`rollback_${LEGAL_HOLD}`));
      await db.query(batch(`rollback_${RETENTION_SWEEP}`));
      await db.query(batch(`rollback_${IMPORTS_LIST}`));
      await db.query(batch(`rollback_${COLUMN_OVERRIDES}`));
      await db.query(batch(`rollback_${FIRE_TIME}`));
      await db.query(batch(`rollback_${HELD_ROWS}`));
      await db.query(batch(`rollback_${REVIEW_PLAN}`));
      await db.query(batch(`rollback_${IMPORT_JOB}`));
      await db.query(batch(`rollback_${IMPORTS}`));
      await db.query(batch(`rollback_${NAMESPACES}`));
      await db.query(batch(`rollback_${SWITCHES}`));

      const left = await db.query(
        "select relname::text as name from pg_class where relkind = 'r' and relname like 'imports\\_migration\\_%'",
      );

      expect(left.rows).toEqual([
        { name: `${PHASE_30_TABLE_PREFIX}deletion_log` },
      ]);
      await db.query(batch(`rollback_${NAME}`));

      const gone = await db.query(
        `select to_regclass($1) as log, to_regtype($2) as class, to_regprocedure($3) as guard,
          (select count(*)::int from public.field_policies where record_type = $4) as fields`,
        [
          LOG,
          `public.${RETENTION_TYPE}`,
          `${STATE_GUARD}()`,
          `${PHASE_30_TABLE_PREFIX}deletion_log`,
        ],
      );

      expect(gone.rows).toEqual([
        { log: null, class: null, guard: null, fields: 0 },
      ]);
      await db.query(batch(NAME));
      await db.query(batch(SWITCHES));
      await db.query(batch(NAMESPACES));
      await db.query(batch(IMPORTS));
      await db.query(batch(IMPORT_JOB));
      await db.query(batch(REVIEW_PLAN));
      await db.query(batch(HELD_ROWS));
      await db.query(batch(FIRE_TIME));
      await db.query(batch(COLUMN_OVERRIDES));
      await db.query(batch(IMPORTS_LIST));
      await db.query(batch(RETENTION_SWEEP));
      await db.query(batch(LEGAL_HOLD));
      await db.query(batch(MATCHING));
      await db.query(batch(ADD_ONLY));
      await db.query(batch(LIST_OUTCOMES));
      await db.query(batch(IMPORT_FILES));
      await db.query(batch(CONFIRM));
      await db.query(batch(ONE_HEAVY_JOB));
      await db.query(batch(COLUMNS_STEP));
      await db.query(batch(EVERY_END));
      await db.query(batch(XLSX_FILES));
      await db.query(batch(PLAN_EDITS));
      await db.query(stepsAfter(PLAN_EDITS).forward);
      await db.query("reset search_path");
      await expect(definition()).resolves.toEqual(before);
    }, 120_000);

    it("the rollback refuses while the log holds a row", async () => {
      await db.query(LOG_ROW, [A, randomUUID()]);
      await expect(
        attempt("postgres", batch(`rollback_${NAME}`)),
      ).resolves.toMatchObject({ code: "P0001" });
      await expect(logRows()).resolves.toHaveLength(1);
    });

    it("the import switches rollback refuses while a switch is recorded", async () => {
      await db.query(
        `insert into public.${PHASE_30_TABLE_PREFIX}global_reversal_changes
           (environment, revision, was_on, is_on, operator_id)
         values ('preview', 1, true, false, gen_random_uuid())`,
      );
      await expect(
        attempt("postgres", batch(`rollback_${SWITCHES}`)),
      ).resolves.toMatchObject({ code: "P0001" });
    });

    it("the source namespaces rollback refuses while a namespace is recorded", async () => {
      await db.query(
        `insert into public.${PHASE_30_TABLE_PREFIX}source_namespaces
           (tenant_id, environment, source_system, installation, mode, registered_by, retention_class)
         values ($1, 'preview', 'sitestacker', 'Main-01', 'live', gen_random_uuid(), 'run_evidence')`,
        [A],
      );
      await expect(
        attempt("postgres", batch(`rollback_${NAMESPACES}`)),
      ).resolves.toMatchObject({ code: "P0001" });
    });

    it("the held rows rollback refuses while a row is held", async () => {
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.${PHASE_30_TABLE_PREFIX}held_rows
           (tenant_id, environment, import_id, plan_revision, row_number, record_id, record_revision, state, prepared_by, retention_class)
         values ($1, 'preview', gen_random_uuid(), 1, 2, gen_random_uuid(), 'r1', 'held', gen_random_uuid(), 'run_staging')`,
        [A],
      );
      await db.query("set local session_replication_role = origin");
      await expect(
        attempt("postgres", batch(`rollback_${HELD_ROWS}`)),
      ).resolves.toMatchObject({ code: "P0001" });
    });

    it.each([
      ["is refused while a check runs", null, "P0001"],
      ["is taken once the check has paused", "authority_lost", ""],
    ] as const)("the fire-time rollback %s", async (_, stopped, code) => {
      await db.query(
        `alter table public.${PHASE_30_TABLE_PREFIX}imports disable trigger user`,
      );
      await db.query(
        `insert into public.${PHASE_30_TABLE_PREFIX}imports
             (tenant_id, environment, id, kind, name, created_by, retention_class,
              status, file_name, file_id, file_type, file_bytes, mapping_version, last_plan_revision,
              checking_revision, checking_operation_id, checking_profile_id, checking_actor_id, checking_started_at,
              checking_stopped)
           values ($1, 'preview', gen_random_uuid(), 'people_import', 'People import', gen_random_uuid(), 'import_draft',
              'checking_file', 'people.csv', gen_random_uuid(), 'csv', 1, 1, 1,
              1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), now(), $2)`,
        [A, stopped],
      );
      await expect(
        attempt("postgres", batch(`rollback_${FIRE_TIME}`)),
      ).resolves.toMatchObject({ code });
    });

    it.each([
      ["a check runs", "checking_file", CHECK_OF_NOW, "P0001"],
      ["a plan waits for Confirm", "ready_to_review", PLAN_OF_ONE, "P0001"],
      ["neither is there", "checking_file", {}, ""],
    ] as const)(
      "the rollback of Confirm's comparison while %s",
      async (_, status, columns, code) => {
        const names = Object.keys(columns);
        const values = Object.values(columns);

        await db.query(stepsAfter(PLAN_EDITS).back);
        await db.query(batch(`rollback_${PLAN_EDITS}`));
        await db.query(batch(`rollback_${XLSX_FILES}`));
        await db.query(batch(`rollback_${EVERY_END}`));
        await db.query(batch(`rollback_${COLUMNS_STEP}`));
        await db.query(batch(`rollback_${ONE_HEAVY_JOB}`));
        await db.query(
          `alter table public.${PHASE_30_TABLE_PREFIX}imports disable trigger user`,
        );
        await db.query(
          `insert into public.${PHASE_30_TABLE_PREFIX}imports
             (${["tenant_id, environment, id, kind, name, created_by, retention_class, status, file_name, file_id, file_type, file_bytes, mapping_version, last_plan_revision", ...names].join(", ")})
           values (${["$1, 'preview', gen_random_uuid(), 'people_import', 'People import', gen_random_uuid(), 'import_draft', $2, 'people.csv', gen_random_uuid(), 'csv', 1, 1, 1", ...values].join(", ")})`,
          [A, status],
        );
        await expect(
          attempt("postgres", batch(`rollback_${CONFIRM}`)),
        ).resolves.toMatchObject({ code });
      },
    );

    const insertConfirmed = async (
      status: string,
      beforeMigration: boolean,
      stopped: string | null,
    ) => {
      await db.query(
        `alter table public.${PHASE_30_TABLE_PREFIX}imports disable trigger user`,
      );
      await db.query(
        `insert into public.${PHASE_30_TABLE_PREFIX}imports
           (tenant_id, environment, id, kind, name, created_by, retention_class,
            status, file_name, file_id, file_type, file_bytes, mapping_version, last_plan_revision,
            plan_revision, plan_started_at, row_count, new_count, needs_fixing_count,
            confirmed_by, confirmed_at, acting_profile_id, acting_needs, file_sha256, plan_sha256,
            schema_version, profile_id, profile_version, mapped_fields, finished_at, importing_stopped,
            written_count, not_written_count${beforeMigration ? "" : ", started_at"})
         values ($1, 'preview', gen_random_uuid(), 'people_import', 'People import', gen_random_uuid(), 'run_evidence',
            $2, 'people.csv', gen_random_uuid(), 'csv', 1, 1, 1,
            1, now(), 1, 1, 0,
            gen_random_uuid(), now(), gen_random_uuid(), '["x"]', repeat('a', 64), repeat('b', 64),
            1, 'people', '1', '[]', case when $2 in ('done', 'needs_attention', 'stopped') then now() end, $3,
            ($2 = 'done')::int, ($2 = 'needs_attention')::int
            ${beforeMigration ? "" : ", case when $2 in ('importing', 'done', 'needs_attention') then now() end"})`,
        [A, status, stopped],
      );
    };

    it.each([
      ["waiting_to_start", null],
      ["importing", null],
      ["stopped", "check_out_of_date"],
      ["done", null],
      ["needs_attention", null],
    ] as const)(
      "the rollback of the one heavy job refuses a confirmed import in %s",
      async (status, stopped) => {
        await db.query(stepsAfter(PLAN_EDITS).back);
        await db.query(batch(`rollback_${PLAN_EDITS}`));
        await db.query(batch(`rollback_${XLSX_FILES}`));
        await db.query(batch(`rollback_${EVERY_END}`));
        await db.query(batch(`rollback_${COLUMNS_STEP}`));
        await insertConfirmed(status, false, stopped);

        await expect(
          attempt("postgres", batch(`rollback_${ONE_HEAVY_JOB}`)),
        ).resolves.toMatchObject({ code: "55000" });
        await expect(
          db.query(
            `select status, started_at from public.${PHASE_30_TABLE_PREFIX}imports where tenant_id = $1`,
            [A],
          ),
        ).resolves.toMatchObject({ rows: [{ status }] });
      },
    );

    it.each(["importing", "done", "needs_attention"])(
      "the one heavy job migration refuses an earlier confirmed import in %s without changes",
      async (status) => {
        await db.query(stepsAfter(PLAN_EDITS).back);
        await db.query(batch(`rollback_${PLAN_EDITS}`));
        await db.query(batch(`rollback_${XLSX_FILES}`));
        await db.query(batch(`rollback_${EVERY_END}`));
        await db.query(batch(`rollback_${COLUMNS_STEP}`));
        await db.query(batch(`rollback_${ONE_HEAVY_JOB}`));
        await insertConfirmed(status, true, null);

        await expect(
          attempt("postgres", batch(ONE_HEAVY_JOB)),
        ).resolves.toMatchObject({ code: "23514" });
        await expect(
          db.query(
            `select status, to_jsonb(i) ? 'started_at' as added from public.${PHASE_30_TABLE_PREFIX}imports i where tenant_id = $1`,
            [A],
          ),
        ).resolves.toMatchObject({ rows: [{ status, added: false }] });
      },
    );

    it.each([null, "authority_lost"])(
      "the fire-time rollback refuses while an import is importing (stopped: %s)",
      async (stopped) => {
        await db.query(stepsAfter(PLAN_EDITS).back);
        await db.query(batch(`rollback_${PLAN_EDITS}`));
        await db.query(batch(`rollback_${XLSX_FILES}`));
        await db.query(batch(`rollback_${EVERY_END}`));
        await db.query(batch(`rollback_${COLUMNS_STEP}`));
        await db.query(batch(`rollback_${ONE_HEAVY_JOB}`));
        await db.query(
          `alter table public.${PHASE_30_TABLE_PREFIX}imports disable trigger user`,
        );
        await db.query(
          `insert into public.${PHASE_30_TABLE_PREFIX}imports
             (tenant_id, environment, id, kind, name, created_by, retention_class,
              status, file_name, file_id, file_type, file_bytes, mapping_version, last_plan_revision,
              plan_revision, row_count, new_count, needs_fixing_count,
              confirmed_by, confirmed_at, acting_profile_id, acting_needs, file_sha256, plan_sha256,
              schema_version, profile_id, profile_version, mapped_fields, importing_stopped)
           values ($1, 'preview', gen_random_uuid(), 'people_import', 'People import', gen_random_uuid(), 'run_evidence',
              'importing', 'people.csv', gen_random_uuid(), 'csv', 1, 1, 1,
              1, 1, 1, 0,
              gen_random_uuid(), now(), gen_random_uuid(), '["x"]', repeat('a', 64), repeat('b', 64),
              1, 'people', '1', '[]', $2)`,
          [A, stopped],
        );
        await expect(
          attempt("postgres", batch(`rollback_${FIRE_TIME}`)),
        ).resolves.toMatchObject({ code: "P0001" });
      },
    );

    it("the import records rollback refuses while an import is recorded", async () => {
      await db.query(
        `insert into public.${PHASE_30_TABLE_PREFIX}imports
           (tenant_id, environment, id, kind, name, created_by, retention_class)
         values ($1, 'preview', gen_random_uuid(), 'people_import', 'People import', gen_random_uuid(), 'import_draft')`,
        [A],
      );
      await expect(
        attempt("postgres", batch(`rollback_${IMPORTS}`)),
      ).resolves.toMatchObject({ code: "P0001" });
    });
  });
});
