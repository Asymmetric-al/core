import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { expect } from "vitest";
import { z } from "zod";

import {
  asServiceWithin,
  databaseWorld,
  LEDGER,
  TABLE,
} from "../issue-2547/database-world";
import type { Answer } from "../issue-2547/harness";
import {
  giveImportRights,
  removeImportRights,
} from "../issue-2543/import-rights";
import { needSchema } from "../../../../packages/api/src/admin/imports-migration/import-records";
import { dataToolsTestSchema } from "../shared/data-tools-commands";
import { staffTenant } from "../issue-2552/harness";
import type { Arguments, Caller } from "../issue-2552/harness";
import {
  createProviderSession,
  fixtureSessionId,
} from "../shared/provider-session";
import type { World } from "./harness";

export const RECORDS = [
  "imports",
  "uploads",
  "import_steps",
  "import_activity",
  "mapping_versions",
  "plan_revisions",
  "staged_rows",
  "plan_decisions",
  "held_review_requests",
  "held_rows",
  "held_reviews",
  "row_outcomes",
  "row_duplicates",
  "left_out_fields",
  "import_effects",
  "reversal_prior_values",
  "import_reversals",
  "reversal_items",
  "reversal_outcomes",
  "reversal_steps",
  "job_turns",
].map((name) => `public.imports_migration_${name}`);

const REVIEW_RECORDS = [
  "public.imports_migration_plan_edit_values",
  "public.imports_migration_plan_edits",
  "public.imports_migration_review_counts",
];

const SWEEP_RECORDS = [
  "public.imports_migration_storage_holds",
  "public.imports_migration_legal_hold_releases",
  "public.imports_migration_legal_holds",
  "public.imports_migration_sweep_findings",
  "public.imports_migration_sweep_runs",
  "public.imports_migration_deletion_log",
];

const refusalOf = (error: unknown) =>
  z.object({ code: z.string(), message: z.string() }).parse(error);

export const codeOf = (error: unknown) => refusalOf(error).code;

export { FOLLOWED_IMPORT } from "./harness";

export interface Member {
  readonly user: string;
  readonly tenant: string;
  readonly assignment?: string;
}

export const assignmentOf = ({ user, assignment = "" }: Member) => ({
  assignmentId: assignment,
  userId: user,
});

const idSchema = z.object({ id: z.string() });

export async function addMember(
  db: Client,
  tenant: string,
  {
    kind = "staff",
    admin = false,
    active = true,
    dataTools = admin,
  }: {
    kind?: string;
    admin?: boolean;
    active?: boolean;
    dataTools?: boolean;
  } = {},
): Promise<Member> {
  const user = randomUUID();
  await db.query("insert into auth.users (id) values ($1)", [user]);
  await db.query("delete from authz.memberships where user_id = $1", [user]);

  const { rows } = await db.query(
    "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ($1, $2, $3, $4, $5, $6) returning id",
    [
      user,
      tenant,
      kind,
      kind === "staff" ? "development" : null,
      admin,
      active,
    ],
  );

  if (dataTools) {
    await giveImportRights(db, user, tenant);
  }

  return { user, tenant, assignment: idSchema.parse(rows[0]).id };
}

export async function linkRecord(
  db: Client,
  tenant: string,
  user: string,
  level: string,
) {
  const party = randomUUID();

  await db.query(
    `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source)
     values ($1, $2, 'Own record', 'Friend', $3, 'manual')`,
    [party, tenant, level],
  );

  await db.query(
    `insert into public.account_links (tenant_id, user_id, party_id, linked_via)
     values ($1, $2, $3, 'account_claim')`,
    [tenant, user, party],
  );
}

