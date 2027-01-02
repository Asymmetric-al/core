import type { Client } from "pg";

import { createFieldAccountOperationsService } from "../../../../packages/api/src/field-accounts/service";
import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import { adding, missionary } from "../issue-1133/people-harness";
import { savePerson } from "../issue-1139/support-roles-harness";
import { committed } from "../issue-1144/support-sources-harness";
import { setZone } from "../issue-1184/expense-program-harness";
import { plantSchedule } from "../issue-1217/records-harness";
import { prepared } from "../issue-1218/opening-harness";
import {
  begun,
  referenceTo,
  workedThrough,
} from "../issue-1219/opening-shadow-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { attempt, role } from "../issue-2681/wp8a-rest2a-harness";
import {
  ZONE,
  cycleOrg,
  cyclesFor,
  flush,
  seamsOf,
  supportAccount,
} from "./support-cycle-harness";
import type { CycleOrg, CycleScope } from "./support-cycle-harness";

const STARTS = "private.al1221_fixture_starts";

const NOT_USED = [
  "expense_claim",
  "expense_program",
  "reimbursement_package",
  "reimbursement_payment",
];

export const NONE = { opening: [], comparison: [], records: [], readers: [] };

export type Proof = Awaited<ReturnType<typeof proved>>;

export type SealedWorld = Awaited<ReturnType<typeof sealedWorld>>;

async function startsFromSealedOpenings(db: Client) {
  await role(db, null);
  await db.query(`
    CREATE TABLE ${STARTS} (manifest_id uuid PRIMARY KEY, captured_cursor bigint NOT NULL);
    CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
      p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
      OUT started_at timestamptz, OUT cutover_zone text)
    RETURNS record LANGUAGE sql STABLE SET search_path = '' AS $$
      SELECT m.boundary_at, m.time_zone
        FROM ${STARTS} AS s
        JOIN private.field_account_opening_manifests AS m ON m.id = s.manifest_id
       WHERE m.tenant_id = p_tenant_id AND m.legal_entity_id = p_legal_entity_id
         AND m.currency = p_currency $$;
    CREATE OR REPLACE FUNCTION private.field_account_opening(
      p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
      OUT basis text, OUT through_date date, OUT captured_cursor bigint,
      OUT manifest_id uuid, OUT manifest_sha256 text)
    RETURNS record LANGUAGE sql STABLE SET search_path = '' AS $$
      SELECT m.basis, m.through_date, s.captured_cursor, m.id, m.manifest_sha256
        FROM ${STARTS} AS s
        JOIN private.field_account_opening_manifests AS m ON m.id = s.manifest_id
       WHERE m.tenant_id = p_tenant_id AND m.legal_entity_id = p_legal_entity_id
         AND m.currency = p_currency $$;
    CREATE OR REPLACE FUNCTION private.field_account_opening_positions(
      p_tenant_id uuid, p_legal_entity_id uuid, p_currency text)
    RETURNS TABLE (field_account_id uuid, amount_minor bigint)
    LANGUAGE sql STABLE SET search_path = '' AS $$
      SELECT p.field_account_id, p.position_minor
        FROM ${STARTS} AS s
        JOIN private.field_account_opening_manifest_positions AS p ON p.manifest_id = s.manifest_id
       WHERE p.tenant_id = p_tenant_id AND p.legal_entity_id = p_legal_entity_id
         AND p.currency = p_currency $$`);
}

export async function sealedStarts(db: Client) {
  const bodies = await seamsOf(db);
  await committed(db, () => startsFromSealedOpenings(db));

  return async () => {
    await committed(db, async () => {
      await db.query(bodies.join(";"));
      await db.query(`DROP TABLE ${STARTS}`);
    });
  };
}

export async function plantSchedules(db: Client) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT purpose FROM private.field_records_purposes WHERE purpose <> ALL ($1)",
    [NOT_USED],
  );

  for (const { purpose } of readRows(rows)) {
    await plantSchedule(db, readText(purpose));
  }
}

export async function sealedWorld(db: Client) {
  await startsFromSealedOpenings(db);
  const org = await cycleOrg(db);
  await grantAllEntities(db, org.finance);
  await setZone(db, org.entity, ZONE);
  const ana = await supportAccount(db, org, "Ana and Bo");
  const water = await supportAccount(db, org, "Clean water", { first: false });
  const reader = await missionary(db, org);
  await savePerson(db, org.finance, adding(ana.assignment, reader.worker));

  return { org, ana, water, reader, cycles: cyclesFor(db, org) };
}

async function askedByTheGuard(
  db: Client,
  { tenant, entity }: CycleScope,
  question: string,
  params: unknown[],
) {
  await role(db, "tenant_guard");
  await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
    tenant,
  ]);

  const { rows } = await db.query(`SELECT ${question} AS answer`, [
    tenant,
    entity,
    ...params,
  ]);

  await role(db, null);

  return readRow(rows[0]).answer;
}

