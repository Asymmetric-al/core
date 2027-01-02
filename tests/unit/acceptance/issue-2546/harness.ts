import { readFileSync } from "node:fs";

import type { Client } from "pg";
import { z } from "zod";

import { DEFINER_CALLER_CHECK_EXCEPTIONS_PATH } from "../../../../scripts/lib/catalog-definer-and-storage.mjs";
import {
  ANON_DEFINER_ALLOWLIST_PATH,
  AUTHENTICATED_DEFINERS,
  SESSION_CLAIM_REVIEW_PATH,
  TENANT_POLICY_EXCEPTIONS_PATH,
  TENANT_RLS_EXCEPTIONS_PATH,
  callsIntoCommandSchemas,
  evaluateTenantRlsCatalog,
  queryTenantRlsCatalog,
} from "../../../../scripts/verify/tenant-rls-catalog.mjs";

export const PHASE_30_TABLE_PREFIX = "imports_migration_";

export const RETENTION_TYPE = `${PHASE_30_TABLE_PREFIX}retention_class`;
export const STATE_GUARD = `private.${PHASE_30_TABLE_PREFIX}forward_only`;

const REFUSE_CHANGE = "private.refuse_posted_fact_mutation";
const ENVIRONMENTS = ["preview", "production"];
const STATE_COLUMNS = new Set(["state", "status", "stage"]);
const CLIENT_ROLES = new Set(["PUBLIC", "anon", "authenticated"]);

const TRIGGER = {
  afterUpdateRow: 17,
  beforeUpdateDeleteRow: 27,
  beforeTruncate: 34,
};

export interface GlobalScopeTable {
  readonly table: string;
  readonly reason: string;
  readonly appendOnly: boolean;
  readonly stateColumn?: string;
  readonly serverGrants?: readonly string[];
  readonly writers?: readonly string[];
}

export const GLOBAL_SCOPE_TABLES: readonly GlobalScopeTable[] = [
  {
    table: "imports_migration_global_reversal_changes",
    reason:
      "Import reversal can be turned off for every organization at once (decision 42), so a change here has no tenant.",
    appendOnly: true,
    writers: [
      "platform.set_import_reversal_everywhere(p_on boolean, p_expected_revision integer)",
      "private.imports_reversal_everywhere()",
    ],
  },
  {
    table: "imports_migration_global_gate_evidence",
    reason:
      "A one-off proof, such as a release gate or a rehearsal, holds for every organization (decision 43), so its evidence has no tenant.",
    appendOnly: true,
    writers: [
      "platform.record_global_imports_gate_evidence(p_target text, p_gate_id text, p_evidence_reference text)",
      "private.imports_global_evidence_recorded(p_target text, p_gate_id text)",
    ],
  },
  {
    table: "imports_migration_sweep_settings",
    reason:
      "One pause and one mode for each class hold for every organization at once (#2555), so a change here has no tenant.",
    appendOnly: true,
    writers: [
      "platform.change_imports_sweep(p_target text, p_state text, p_reason text, p_expected_revision integer)",
      "private.imports_sweep_modes()",
    ],
  },
  {
    table: "imports_migration_sweep_class_reports",
    reason:
      "It says which classes a finished report-only run has covered, which decides a mode that holds for every organization (#2555).",
    appendOnly: true,
    writers: [
      "private.imports_sweep_modes()",
      "private.record_imports_class_reports(p_classes imports_migration_retention_class[])",
    ],
  },
];

export interface ReviewedHelper {
  readonly helper: string;
  readonly reason: string;
  readonly callers: readonly string[];
}

