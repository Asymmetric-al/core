import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { z } from "zod";

import { asServiceWithin } from "../issue-2547/database-world";
import { claimArgs, dataOf } from "../issue-2547/harness";
import { PEOPLE_FIELDS, stage, toReview, turnOn } from "../issue-2557/harness";
import { confirmedImport, peopleFile } from "../issue-2557/job-scenarios";
import { callAs, realWorld, withoutTriggers } from "../issue-2557/real-world";
import type { Member, RealWorld } from "../issue-2557/real-world";

export const AUDIT = "public.crm_audit_events";
export const AUDIT_VALUES = "private.crm_audit_values";
export const RECEIPTS = "public.crm_person_receipts";
export const DONORS = "public.donors";
export const PARTIES = "public.parties";
export const OUTCOMES = "public.imports_migration_row_outcomes";
export const IMPORTS = "public.imports_migration_imports";
export const STAGED = "public.imports_migration_staged_rows";
export const REQUESTS = "public.workflow_dispatch_requests";

type Values = JsonObject[];

export const valuesOf = (given: Readonly<Record<string, Json>>): Values =>
  Object.entries(given).map(([field, value]) => ({ field, value }));

export const added = z.strictObject({
  outcome: z.literal("added"),
  personId: z.uuid(),
  repeated: z.boolean(),
  state: z.enum(["present", "archived", "merged"]),
});

type Reply = Awaited<ReturnType<typeof asServiceWithin | typeof callAs>>;

export const personOf = (answer: Reply) =>
  z.object({ data: added }).parse(answer).data;

export const refused = (code: string) => ({
  data: { outcome: "refused", code },
});

export const takeImportsRun = async (db: Client) => {
  await db.query(
    "update authz.import_test_rights set rights = array_remove(rights, 'imports.run')",
  );
};

const CRM_LINE = "('staff_base', 'admin.crm.manage'),";

export const takeCrmManage = async (db: Client) => {
  const { rows } = await db.query(
    `select pg_get_functiondef(coalesce(
              to_regprocedure('authz.before_import_test(uuid)'),
              'authz.assignment_capabilities(uuid)'::regprocedure)) as text`,
  );

  const { text } = z.object({ text: z.string() }).parse(rows[0]);

  if (!text.includes(CRM_LINE)) {
    throw new Error(`No capability line ${CRM_LINE}`);
  }

  await db.query(text.replace(CRM_LINE, ""));
};

export async function countsOf(db: Client, tenant: string) {
  const { rows } = await db.query(
    `select (select count(*)::int from ${PARTIES} where tenant_id = $1) as parties,
            (select count(*)::int from ${DONORS} where tenant_id = $1) as donors,
            (select count(*)::int from ${AUDIT} where tenant_id = $1) as audits,
            (select count(*)::int from ${AUDIT_VALUES} where tenant_id = $1) as snapshots,
            (select count(*)::int from ${RECEIPTS} where tenant_id = $1) as receipts`,
    [tenant],
  );

  return z
    .object({
      parties: z.number(),
      donors: z.number(),
      audits: z.number(),
      snapshots: z.number(),
      receipts: z.number(),
    })
    .parse(rows[0]);
}

export const peopleCount = (count: number) => ({
  parties: count,
  donors: count,
  audits: count,
  snapshots: count,
  receipts: count,
});

export async function removePeople(db: Client, tenant: string) {
  const guarded = [AUDIT, AUDIT_VALUES, RECEIPTS];

  await db.query("begin");
  await withoutTriggers(db, guarded, async () => {
    await db.query("set local session_replication_role = replica");

    for (const table of [
      ...guarded,
      "public.crm_shared_mailboxes",
      "private.crm_donor_giving",
      "private.donor_email_provenance",
      DONORS,
      PARTIES,
    ]) {
      await db.query(`delete from ${table} where tenant_id = $1`, [tenant]);
    }

    await db.query("set local session_replication_role = origin");
  });
  await db.query("commit");
}

export async function tenantTables(db: Client) {
  const { rows } = await db.query(
    `select c.oid::regclass::text as name
       from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
       join pg_namespace n on n.oid = c.relnamespace
      where c.oid <> 'private.staff_session_proofs'::regclass and c.relkind in ('r', 'p') and not c.relispartition
        and n.nspname in ('public', 'private', 'authz')
      order by 1`,
  );

  return z
    .array(z.object({ name: z.string() }))
    .parse(rows)
    .map(({ name }) => name);
}

export async function rowsPerTable(db: Client, tenant: string) {
  const parts = (await tenantTables(db)).map(
    (name) =>
      `select '${name}' as name, count(*)::int as count from ${name} where tenant_id = $1`,
  );

  const { rows } = await db.query(
    `select name, count from (${parts.join(" union all ")}) t where count > 0`,
    [tenant],
  );

  return new Map(
    z
      .array(z.object({ name: z.string(), count: z.number() }))
      .parse(rows)
      .map(({ name, count }) => [name, count]),
  );
}

export const createAsStaff = async (
  db: Client,
  member: Member,
  values: Json,
  operationId: string = randomUUID(),
  tenant: string = member.tenant,
) =>
  await callAs(db, member, "create_crm_person", {
    p_tenant_id: tenant,
    p_operation_id: operationId,
    p_values: values === null ? null : JSON.stringify(values),
  });

export async function stagedValues(db: Client, importId: string) {
  const { rows } = await db.query(
    `select s.row_number as row, (select jsonb_agg(e.value - 'column' order by e.place)
              from jsonb_array_elements(s.content -> 'effects') with ordinality as e (value, place)) as values
       from ${STAGED} s
       join ${IMPORTS} i
         on i.id = s.import_id and i.tenant_id = s.tenant_id and i.plan_revision = s.plan_revision
      where s.import_id = $1 and s.planned = 'new' order by s.row_number`,
    [importId],
  );

  return z
    .array(
      z.object({
        row: z.number(),
        values: z.array(
          z.object({ field: z.string(), value: z.string() }).catchall(z.json()),
        ),
      }),
    )
    .parse(rows);
}