export async function callAs(
  db: Client,
  member: Member | string,
  name: string,
  args: Arguments,
  schema = dataToolsTestSchema(name),
) {
  const { user, tenant, assignment }: Member =
    member instanceof Object ? member : { user: member, tenant: "" };

  const session =
    tenant === ""
      ? await createProviderSession(db, user)
      : await fixtureSessionId(db, "authenticated", user, tenant);

  await db.query("savepoint rpc");

  try {
    await db.query(
      "select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true), set_config('app.current_tenant_id', '', true)",
      [
        JSON.stringify({
          sub: user,
          role: "authenticated",
          aal: "aal2",
          session_id: session ?? "",
        }),
        tenant === ""
          ? ""
          : JSON.stringify({
              "x-asym-tenant": tenant,
              "x-asym-assignment": assignment,
            }),
      ],
    );
    await db.query("set local role authenticated");

    const names = Object.keys(args)
      .map((key, index) => `${key} => $${index + 1}`)
      .join(", ");

    const { rows } = await db.query(
      `select ${schema}.${name}(${names}) as data`,
      Object.values(args).map((value) =>
        Array.isArray(value) ? JSON.stringify(value) : value,
      ),
    );

    await db.query("reset role");
    await db.query("release savepoint rpc");

    return z.object({ data: z.json() }).parse(rows[0]);
  } catch (error) {
    await db.query("rollback to savepoint rpc");

    return refusalOf(error);
  }
}

export type Step = (client: Client) => Promise<Answer>;

export async function inOrder<One, Other>(
  {
    first,
    second,
    watcher,
    end = "commit",
  }: {
    readonly first: Client;
    readonly second: Client;
    readonly watcher: Client;
    readonly end?: "commit" | "rollback";
  },
  one: (client: Client) => Promise<One>,
  other: (client: Client) => Promise<Other>,
): Promise<readonly [One, Other]> {
  const { rows } = await second.query("select pg_backend_pid() as pid");
  const { pid } = z.object({ pid: z.number() }).parse(rows[0]);

  await first.query("begin");
  const answer = await one(first);
  await second.query("begin");
  const waiting = other(second);

  await expect
    .poll(async () => {
      const blocked = await watcher.query(
        "select cardinality(pg_blocking_pids($1)) as blockers",
        [pid],
      );

      return z.object({ blockers: z.number() }).parse(blocked.rows[0]).blockers;
    })
    .toBeGreaterThan(0);

  await first.query(end);
  const late = await waiting;
  await second.query("commit");

  return [answer, late];
}

const trailSchema = z.array(
  z.object({
    tenant_id: z.string(),
    target: z.string(),
    revision: z.number(),
    was_on: z.boolean(),
    is_on: z.boolean(),
    operator_id: z.string().nullable(),
    monitor_id: z.string().nullable(),
    checked_gates: z.array(z.string()),
  }),
);

export interface RealWorld extends World {
  readonly staffOf: (tenant: string) => Member;
}

interface BatchState {
  readonly state: string;
  readonly phase: string | null;
}

const ACTIVE_BATCH: BatchState = { state: "committing", phase: "apply" };

export const SEALED = { p_digest: "a".repeat(64), p_expected: {} };

export async function addBatch(
  db: Client,
  { tenant, user, assignment }: Member,
  { state, phase }: BatchState = ACTIVE_BATCH,
) {
  const id = randomUUID();

  await db.query(
    `insert into private.import_batches
       (id, tenant_id, source, request_id, object_key, created_by, actor_id, assignment_id, state, phase, digest, expected,
        committed_at, reverse_until)
     values ($1::uuid, $2::uuid, 'sitestacker', $1::uuid,
             $2::uuid::text || '/' || $1::uuid::text || '/input.ndjson', $3, $3, $4, $5, $6, $7, $8,
             case when $5 = 'committed' then now() end, case when $5 = 'committed' then now() + interval '30 days' end)`,
    [
      id,
      tenant,
      user,
      assignment,
      state,
      phase,
      SEALED.p_digest,
      SEALED.p_expected,
    ],
  );

  return id;
}

const holdsSchema = z.array(
  z.object({
    plan_revision: z.number(),
    row_number: z.number(),
    record_id: z.string(),
    record_revision: z.string(),
    state: z.string(),
    prepared_by: z.string(),
  }),
);

const reviewsSchema = z.array(
  z.object({
    plan_revision: z.number(),
    row_number: z.number(),
    operation_id: z.string(),
    import_revision: z.number(),
    decision: z.string(),
    outcome: z.string(),
    actor_id: z.string(),
    reviewed_at: z.date().transform((moment) => moment.toISOString()),
  }),
);