export const PLATFORM_HELPERS: readonly ReviewedHelper[] = [
  {
    helper: "tenant_guard.imports_switch_states(p_tenant_id uuid)",
    reason:
      "It enters the organization and reads only the switches that name it (AL-2552).",
    callers: ["platform.imports_switches(p_tenant_id uuid)"],
  },
  {
    helper:
      "tenant_guard.write_imports_switch(p_tenant_id uuid, p_operator_id uuid, p_monitor_id text, p_target text, p_on boolean, p_expected_revision integer, p_gates jsonb, p_needs_reversal boolean)",
    reason:
      "It enters the organization, names it in every read and appends one row for it (AL-2552).",
    callers: [
      "platform.change_imports_switch(p_tenant_id uuid, p_target text, p_on boolean, p_expected_revision integer, p_gates jsonb, p_needs_reversal boolean)",
    ],
  },
  {
    helper:
      "tenant_guard.write_imports_gate_evidence(p_tenant_id uuid, p_operator_id uuid, p_target text, p_gate_id text, p_evidence_reference text)",
    reason:
      "It enters the organization, reads nothing and appends one row for it (AL-2552).",
    callers: [
      "platform.record_imports_gate_evidence(p_tenant_id uuid, p_target text, p_gate_id text, p_evidence_reference text)",
    ],
  },
];

const BODY = "lower(p.prosrc || coalesce(pg_get_function_sqlbody(p.oid), ''))";

const STATISTICS_BODIES = {
  analyze_import_rows_once: `
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_stats AS s
                  WHERE s.schemaname = 'public' AND s.tablename = 'imports_migration_staged_rows'
                    AND s.attname = 'import_id' AND s.n_distinct > 0)
     OR NOT EXISTS (SELECT FROM pg_catalog.pg_stats_ext AS x
                     WHERE x.schemaname = 'public' AND x.tablename = 'imports_migration_staged_rows'
                       AND x.dependencies IS NOT NULL) THEN
    ANALYZE (SKIP_LOCKED) public.imports_migration_staged_rows
      (tenant_id, environment, import_id, plan_revision, row_number, position, planned, content_key, file_source_id, address_key, household_key);
  END IF;
END `,
  analyze_import_effects_once: `
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_stats AS s
                  WHERE s.schemaname = 'public' AND s.tablename = 'imports_migration_import_effects'
                    AND s.attname = 'import_id' AND s.n_distinct > 0)
     OR NOT EXISTS (SELECT FROM pg_catalog.pg_stats_ext AS x
                     WHERE x.schemaname = 'public' AND x.tablename = 'imports_migration_import_effects'
                       AND x.dependencies IS NOT NULL) THEN
    ANALYZE (SKIP_LOCKED) public.imports_migration_import_effects
      (tenant_id, environment, import_id, row_number, ordinal, kind, record_id, field_key, item_id, parent_id, write_order);
  END IF;
END;
`,
};