export const claimRequest = async (
  world: RealWorld,
  tenant: string,
  request: string,
  size = 100,
) => ({
  request,
  token: z.object({ fencing_token: z.number() }).parse(
    dataOf(
      await world.work.rpc("claim_workflow_chunk", {
        ...claimArgs(tenant, request),
        p_lease_seconds: 600,
        p_chunk_size: size,
      }),
    ),
  ).fencing_token,
});

export const claimImport = async (
  world: RealWorld,
  id: string,
  { batch = 1, size = 100 } = {},
) => {
  const request = (await world.work.requests()).find(
    ({ subject_id: subject, subject_type: type, context }) =>
      type === "import" && subject === id && context.chunk === batch,
  );

  if (request === undefined) {
    throw new Error("The import has no request");
  }

  return await claimRequest(world, world.A, request.id, size);
};

export type Held = Awaited<ReturnType<typeof claimRequest>>;

export const handOut = async (world: RealWorld, { request, token }: Held) => {
  const answer = await world.work.rpc("read_import_chunk", {
    p_dispatch_request_id: request,
    p_fencing_token: token,
  });

  z.object({ outcome: z.literal("found") }).parse(dataOf(answer));
};

export async function claimedImport(
  db: Client,
  world: RealWorld,
  count: number,
  size = Math.max(count, 100),
) {
  await turnOn(world);
  const { id } = await confirmedImport(world, peopleFile(count), 1);

  return {
    world,
    id,
    rows: await stagedValues(db, id),
    ...(await claimImport(world, id, { size })),
  };
}

export async function runningImport(db: Client, count: number) {
  const running = await claimedImport(db, await realWorld(db), count);
  await handOut(running.world, running);

  return running;
}

const PHONE_FILE = [
  "First name,Last name,Phone",
  "Ana,Reyes,(555) 123-4567",
  "Ben,Okoro,+44 20 7946 0018",
].join("\n");

export async function runningImportWithPhones(db: Client) {
  const world = await realWorld(db);
  await turnOn(world);

  const staged = stage(world);

  staged.offer([
    ...PEOPLE_FIELDS,
    {
      key: "phone",
      label: "Phone",
      cardinality: "single",
      kind: "phone",
      required: false,
    },
  ]);

  const { id, revision } = await toReview(staged, PHONE_FILE, 1, [
    { column: 1, field: "first_name" },
    { column: 2, field: "last_name" },
    { column: 3, field: "phone", rules: { country: "US" } },
  ]);

  const confirmed = await staged.commands.confirm(staged.caller(), {
    operationId: randomUUID(),
    importId: id,
    expectedRevision: revision,
    planRevision: 1,
  });

  if (confirmed.outcome === "refused") {
    throw new Error(confirmed.code);
  }

  const held = await claimImport(world, id);
  await handOut(world, held);

  return { world, id, rows: await stagedValues(db, id), ...held };
}

export async function changeStored(
  db: Client,
  sql: string,
  values: readonly unknown[],
  count = 1,
) {
  await db.query("set local session_replication_role = replica");

  for (const table of [STAGED, IMPORTS, REQUESTS]) {
    await db.query(`alter table ${table} disable trigger user`);
  }

  const { rowCount } = await db.query(sql, [...values]);
  await db.query("set local session_replication_role = origin");

  if (rowCount !== count) {
    throw new Error(`${rowCount} rows changed`);
  }
}

export type Running = Awaited<ReturnType<typeof runningImport>>;

interface Asked {
  readonly importId?: string;
  readonly plan?: number;
  readonly request?: string | null;
  readonly token?: number;
  readonly row?: number;
  readonly profile?: string | null;
  readonly values?: Json;
  readonly separateFrom?: readonly string[] | null;
}

export const createImported = async (
  db: Client,
  { world, id, rows, ...held }: Running,
  asked: Asked = {},
) => {
  const row = asked.row ?? rows[0]?.row ?? 0;
  const staged = rows.find((each) => each.row === row)?.values ?? [];

  const {
    importId = id,
    plan = 1,
    request = held.request,
    token = held.token,
    profile = world.personOf(world.A),
    values = staged,
    separateFrom = [],
  } = asked;

  return await asServiceWithin(db, "write_imported_person", {
    p_dispatch_request_id: request,
    p_fencing_token: token,
    p_import_id: importId,
    p_plan_revision: plan,
    p_row_number: row,
    p_acting_profile_id: profile,
    p_values: values === null ? null : JSON.stringify(values),
    p_separate_from: separateFrom === null ? null : [...separateFrom],
  });
};

export async function createAllImported(
  db: Client,
  { world, id, rows, request, token }: Running,
) {
  await db.query("savepoint chunk");
  await db.query("set local role service_role");

  const { rows: answers } = await db.query(
    `select public.write_imported_person($1, $2, $3, 1, (r ->> 'row')::int, $4, r -> 'values', '{}') as answer
       from jsonb_array_elements($5::jsonb) with ordinality as t (r, place) order by place`,
    [request, token, id, world.personOf(world.A), JSON.stringify(rows)],
  );

  await db.query("reset role");
  await db.query("release savepoint chunk");

  return z
    .array(z.object({ answer: added }))
    .parse(answers)
    .map(({ answer }) => answer);
}

export async function valueOf(db: Client, sql: string, values: unknown[] = []) {
  const { rows } = await db.query(sql, values);

  return z.object({ value: z.json() }).parse(rows[0]).value;
}