const duplicatesSchema = z.array(
  z.object({
    row_number: z.number(),
    duplicate_id: z.string().nullable(),
    duplicate_kind: z.string().nullable(),
    other_record_id: z.string().nullable(),
  }),
);

const activitySchema = z.array(
  z.object({
    sequence: z.number(),
    activity: z.string(),
    operation_id: z.string(),
    actor_id: z.string(),
    import_revision: z.number().nullable(),
  }),
);

const auditSchema = z.array(
  z.object({
    id: z.string(),
    action: z.string(),
    actor: z.string(),
    facts: z.json(),
    ip_address: z.string().nullable(),
    user_agent: z.string().nullable(),
  }),
);

const captureSchema = z.object({
  counts: z.array(
    z.object({
      row_number: z.number(),
      captured_effects: z.number().nullable(),
    }),
  ),
  effects: z.array(
    z.object({
      row_number: z.number(),
      ordinal: z.number(),
      part: z.string(),
      kind: z.string(),
      stays: z.boolean(),
      record_id: z.guid(),
      write_id: z.guid().nullable(),
      field_key: z.string().nullable(),
      item_id: z.guid().nullable(),
      parent_id: z.guid().nullable(),
      written_in: z.string(),
      written_by: z.guid(),
      before: z
        .object({
          state: z.string(),
          type: z.string().nullable(),
          value: z.string().nullable(),
          write_id: z.guid().nullable(),
        })
        .nullable(),
    }),
  ),
});

const outcomesSchema = z.array(
  z.object({
    row_number: z.number(),
    outcome: z.enum([
      "added",
      "not_added",
      "filled_in",
      "not_filled_in",
      "kept",
    ]),
    reason_code: z.string().nullable(),
    added_record_id: z.string().nullable(),
    changed_record_id: z.string().nullable(),
    left_out_fields: z.array(z.string()).nullable(),
  }),
);

export async function withoutTriggers(
  db: Client,
  tables: readonly string[],
  task: () => Promise<void>,
) {
  const { rows } = await db.query(
    `select tgrelid::regclass::text as table, quote_ident(tgname) as name, tgenabled = 'A' as always
       from pg_trigger where not tgisinternal and tgrelid = any ($1::regclass[])`,
    [tables],
  );

  const triggers = z
    .array(
      z.object({ table: z.string(), name: z.string(), always: z.boolean() }),
    )
    .parse(rows);

  for (const { table, name } of triggers) {
    await db.query(`alter table ${table} disable trigger ${name}`);
  }

  await task();

  for (const { table, name, always } of triggers) {
    await db.query(
      `alter table ${table} enable ${always ? "always " : ""}trigger ${name}`,
    );
  }
}

interface OtherImports {
  readonly imports: number;
  readonly organizations: number;
  readonly rowsOfEach: number;
}