const CATALOG_SQL = `
with recursive tables as (
  select c.oid, n.nspname as schema, c.relname as name,
         case when c.relispartition then 'partition' else c.relkind::text end as kind,
         c.relrowsecurity as rls, c.relforcerowsecurity as forced,
         coalesce(obj_description(c.oid, 'pg_class'), '') as comment
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p', 'v', 'm', 'f') and starts_with(c.relname, $1)
), readers as (
  select t.oid, t.name as source, null::boolean as owned from tables t
  union
  select w.ev_class, s.source,
         coalesce(s.owned, not coalesce((select o.option_value::boolean
           from pg_options_to_table(v.reloptions) o
          where o.option_name = 'security_invoker'), false))
    from readers s
    join pg_depend d on d.refclassid = 'pg_class'::regclass and d.refobjid = s.oid
     and d.classid = 'pg_rewrite'::regclass
    join pg_rewrite w on w.oid = d.objid
    join pg_class v on v.oid = w.ev_class
), views as (
  select c.relname as name, jsonb_agg(distinct s.source) as tables,
         coalesce(bool_or(s.owned), false) as owned
    from readers s join pg_class c on c.oid = s.oid
   where c.relkind in ('v', 'm')
   group by c.relname
)
select jsonb_build_object(
  'tables', coalesce((select jsonb_agg(jsonb_build_object(
    'schema', t.schema, 'name', t.name, 'kind', t.kind, 'rls', t.rls, 'forced', t.forced,
    'comment', t.comment,
    'columns', (select jsonb_agg(jsonb_build_object(
        'name', a.attname, 'type', format_type(a.atttypid, null), 'required', a.attnotnull,
        'defaulted', a.atthasdef) order by a.attnum)
      from pg_attribute a where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped),
    'key', coalesce((select jsonb_agg(a.attname order by k.position)
      from pg_constraint c cross join unnest(c.conkey) with ordinality k(attnum, position)
      join pg_attribute a on a.attrelid = t.oid and a.attnum = k.attnum
      where c.conrelid = t.oid and c.contype = 'p'), '[]'),
    'checks', coalesce((select jsonb_agg(jsonb_build_object(
        'columns', (select jsonb_agg(a.attname) from pg_attribute a
          where a.attrelid = t.oid and a.attnum = any (c.conkey)),
        'text', pg_get_constraintdef(c.oid)))
      from pg_constraint c where c.conrelid = t.oid and c.contype = 'c'), '[]'),
    'parents', coalesce((select jsonb_agg(jsonb_build_object(
        'table', p.relname,
        'pairs', (select jsonb_agg(child.attname || '>' || parent.attname)
          from unnest(c.conkey, c.confkey) k(here, there)
          join pg_attribute child on child.attrelid = c.conrelid and child.attnum = k.here
          join pg_attribute parent on parent.attrelid = c.confrelid and parent.attnum = k.there)))
      from pg_constraint c join pg_class p on p.oid = c.confrelid
      where c.conrelid = t.oid and c.contype = 'f'), '[]'),
    'uncounted', exists (select from pg_constraint c where c.confrelid = t.oid and c.contype = 'f')
      and exists (select from pg_index i join pg_attribute a on a.attrelid = t.oid and a.attnum = any (i.indkey)
                   where i.indrelid = t.oid and i.indisprimary and a.attname = 'row_number')
      and (select count(*) from pg_index i
            where i.indrelid = t.oid and i.indpred is null
              and (select array_agg(a.attname::text order by k.position)
                     from unnest(i.indkey::int2[]) with ordinality k(attnum, position)
                     join pg_attribute a on a.attrelid = t.oid and a.attnum = k.attnum
                    where k.position <= 3) = '{tenant_id,environment,import_id}') > 1
      and not exists (select from pg_statistic_ext s
                       where s.stxrelid = t.oid and 'f' = any (s.stxkind)
                         and (select array_agg(a.attname::text) from pg_attribute a
                               where a.attrelid = t.oid and a.attnum = any (s.stxkeys::int2[]))
                             @> '{tenant_id,environment,import_id}'),
    'grants', coalesce((select jsonb_agg(distinct jsonb_build_object(
        'role', case when g.grantee = 0 then 'PUBLIC' else g.grantee::regrole::text end,
        'privilege', g.privilege_type))
      from (select a.grantee, a.privilege_type from pg_class c, aclexplode(c.relacl) a
             where c.oid = t.oid and a.grantee <> c.relowner
            union all
            select a.grantee, a.privilege_type from pg_class c
              join pg_attribute col on col.attrelid = c.oid, aclexplode(col.attacl) a
             where c.oid = t.oid and a.grantee <> c.relowner) g), '[]'),
    'policies', coalesce((select jsonb_agg(jsonb_build_object(
        'name', p.polname, 'command', p.polcmd, 'permissive', p.polpermissive,
        'roles', p.polroles::regrole[]::text,
        'using', pg_get_expr(p.polqual, p.polrelid),
        'check', pg_get_expr(p.polwithcheck, p.polrelid)))
      from pg_policy p where p.polrelid = t.oid), '[]'),
    'triggers', coalesce((select jsonb_agg(jsonb_build_object(
        'function', n.nspname || '.' || f.proname, 'type', g.tgtype,
        'always', g.tgenabled = 'A', 'narrowed', g.tgattr::text <> '' or g.tgqual is not null,
        'moved', g.tgattr::text = '' and pg_get_triggerdef(g.oid) like format(
          '%% FOR EACH ROW WHEN ((old.%1$I IS DISTINCT FROM new.%1$I)) EXECUTE FUNCTION %%',
          split_part(encode(g.tgargs, 'escape'), '\\000', 1)),
        'args', to_jsonb(string_to_array(encode(g.tgargs, 'escape'), '\\000'))))
      from pg_trigger g join pg_proc f on f.oid = g.tgfoid
      join pg_namespace n on n.oid = f.pronamespace
      where g.tgrelid = t.oid and not g.tgisinternal), '[]')
  ) order by t.name) from tables t), '[]'),
  'views', coalesce((select jsonb_agg(to_jsonb(v)) from views v), '[]'),
  'functions', (select jsonb_agg(jsonb_build_object(
      'name', n.nspname || '.' || p.proname,
      'signature', format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)),
      'schema', n.nspname, 'owner', p.proowner::regrole::text, 'definer', p.prosecdef,
      'trigger', p.prorettype = 'trigger'::regtype,
      'body', ${BODY},
      'statisticsOnly', case when n.nspname = 'private' and $2::jsonb ? p.proname then
        p.pronargs = 0 and p.prorettype = 'void'::regtype
        and p.prolang = (select oid from pg_language where lanname = 'plpgsql')
        and p.prosecdef and p.proowner = 'postgres'::regrole
        and p.proconfig = array['search_path=""'] and p.prosrc = $2::jsonb ->> p.proname
        and (select array_agg(a.grantee::regrole::text order by a.grantee::regrole::text)
               from aclexplode(p.proacl) a) = array['postgres', 'tenant_guard']
        else false end is true,
      'comment', coalesce(obj_description(p.oid, 'pg_proc'), '')
    ) order by n.nspname, p.proname)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema')
     and (n.nspname = 'tenant_guard'
       or strpos(${BODY}, $1) > 0
       or strpos(${BODY}, 'tenant_guard') > 0
       or exists (select from views v where strpos(${BODY}, v.name) > 0)))
) as catalog`;