export const openingObjections = (
  db: Client,
  org: CycleScope,
  opening: { manifestId: string; manifestSha256: string },
) =>
  askedByTheGuard(
    db,
    org,
    "private.field_account_opening_manifest_faults($1, $2, 'usd', $3, $4)",
    [opening.manifestId, opening.manifestSha256],
  );

const readerObjections = (db: Client, org: CycleScope, { readers }: Proof) =>
  askedByTheGuard(
    db,
    org,
    "private.field_support_reader_faults($1, $2, 'usd', $3)",
    [readers],
  );

export async function proved(db: Client, org: CycleOrg, comparisons = 0) {
  await flush(db);
  const opening = await prepared(db, org);

  await workedThrough(
    db,
    org,
    await begun(db, org, opening, { expectedVersion: comparisons }),
  );

  const records = await askedByTheGuard(
    db,
    org,
    "private.field_account_records_rules($1, $2, $3) ->> 'rulesSha256'",
    [NOT_USED],
  );

  const { rows } = await db.query(
    "SELECT proof_sha256 FROM private.field_support_reader_proof($1, $2, 'usd')",
    [org.tenant, org.entity],
  );

  return {
    opening,
    comparison: await referenceTo(db, org),
    records: readText(records),
    readers: readText(readRow(rows[0]).proof_sha256),
  };
}

export async function objections(db: Client, org: CycleScope, proof: Proof) {
  const { opening, comparison, records } = proof;

  return {
    opening: await openingObjections(db, org, opening),
    comparison: await askedByTheGuard(
      db,
      org,
      "private.field_account_opening_shadow_faults($1, $2, 'usd', $3, $4)",
      [comparison.id, comparison.resultSha256],
    ),
    records: await askedByTheGuard(
      db,
      org,
      "private.field_account_records_faults($1, $2, $3, $4)",
      [NOT_USED, records],
    ),
    readers: await readerObjections(db, org, proof),
  };
}

export async function queueSinceTheStart(
  db: Client,
  { tenant, entity }: CycleScope,
) {
  await flush(db);

  const { rows } = await db.query(
    "SELECT private.queue_field_account_gifts_since_start($1, $2, 'usd')::int AS queued",
    [tenant, entity],
  );

  return readInteger(readRow(rows[0]).queued);
}

export async function startWith(
  db: Client,
  org: CycleScope,
  manifestId: string,
) {
  await db.query(
    `INSERT INTO ${STARTS} (manifest_id, captured_cursor)
     SELECT $1, private.capture_field_account_ingestion($2, $3, 'usd')`,
    [manifestId, org.tenant, org.entity],
  );

  return await queueSinceTheStart(db, org);
}

export async function startFrom(db: Client, org: CycleScope, proof: Proof) {
  await flush(db);
  await db.query("SELECT private.hold_field_account_gifts($1, $2, 'usd')", [
    org.tenant,
    org.entity,
  ]);
  const refused = await objections(db, org, proof);

  if (Object.values(refused).flat().length > 0) {
    return { refused };
  }

  return {
    queued: await startWith(db, org, proof.opening.manifestId),
    readers: await readerObjections(db, org, proof),
  };
}

export async function startedWorld(db: Client) {
  const world = await sealedWorld(db);
  await plantSchedules(db);
  const proof = await proved(db, world.org);
  const started = await startFrom(db, world.org, proof);

  if ("refused" in started) {
    throw new Error(`Not started: ${JSON.stringify(started)}`);
  }

  return { ...world, proof };
}

export async function runWorker(db: Client) {
  const worker = createFieldAccountOperationsService.forWorker(
    async (name, args) => {
      if (
        !(name === "due_field_account_gifts" && "p_limit" in args) &&
        !(name === "settle_due_field_account_gift" && "p_gift_id" in args)
      ) {
        throw new Error(`Unexpected gift worker command: ${name}`);
      }

      await flush(db);
      await role(db, "service_role");

      const answer =
        "p_limit" in args
          ? await attempt(
              db,
              "SELECT gift_id FROM public.due_field_account_gifts($1)",
              [args.p_limit],
            )
          : await attempt(
              db,
              "SELECT public.settle_due_field_account_gift($1)",
              [args.p_gift_id],
            );

      await role(db, null);

      return {
        data: name === "due_field_account_gifts" ? answer.rows : null,
        error: answer.ok ? null : { code: answer.code },
      };
    },
  );

  return await worker.settleDueGifts();
}

export async function startOf(db: Client, { tenant, entity }: CycleScope) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT started_at AS at, cutover_zone AS zone
       FROM private.field_accounts_started_at($1, $2, 'usd')`,
    [tenant, entity],
  );

  return readRow(rows[0]);
}

export async function waitingGifts(db: Client, { tenant }: CycleScope) {
  await flush(db);

  const { rows } = await db.query(
    `SELECT posted_gift_id AS gift, reason FROM private.field_account_gift_work
      WHERE tenant_id = $1 ORDER BY first_seen, posted_gift_id`,
    [tenant],
  );

  return readRows(rows);
}
