import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { z } from "zod";

import { asServiceWithin } from "../issue-2547/database-world";
import { claimArgs, dataOf } from "../issue-2547/harness";
import { PEOPLE_FIELDS, stage, toReview, turnOn } from "../issue-2557/harness";
import { confirmedImport, peopleFile } from "../issue-2557/job-scenarios";
import { callAs, realWorld } from "../issue-2557/real-world";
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

const RUN_LINE = "('tenant_administration', 'imports.commit'),";

const CRM_LINE = "('staff_base', 'admin.crm.manage'),";

const changeCapabilities = async (db: Client, from: string, to: string) => {
  const { rows } = await db.query(
    "select pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) as text",
  );

  const { text } = z.object({ text: z.string() }).parse(rows[0]);

  if (!text.includes(from)) {
    throw new Error(`No capability line ${from}`);
  }

  await db.query(text.replace(from, () => to));
};

export const grantImportsRun = async (db: Client) => {
  await changeCapabilities(
    db,
    RUN_LINE,
    `${RUN_LINE} ('tenant_administration', 'imports.run'),`,
  );
};

export const takeImportsRun = async (db: Client) => {
  await changeCapabilities(db, "'imports.run'", "'imports.commit'");
};

export const takeCrmManage = async (db: Client) => {
  await changeCapabilities(db, CRM_LINE, "");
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

export async function runningImport(db: Client, count: number) {
  const world = await realWorld(db);
  await grantImportsRun(db);
  await turnOn(world);
  const { id } = await confirmedImport(world, peopleFile(count), 1);

  return { world, id, rows: await stagedValues(db, id) };
}

export async function claimedImport(
  db: Client,
  world: RealWorld,
  count: number,
) {
  await turnOn(world);
  const { id } = await confirmedImport(world, peopleFile(count), 1);

  const request = (await world.work.requests()).find(
    ({ subject_id: subject, subject_type: type }) =>
      type === "import" && subject === id,
  );

  if (request === undefined) {
    throw new Error("The import has no request");
  }

  const claimed = await world.work.rpc("claim_workflow_chunk", {
    ...claimArgs(world.A, request.id),
    p_chunk_size: 100,
  });

  return {
    world,
    id,
    rows: await stagedValues(db, id),
    request: request.id,
    token: z.object({ fencing_token: z.number() }).parse(dataOf(claimed))
      .fencing_token,
  };
}

const PHONE_FILE = [
  "First name,Last name,Phone",
  "Ana,Reyes,(555) 123-4567",
  "Ben,Okoro,+44 20 7946 0018",
].join("\n");

export async function runningImportWithPhones(db: Client) {
  const world = await realWorld(db);
  await grantImportsRun(db);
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

  return { world, id, rows: await stagedValues(db, id) };
}

export async function changeStored(
  db: Client,
  sql: string,
  values: readonly unknown[],
) {
  await db.query("set local session_replication_role = replica");

  for (const table of [STAGED, IMPORTS, REQUESTS]) {
    await db.query(`alter table ${table} disable trigger user`);
  }

  const { rowCount } = await db.query(sql, [...values]);
  await db.query("set local session_replication_role = origin");

  if (rowCount !== 1) {
    throw new Error(`${rowCount} rows changed`);
  }
}

export type Running = Awaited<ReturnType<typeof runningImport>>;

interface Asked {
  readonly importId?: string;
  readonly row?: number;
  readonly profile?: string | null;
  readonly tenant?: string | null;
  readonly values?: Json;
  readonly separateFrom?: readonly string[] | null;
}

export const createImported = async (
  db: Client,
  { world, id, rows }: Running,
  asked: Asked = {},
) => {
  const row = asked.row ?? rows[0]?.row ?? 0;
  const staged = rows.find((held) => held.row === row)?.values ?? [];

  const {
    importId = id,
    profile,
    tenant,
    values = staged,
    separateFrom = [],
  } = asked;

  return await asServiceWithin(db, "create_imported_person", {
    p_expected_tenant_id: tenant === undefined ? world.A : tenant,
    p_import_id: importId,
    p_row_number: row,
    p_acting_profile_id:
      profile === undefined ? world.personOf(world.A) : profile,
    p_values: values === null ? null : JSON.stringify(values),
    p_separate_from: separateFrom === null ? null : [...separateFrom],
  });
};

export async function createAllImported(
  db: Client,
  { world, id, rows }: Running,
) {
  await db.query("savepoint chunk");
  await db.query("set local role service_role");

  const { rows: answers } = await db.query(
    `select public.create_imported_person($1, $2, (r ->> 'row')::int, $3, r -> 'values', '{}') as answer
       from jsonb_array_elements($4::jsonb) with ordinality as t (r, place) order by place`,
    [world.A, id, world.personOf(world.A), JSON.stringify(rows)],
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