const tableSchema = z.object({
  schema: z.string(),
  name: z.string(),
  kind: z.string(),
  rls: z.boolean(),
  forced: z.boolean(),
  comment: z.string(),
  columns: z.array(
    z.object({
      name: z.string(),
      type: z.string(),
      required: z.boolean(),
      defaulted: z.boolean(),
    }),
  ),
  key: z.array(z.string()),
  checks: z.array(
    z.object({ columns: z.array(z.string()).nullable(), text: z.string() }),
  ),
  parents: z.array(z.object({ table: z.string(), pairs: z.array(z.string()) })),
  uncounted: z.boolean(),
  grants: z.array(z.object({ role: z.string(), privilege: z.string() })),
  policies: z.array(
    z.object({
      name: z.string(),
      command: z.string(),
      permissive: z.boolean(),
      roles: z.string(),
      using: z.string().nullable(),
      check: z.string().nullable(),
    }),
  ),
  triggers: z.array(
    z.object({
      function: z.string(),
      type: z.number(),
      always: z.boolean(),
      narrowed: z.boolean(),
      moved: z.boolean(),
      args: z.array(z.string()),
    }),
  ),
});

const functionSchema = z.object({
  name: z.string(),
  signature: z.string(),
  schema: z.string(),
  owner: z.string(),
  definer: z.boolean(),
  trigger: z.boolean(),
  statisticsOnly: z.boolean(),
  body: z.string(),
  comment: z.string(),
});

const catalogSchema = z.object({
  tables: z.array(tableSchema),
  views: z.array(
    z.object({
      name: z.string(),
      tables: z.array(z.string()),
      owned: z.boolean(),
    }),
  ),
  functions: z.array(functionSchema),
});

const stateRuleSchema = z.strictObject({
  states: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).min(2),
  forward: z.array(z.string()).min(1),
  terminal: z.array(z.string()).min(1),
  exceptions: z.array(z.string()).optional(),
});

type Table = z.infer<typeof tableSchema>;

type Routine = z.infer<typeof functionSchema>;

type StateRule = z.infer<typeof stateRuleSchema>;