export async function besideImports(
  db: Client,
  table: string,
  { imports, organizations, rowsOfEach }: OtherImports,
) {
  await withoutTriggers(db, [table], async () => {
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into ${table} overriding system value
       select small.*
         from (select t as line, to_jsonb(t) as facts from ${table} t limit 1) known
        cross join generate_series(1, $1::int) import
        cross join generate_series(1, $2::int) n
        cross join lateral jsonb_populate_record(known.line, jsonb_build_object(
                'tenant_id', md5('organization ' || import % $3::int)::uuid,
                'import_id', md5('import ' || import)::uuid, 'row_number', n + 1, 'position', n)
             || case when known.facts ? 'content'
                     then jsonb_build_object('content', known.facts -> 'content' || jsonb_build_object('ordinal', n + 1))
                     else '{}' end) as small`,
      [imports, rowsOfEach, organizations],
    );
    await db.query("set local session_replication_role = origin");
  });
  await db.query(`analyze ${table}`);
  await db.query(
    "update pg_class set relallvisible = relpages where oid = $1::regclass",
    [table],
  );
}

export const besideManySmallImports = async (
  db: Client,
  table: string,
  rowsOfEach = 15,
) =>
  await besideImports(db, table, {
    imports: 600,
    organizations: 200,
    rowsOfEach,
  });

export const besideFewLargerImports = async (db: Client, table: string) =>
  await besideImports(db, table, {
    imports: 30,
    organizations: 3,
    rowsOfEach: 600,
  });

export const forgetColumnsTogether = async (db: Client, table: string) =>
  await db.query(
    `delete from pg_statistic_ext_data where stxoid in
       (select oid from pg_statistic_ext where stxrelid = $1::regclass)`,
    [table],
  );

export async function knowsColumnsTogether(db: Client, table: string) {
  const { rows } = await db.query(
    `select count(*)::int as n from pg_stats_ext
      where format('%I.%I', schemaname, tablename)::regclass = $1::regclass and dependencies is not null`,
    [table],
  );

  return z.object({ n: z.number() }).parse(rows[0]).n > 0;
}

export async function agePlan(db: Client, importId: string, hours: number) {
  const imports = "public.imports_migration_imports";

  await withoutTriggers(db, [imports], async () => {
    await db.query(
      `update ${imports} set plan_started_at = plan_started_at - make_interval(hours => $2) where id = $1`,
      [importId, hours],
    );
  });
}

export async function finishAt(db: Client, importId: string, moment: Date) {
  const imports = "public.imports_migration_imports";

  await withoutTriggers(db, [imports], async () => {
    await db.query(
      `update ${imports} set finished_at = $2,
          reversal_deadline = case when first_finished_at is null and reversal_deadline = finished_at + interval '720 hours'
                                   then $2::timestamptz + interval '720 hours' else reversal_deadline end
        where id = $1 and finished_at is not null`,
      [importId, moment.toISOString()],
    );
  });
}

export async function realWorld(
  db: Client,
  { commits = false }: { readonly commits?: boolean } = {},
): Promise<RealWorld> {
  const A = randomUUID();
  const B = randomUUID();
  const operatorId = randomUUID();

  for (const tenant of [A, B]) {
    await db.query(
      "insert into public.tenants (id, name, slug, default_timezone) values ($1, 'acc2557', $2, 'Asia/Bangkok')",
      [tenant, `acc2557-${tenant}`],
    );
  }

  const staff = new Map<string, Member>([
    [A, await addMember(db, A, { admin: true })],
    [B, await addMember(db, B, { admin: true })],
  ]);

  await db.query("insert into auth.users (id) values ($1)", [operatorId]);
  await db.query(
    "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'acc2557', 'AL-2557 import records')",
    [operatorId],
  );

  const staffOf = (tenant: string) => {
    const member = staff.get(tenant);

    if (member === undefined) {
      throw new TypeError("This organization has no staff member");
    }

    return member;
  };

  const { rows: profiles } = await db.query(
    "select user_id, id from public.profiles where user_id = any ($1::uuid[])",
    [[...staff.values()].map(({ user }) => user)],
  );

  const profileSchema = z.array(
    z.object({ user_id: z.string(), id: z.string() }),
  );

  const people = new Map(
    profileSchema.parse(profiles).map(({ user_id: user, id }) => [user, id]),
  );

  const rpc = async (caller: Caller, name: string, args: Arguments) => {
    const tenant = staffTenant(caller);

    if (commits) {
      await db.query("begin");
    }

    const answer = await callAs(
      db,
      tenant === undefined ? operatorId : staffOf(tenant),
      name,
      args,
    );

    if (commits) {
      await db.query("commit");
    }

    return answer;
  };

  const enlist = async (tenant: string) => {
    const member = await addMember(db, tenant, { admin: true });

    const { rows } = await db.query(
      "select user_id, id from public.profiles where user_id = $1",
      [member.user],
    );

    for (const { user_id: user, id } of profileSchema.parse(rows)) {
      people.set(user, id);
    }

    return member;
  };

  const inTransaction = async (task: () => Promise<void>) => {
    if (commits) {
      await db.query("begin");
    }

    await task();

    if (commits) {
      await db.query("commit");
    }
  };

  const { world: work } = databaseWorld(db, A, B);
  let last: Promise<unknown> = Promise.resolve();

  const onConnection = <T>(query: () => Promise<T>) => {
    const turn = last.then(query);
    last = turn;

    return turn;
  };

  return {
    A,
    B,
    operatorId,
    requests: new Map(),
    work: {
      ...work,
      rpc: (name, args) =>
        onConnection(() =>
          commits ? work.rpc(name, args) : asServiceWithin(db, name, args),
        ),
    },
    needsOf: async (importId) => {
      const { rows } = await onConnection(() =>
        db.query(
          "select n.item ->> 'key' as key from public.imports_migration_imports i, jsonb_array_elements(i.acting_needs) n (item) where i.id = $1",
          [importId],
        ),
      );

      return needSchema
        .array()
        .parse(rows)
        .map(({ key }) => key);
    },
    outcomes: async (importId) => {
      const { rows } = await db.query(
        `select row_number, outcome, reason_code, added_record_id, changed_record_id, left_out_fields
           from public.imports_migration_row_outcomes
          where import_id = $1 order by row_number`,
        [importId],
      );

      return outcomesSchema.parse(rows);
    },
    captured: async (importId) => {
      const { rows: counts } = await db.query(
        `select row_number, captured_effects
           from public.imports_migration_row_outcomes where import_id = $1
         union all
         select row_number, captured_effects
           from public.imports_migration_held_reviews where import_id = $1
          order by row_number`,
        [importId],
      );

      const { rows: effects } = await db.query(
        `select e.row_number, e.ordinal, e.part, e.kind, e.stays, e.record_id, e.write_id, e.field_key,
                e.item_id, e.parent_id, e.written_in, e.written_by,
                case when v.before_state is not null then jsonb_build_object(
                  'state', v.before_state, 'type', v.value_type, 'value', v.before_value,
                  'write_id', v.before_write_id) end as before
           from public.imports_migration_import_effects e
           left join public.imports_migration_reversal_prior_values v
                using (tenant_id, environment, import_id, row_number, ordinal)
          where e.import_id = $1 order by e.write_order`,
        [importId],
      );

      return captureSchema.parse({ counts, effects });
    },
    failEffects: async (fails) => {
      await db.query(
        fails
          ? `create function pg_temp.refuse_effects() returns trigger language plpgsql
               as $$ begin raise exception 'effects'; end $$;
             create trigger refuse_effects before insert on public.imports_migration_import_effects
               for each statement execute function pg_temp.refuse_effects()`
          : `drop trigger refuse_effects on public.imports_migration_import_effects;
             drop function pg_temp.refuse_effects()`,
      );
    },
    activity: async (importId) => {
      const { rows } = await db.query(
        `select sequence, activity, operation_id, actor_id, import_revision
           from public.imports_migration_import_activity
          where import_id = $1 order by sequence`,
        [importId],
      );

      return activitySchema.parse(rows);
    },
    audited: async (importId) => {
      const { rows } = await db.query(
        `select id, action, user_id as actor, details as facts, ip_address, user_agent
           from public.audit_logs
          where resource_type = 'import' and resource_id = $1
          order by created_at`,
        [importId],
      );

      return auditSchema.parse(rows);
    },
    staffOf,
    receiving: async ({ tenantId, importId, fileId, from }) => {
      const { rowCount } = await db.query(
        `select 1 from public.imports_migration_uploads u
           join public.imports_migration_imports i
             on (i.tenant_id, i.environment, i.id) = (u.tenant_id, u.environment, u.import_id)
          where u.tenant_id = $1 and u.import_id = $2 and u.id = $3
            and u.state = 'receiving' and u.received_bytes = $4
            and i.revision = u.import_revision and i.confirmed_at is null`,
        [tenantId, importId, fileId, from],
      );

      return rowCount === 1;
    },
    personOf: (tenant) => people.get(staffOf(tenant).user) ?? "",
    assignmentOf: (tenant) => assignmentOf(staffOf(tenant)),
    addColleague: async (tenant) =>
      assignmentOf(await addMember(db, tenant, { admin: true })),
    replaceStaff: async (tenant) => {
      staff.set(tenant, await enlist(tenant));
    },
    addStaff: async (tenant, name) => {
      const member = await enlist(tenant);

      await db.query(
        `update public.profiles
            set display_name = $2, full_name = null, first_name = null, last_name = null
          where user_id = $1`,
        [member.user, name ?? "Protected Person"],
      );

      if (name === null) {
        await linkRecord(db, tenant, member.user, "restricted");
      }

      return () => {
        staff.set(tenant, member);
      };
    },
    limitAssignment: async (tenant, rights) => {
      await giveImportRights(db, staffOf(tenant).user, tenant, rights);
    },
    endAssignment: async (tenant) => {
      await db.query(
        "update authz.memberships set is_active = false where id = $1",
        [staffOf(tenant).assignment],
      );
    },
    heldRows: async (importId) => {
      const { rows } = await db.query(
        `select plan_revision, row_number, record_id, record_revision, state, prepared_by
           from public.imports_migration_held_rows
          where import_id = $1 order by plan_revision, row_number`,
        [importId],
      );

      return holdsSchema.parse(rows);
    },
    duplicates: async (importId) => {
      const { rows } = await db.query(
        `select row_number, duplicate_id, duplicate_kind, other_record_id
           from public.imports_migration_row_duplicates
          where import_id = $1 order by row_number`,
        [importId],
      );

      return duplicatesSchema.parse(rows);
    },
    trail: async () => {
      const { rows } = await db.query(
        `select tenant_id, target, revision, was_on, is_on, operator_id, monitor_id, checked_gates
           from public.imports_migration_switch_changes
          where tenant_id in ($1, $2) order by changed_at`,
        [A, B],
      );

      return trailSchema.parse(rows);
    },
    evidence: async () => await Promise.resolve([]),
    loseUpload: async (importId) => {
      const uploads = "public.imports_migration_uploads";

      await withoutTriggers(db, [uploads], async () => {
        await db.query(`delete from ${uploads} where import_id = $1`, [
          importId,
        ]);
      });
    },
    sweepRows: async (importId, upToRow) => {
      const decided = [
        "public.imports_migration_held_rows",
        "public.imports_migration_plan_decisions",
      ];

      await inTransaction(async () => {
        await withoutTriggers(db, decided, async () => {
          for (const table of [
            ...decided,
            "public.imports_migration_staged_rows",
          ]) {
            await db.query(
              `delete from ${table} where import_id = $1 and ($2::integer is null or row_number <= $2)`,
              [importId, upToRow ?? null],
            );
          }
        });
      });
    },
    loseRows: async (importId) => {
      const staged = "public.imports_migration_staged_rows";

      await withoutTriggers(db, [staged], async () => {
        await db.query(`delete from ${staged} where import_id = $1`, [
          importId,
        ]);
      });
    },
    heldReviews: async (importId) => {
      const { rows } = await db.query(
        `select plan_revision, row_number, operation_id, import_revision,
                decision, outcome, actor_id, reviewed_at
           from public.imports_migration_held_reviews
          where import_id = $1 order by reviewed_at`,
        [importId],
      );

      return reviewsSchema.parse(rows);
    },
    finishAt: async (importId, moment) => {
      await inTransaction(async () => {
        await finishAt(db, importId, moment);
      });
    },
    agePlan: async (importId, hours) => {
      await inTransaction(async () => {
        await agePlan(db, importId, hours);
      });
    },
    storedPlan: async (importId, revision) => {
      const { rows } = await db.query<{ content: string }>(
        "select content from public.imports_migration_plan_revisions where import_id=$1 and revision=$2 and tenant_id in ($3,$4)",
        [importId, revision, A, B],
      );

      return rows[0]?.content;
    },
    recorded: async () => {
      const tables = [];

      for (const table of RECORDS) {
        const { rows } = await db.query(
          `select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]') as rows from ${table} t where t.tenant_id in ($1, $2)`,
          [A, B],
        );

        tables.push(z.object({ rows: z.json() }).parse(rows[0]).rows);
      }

      return tables;
    },
    startFirstImporter: async (tenant) => {
      await addBatch(db, staffOf(tenant));
    },
    endFirstImporter: async (tenant) => {
      await db.query(
        "update private.import_batches set state = 'committed', phase = null, committed_at = now(), reverse_until = now() + interval '30 days' where tenant_id = $1",
        [tenant],
      );
    },
    backend: (caller, name, args) =>
      onConnection(() => rpc(caller, name, args)),
  };
}