export interface Phase30Contract {
  readonly tables: readonly string[];
  readonly functions: readonly string[];
  readonly problems: Readonly<Record<string, readonly string[]>>;
}

const jsonFile = (file: string) =>
  z.record(z.string(), z.json()).parse(JSON.parse(readFileSync(file, "utf-8")));

const literals = (text: string) =>
  [...text.matchAll(/'([^']*)'/g)].map(([, value = ""]) => value).sort();

const same = (left: readonly string[], right: readonly string[]) =>
  JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());

const MEMBERSHIP =
  /^CHECK \(\(\w+ = ANY \(ARRAY\[((?:'\w+'::text(?:, )?)+)\]\)\)\)$/;

function allowedValues(table: Table, column: string) {
  const own = table.checks.filter(
    (check) => check.columns?.length === 1 && check.columns[0] === column,
  );

  return own.flatMap(({ text }) => {
    const members = MEMBERSHIP.exec(text)?.[1];

    return members === undefined ? [text] : literals(members);
  });
}

export function stateRuleProblems(text: string): string[] {
  let value: unknown;

  try {
    value = JSON.parse(text);
  } catch {
    return ["the state rule is not JSON"];
  }

  const parsed = stateRuleSchema.safeParse(value);

  if (!parsed.success) {
    return ["the state rule is malformed"];
  }

  const rule: StateRule = parsed.data;
  const order = new Map(rule.states.map((state, index) => [state, index]));
  const problems: string[] = [];
  const leaves = new Set<string>();

  const readMoves = (moves: readonly string[], forward: boolean) => {
    for (const move of moves) {
      const [from = "", to = "", ...rest] = move.split(">");
      const start = order.get(from);
      const end = order.get(to);

      if (start === undefined || end === undefined || rest.length > 0) {
        problems.push(`the move ${move} names an undeclared state`);
      } else if (forward ? end <= start : end >= start) {
        problems.push(
          `the move ${move} is declared as ${forward ? "forward" : "an exception"} and is not`,
        );
      } else {
        leaves.add(from);
      }
    }
  };

  readMoves(rule.forward, true);
  readMoves(rule.exceptions ?? [], false);

  if (order.size !== rule.states.length) {
    problems.push("the state rule repeats a state");
  }

  if (
    !same(
      rule.terminal,
      rule.states.filter((state) => !leaves.has(state)),
    )
  ) {
    problems.push("the terminal states are not the states without a move");
  }

  return problems;
}

function stateGuardProblems(table: Table, declared?: string): string[] {
  const columns = new Set(
    table.columns
      .map((column) => column.name)
      .filter((name) => STATE_COLUMNS.has(name)),
  );

  if (declared !== undefined) {
    columns.add(declared);
  }

  const guards = table.triggers.filter(
    (trigger) => trigger.function === STATE_GUARD,
  );

  const problems = [...columns].flatMap((name) =>
    guards.some((guard) => guard.args[0] === name)
      ? []
      : [`${name} has no forward-only guard`],
  );

  for (const guard of guards) {
    const [name = "", rule = ""] = guard.args;
    const column = table.columns.find((candidate) => candidate.name === name);

    if (
      guard.type !== TRIGGER.afterUpdateRow ||
      !guard.always ||
      (guard.narrowed && !guard.moved)
    ) {
      problems.push(`the guard on ${name} does not run after every update`);
    }

    if (column?.required !== true) {
      problems.push(`the guarded column ${name} is missing or optional`);
    }

    const ruleProblems = stateRuleProblems(rule);
    problems.push(...ruleProblems);

    if (
      ruleProblems.length === 0 &&
      !same(
        stateRuleSchema.parse(JSON.parse(rule)).states,
        allowedValues(table, name),
      )
    ) {
      problems.push(`the check on ${name} and its state rule differ`);
    }
  }

  return problems;
}

function appendOnlyProblems(table: Table): string[] {
  const refuses = (type: number) =>
    table.triggers.some(
      (trigger) =>
        trigger.function === REFUSE_CHANGE &&
        trigger.type === type &&
        trigger.always &&
        !trigger.narrowed,
    );

  return refuses(TRIGGER.beforeUpdateDeleteRow) &&
    refuses(TRIGGER.beforeTruncate)
    ? []
    : ["is declared append-only and can be changed"];
}

function scopeProblems(table: Table, globalTables: ReadonlySet<string>) {
  const problems: string[] = [];

  const environment = table.columns.find(
    (column) => column.name === "environment",
  );

  if (
    environment?.required !== true ||
    environment.type !== "text" ||
    !same(allowedValues(table, "environment"), ENVIRONMENTS)
  ) {
    problems.push("has no required environment");
  }

  for (const parent of table.parents) {
    if (!parent.table.startsWith(PHASE_30_TABLE_PREFIX)) {
      continue;
    }

    const scope = globalTables.has(parent.table)
      ? ["environment>environment"]
      : ["tenant_id>tenant_id", "environment>environment"];

    if (!scope.every((pair) => parent.pairs.includes(pair))) {
      problems.push(`the key to ${parent.table} does not carry its scope`);
    }
  }

  return problems;
}

const declaredGrants = (comment: string, table: string) =>
  [
    ...comment.matchAll(
      /tenant_guard grants: ([A-Z]+(?:, [A-Z]+)*) on public\.([a-z0-9_]+)/g,
    ),
  ].flatMap((match) =>
    match[2] === table ? (match[1] ?? "").split(", ") : [],
  );

function grantProblems(
  table: Table,
  lane: ReadonlySet<Routine>,
  serverGrants: readonly string[],
): string[] {
  const declaredByFunctions = [...lane].flatMap((routine) =>
    declaredGrants(routine.comment, table.name),
  );

  const declared = new Set([
    ...declaredGrants(table.comment, table.name).filter(
      (privilege) => privilege !== "DELETE",
    ),
    ...declaredByFunctions,
  ]);

  const problems: string[] = [];
  const held = new Set<string>();

  for (const { role, privilege } of table.grants) {
    if (CLIENT_ROLES.has(role)) {
      problems.push(`${role} holds ${privilege}`);
    } else if (role === "tenant_guard") {
      held.add(privilege);
    } else if (!serverGrants.includes(`${role} ${privilege}`)) {
      problems.push(`${role} holds ${privilege} without a declaration`);
    }
  }

  const usable = [...declared].every((privilege) =>
    ["SELECT", "INSERT", "UPDATE", "DELETE"].includes(privilege),
  );

  if (!usable || !same([...held], [...declared])) {
    problems.push("tenant_guard does not hold exactly what is declared");
  }

  return problems;
}

function tenantProblems(table: Table): string[] {
  const problems: string[] = [];

  const tenant = table.columns.find((column) => column.name === "tenant_id");

  if (tenant?.required !== true) {
    problems.push("has no required tenant and is not on the global list");
  }

  if (table.key[0] !== "tenant_id") {
    problems.push("its primary key does not start with the tenant");
  }

  const condition =
    /^\(tenant_id = (?:tenant_guard\.current_tenant_id\(\)|\( SELECT tenant_guard\.current_tenant_id\(\) AS current_tenant_id\))\)$/;

  const [policy, ...others] = table.policies;

  if (
    policy?.name !== "tenant_guard_isolation" ||
    policy.command !== "*" ||
    !policy.permissive ||
    policy.roles !== "{tenant_guard}" ||
    !condition.test(policy.using ?? "") ||
    !condition.test(policy.check ?? "") ||
    others.length > 0
  ) {
    problems.push("tenant_guard_isolation is not its one policy");
  }

  const retention = table.columns.find(
    (column) => column.name === "retention_class",
  );

  if (
    retention?.required !== true ||
    retention.type !== RETENTION_TYPE ||
    retention.defaulted
  ) {
    problems.push("has no required retention class");
  }

  return problems;
}