const FIRST_IMPORTER = ["private.import_batches", "public.audit_logs"];
const WORKFLOWS = [TABLE, LEDGER, "public.workflow_work_claims"];

const REMEMBERED = [
  "public.imports_migration_remembered_activity",
  "public.imports_migration_remembered_versions",
  "public.imports_migration_remembered_mappings",
];

const NAMESPACES = "public.imports_migration_source_namespaces";

const GLOBAL_EVIDENCE = "public.imports_migration_global_gate_evidence";
const SWEEP_SETTINGS = "public.imports_migration_sweep_settings";

export async function committedRows(db: Client) {
  const found: Record<string, number> = {};

  for (const table of [
    ...RECORDS,
    ...REVIEW_RECORDS,
    ...SWEEP_RECORDS,
    ...FIRST_IMPORTER,
    ...WORKFLOWS,
    ...REMEMBERED,
    NAMESPACES,
    "public.imports_migration_switch_changes",
    "public.imports_migration_gate_evidence",
    GLOBAL_EVIDENCE,
    SWEEP_SETTINGS,
    "public.tenants",
    "authz.memberships",
    "authz.platform_operators",
    "auth.users",
  ]) {
    const { rows } = await db.query(
      `select count(*)::int as count from ${table}`,
    );

    found[table] = z.object({ count: z.number() }).parse(rows[0]).count;
  }

  return found;
}