function gateFailures(snapshot: unknown) {
  return z
    .looseObject({
      failures: z.array(
        z.looseObject({
          code: z.string(),
          table: z.string().optional(),
          function: z.string().optional(),
        }),
      ),
    })
    .parse(
      evaluateTenantRlsCatalog(
        snapshot,
        jsonFile(TENANT_RLS_EXCEPTIONS_PATH),
        jsonFile(ANON_DEFINER_ALLOWLIST_PATH),
        jsonFile(TENANT_POLICY_EXCEPTIONS_PATH),
        undefined,
        undefined,
        undefined,
        undefined,
        jsonFile(SESSION_CLAIM_REVIEW_PATH),
        AUTHENTICATED_DEFINERS,
        undefined,
        jsonFile(DEFINER_CALLER_CHECK_EXCEPTIONS_PATH),
      ),
    ).failures;
}

function laneFunctions(
  routines: readonly Routine[],
  reading: readonly Routine[],
): ReadonlySet<Routine> {
  const lane = new Set(
    reading.filter((routine) => routine.schema === "tenant_guard"),
  );

  const calls = new Map(
    routines.map((routine) => [
      routine,
      z.array(z.string()).parse(callsIntoCommandSchemas(routine.body)),
    ]),
  );

  for (const { name } of lane) {
    for (const [caller, called] of calls) {
      if (called.includes(name)) {
        lane.add(caller);
      }
    }
  }

  return lane;
}

const runsAsOwner = (routine: Routine) =>
  routine.definer && routine.owner !== "tenant_guard";

const guardCalls = (routine: Routine) =>
  z
    .array(z.string())
    .parse(callsIntoCommandSchemas(routine.body))
    .filter((name) => name.startsWith("tenant_guard."));

const callsOnlyGuarded = (
  caller: Routine,
  routines: readonly Routine[],
  reviewed: readonly ReviewedHelper[],
) =>
  guardCalls(caller).every((name) => {
    const called = routines.filter((routine) => routine.name === name);

    return (
      called.length > 0 &&
      called.every(
        (routine) =>
          (routine.definer && routine.owner === "tenant_guard") ||
          reviewed.some(
            ({ helper, callers }) =>
              helper === routine.signature &&
              callers.includes(caller.signature),
          ),
      )
    );
  });

function staleHelpers(
  routines: readonly Routine[],
  reviewed: readonly ReviewedHelper[],
): ReadonlyMap<string, string[]> {
  const bySignature = new Map(
    routines.map((routine) => [routine.signature, routine]),
  );

  const stale = new Map<string, string[]>();

  for (const { helper, callers } of reviewed) {
    const found = bySignature.get(helper);

    if (found === undefined) {
      stale.set(helper, ["is on the reviewed helper list and does not exist"]);
      continue;
    }

    for (const signature of callers) {
      const caller = bySignature.get(signature);

      if (caller === undefined || !guardCalls(caller).includes(found.name)) {
        stale.set(`${helper} for ${signature}`, [
          "is on the reviewed helper list and is not called by it",
        ]);
      }
    }
  }

  return stale;
}

const wordsOf = (body: string) => new Set(body.match(/[\w$]+/g));

export const denyByDefaultTables = () =>
  z
    .looseObject({ entries: z.array(z.looseObject({ table: z.string() })) })
    .parse(jsonFile(TENANT_RLS_EXCEPTIONS_PATH))
    .entries.map((entry) => entry.table);