export async function removeWorld(db: Client, { A, B, operatorId }: RealWorld) {
  const tables = [
    ...REVIEW_RECORDS,
    ...SWEEP_RECORDS,
    ...REMEMBERED,
    ...RECORDS.toReversed(),
    NAMESPACES,
    ...FIRST_IMPORTER,
    "public.imports_migration_switch_changes",
    "public.imports_migration_gate_evidence",
  ];

  const tenants = [A, B];

  for (const table of WORKFLOWS) {
    await db.query(`delete from ${table} where tenant_id = any ($1::uuid[])`, [
      tenants,
    ]);
  }

  const { rows: members } = await db.query(
    "select user_id from authz.memberships where tenant_id = any ($1::uuid[])",
    [tenants],
  );

  const users = [
    operatorId,
    ...z
      .array(z.object({ user_id: z.string() }))
      .parse(members)
      .map((member) => member.user_id),
  ];

  await db.query("begin");

  await withoutTriggers(
    db,
    [...tables, GLOBAL_EVIDENCE, SWEEP_SETTINGS],
    async () => {
      for (const table of tables) {
        await db.query(
          `delete from ${table} where tenant_id = any ($1::uuid[])`,
          [tenants],
        );
      }

      await db.query(`delete from ${GLOBAL_EVIDENCE} where operator_id = $1`, [
        operatorId,
      ]);

      await db.query(`delete from ${SWEEP_SETTINGS} where operator_id = $1`, [
        operatorId,
      ]);
    },
  );

  await db.query("delete from authz.platform_operators where user_id = $1", [
    operatorId,
  ]);
  await db.query(
    "delete from authz.memberships where user_id = any ($1::uuid[])",
    [users],
  );
  await removeImportRights(db);

  for (const table of ["public.account_links", "public.parties"]) {
    await db.query(`delete from ${table} where tenant_id = any ($1::uuid[])`, [
      tenants,
    ]);
  }

  await db.query("delete from auth.users where id = any ($1::uuid[])", [users]);
  await db.query("delete from public.tenants where id = any ($1::uuid[])", [
    tenants,
  ]);
  await db.query("commit");
}