export async function readPhase30Contract(
  db: Client,
  globalScope: readonly GlobalScopeTable[] = GLOBAL_SCOPE_TABLES,
  reviewedHelpers: readonly ReviewedHelper[] = PLATFORM_HELPERS,
): Promise<Phase30Contract> {
  const result = await db.query(CATALOG_SQL, [
    PHASE_30_TABLE_PREFIX,
    JSON.stringify(STATISTICS_BODIES),
  ]);

  const { tables, views, functions } = z
    .object({ catalog: catalogSchema })
    .parse(result.rows[0]).catalog;

  const gateResult: unknown = await queryTenantRlsCatalog(db, {
    rowMode: "array",
  });

  const { rows } = z
    .object({ rows: z.tuple([z.tuple([z.string()])]) })
    .parse(gateResult);

  const failures = gateFailures(JSON.parse(rows[0][0]));

  const denyByDefault = new Set(denyByDefaultTables());

  const globals = new Map(globalScope.map((entry) => [entry.table, entry]));
  const globalNames = new Set(globals.keys());
  const problems = new Map<string, string[]>();

  const routines = functions.filter(
    (routine) => !routine.trigger || routine.definer,
  );

  const reached = new Map(
    routines.map((routine) => {
      const words = wordsOf(routine.body);

      const throughViews = views
        .filter((view) => words.has(view.name))
        .flatMap((view) => view.tables);

      return [
        routine,
        new Set([
          ...tables
            .map((table) => table.name)
            .filter((name) => words.has(name)),
          ...throughViews,
        ]),
      ] as const;
    }),
  );

  const reading = routines.filter(
    (routine) =>
      (reached.get(routine)?.size ?? 0) > 0 ||
      ((runsAsOwner(routine) || routine.schema === "tenant_guard") &&
        routine.body.includes(PHASE_30_TABLE_PREFIX)),
  );

  const lane = laneFunctions(routines, reading);

  for (const table of tables) {
    const entry = globals.get(table.name);

    const found =
      table.schema === "public" && table.kind === "r"
        ? []
        : ["is not a plain table in public"];

    problems.set(table.name, [
      ...found,
      ...failures
        .filter((failure) =>
          [table.name, `${table.schema}.${table.name}`].includes(
            failure.table ?? "",
          ),
        )
        .map((failure) => failure.code),
      ...(denyByDefault.has(table.name)
        ? ["is on the deny-by-default list"]
        : []),
      ...scopeProblems(table, globalNames),
      ...(table.uncounted
        ? ["has no statistics about the columns of an import together"]
        : []),
      ...stateGuardProblems(table, entry?.stateColumn),
      ...grantProblems(table, lane, entry?.serverGrants ?? []),
      ...(entry === undefined
        ? tenantProblems(table)
        : [
            ...(table.rls ? [] : ["RLS_DISABLED"]),
            ...(table.forced ? [] : ["FORCE_MISSING"]),
            ...(entry.appendOnly ? appendOnlyProblems(table) : []),
          ]),
    ]);
  }

  for (const name of globalNames) {
    if (!tables.some((table) => table.name === name)) {
      problems.set(name, ["is on the global list and does not exist"]);
    }
  }

  for (const routine of new Set([...lane, ...reading])) {
    const reaches = [...(reached.get(routine) ?? [])];

    const platformCaller =
      routine.schema === "platform" &&
      reaches.length === 0 &&
      !routine.body.includes(PHASE_30_TABLE_PREFIX);

    const reviewed =
      platformCaller && callsOnlyGuarded(routine, routines, reviewedHelpers);

    const guarded =
      routine.definer && !reviewed
        ? routine.owner === "tenant_guard"
        : lane.has(routine);

    const words = wordsOf(routine.body);

    const owned = views.some((view) => view.owned && words.has(view.name));

    const declared =
      reaches.length > 0 &&
      reaches.every((name) =>
        globals.get(name)?.writers?.includes(routine.signature),
      );

    let problem = "holds the Phase 30 prefix without a table this check knows";

    if (reaches.length > 0) {
      problem = "does not run as tenant_guard";
    } else if (platformCaller) {
      problem = "calls a helper that is not reviewed for it";
    }

    problems.set(routine.signature, [
      ...failures
        .filter((failure) => failure.function === routine.signature)
        .map((failure) => failure.code),
      ...(guarded || declared || routine.statisticsOnly ? [] : [problem]),
      ...(owned ? ["reads a view that runs as its owner"] : []),
    ]);
  }

  for (const [entry, found] of staleHelpers(routines, reviewedHelpers)) {
    problems.set(entry, found);
  }

  return {
    tables: tables.map((table) => table.name),
    functions: [...lane].map((routine) => routine.signature).sort(),
    problems: Object.fromEntries(problems),
  };
}
