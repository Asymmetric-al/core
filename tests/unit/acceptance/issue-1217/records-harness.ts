import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { z } from "zod";

import type { JsonObject } from "@asym/database/types";
import type { Client as Database } from "pg";

import type { RecordKind } from "../../../../packages/api/src/field-accounts/records/answer";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import {
  adding,
  missionary,
  plantAssociation,
  plantEnd,
} from "../issue-1133/people-harness";
import type { peopleOrg } from "../issue-1133/people-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { role, staff } from "../issue-2681/wp8a-rest2a-harness";

export const MIGRATION = "20270357366921_al1217_field_records.sql";

export const migration = (prefix = "", file = MIGRATION) =>
  readFileSync(`supabase/migrations/${prefix}${file}`, "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

export const denied = { outcome: "not_permitted_or_not_found" };

export type RecordsOrg = Awaited<ReturnType<typeof peopleOrg>>;

export async function takingPart(
  db: Database,
  org: Omit<RecordsOrg, "x" | "y">,
  supportAssignmentId: string,
  level: Parameters<typeof missionary>[2] = "standard",
) {
  const who = await missionary(db, org, level);

  const saved = await fieldAccountsFor(
    db,
    org.finance,
  ).service.saveSupportPerson(adding(supportAssignmentId, who.worker));

  if (saved.outcome !== "applied") {
    throw new Error(JSON.stringify(saved));
  }

  return who;
}

export async function administrator(db: Database, org: RecordsOrg) {
  const who = await staff(db, org, "admin");
  await db.query(
    "UPDATE authz.memberships SET staff_role = 'member_care' WHERE id = $1",
    [who.assignment],
  );

  return who;
}

export async function entityOf(
  db: Database,
  who: FieldAccountCaller,
  legalEntityId?: string,
) {
  const read = await fieldAccountsFor(db, who).service.readFieldRecords();

  if (read.outcome !== "found") {
    throw new Error(JSON.stringify(read));
  }

  const entity = read.legalEntities.find(
    ({ id }) => id === (legalEntityId ?? id),
  );

  if (!entity) {
    throw new Error("The Legal Entity is not in the answer");
  }

  return entity;
}

export async function kindOf(
  db: Database,
  who: FieldAccountCaller,
  purpose: string,
  legalEntityId?: string,
): Promise<RecordKind> {
  const { kinds } = await entityOf(db, who, legalEntityId);
  const kind = kinds.find((one) => one.purpose === purpose);

  if (!kind?.readable) {
    throw new Error(`${purpose} is not readable`);
  }

  return kind;
}

export async function listOf(
  db: Database,
  who: FieldAccountCaller,
  legalEntityId: string,
  purpose: string,
  changes: JsonObject = {},
) {
  const list = await fieldAccountsFor(db, who).service.readFieldRecordList({
    legalEntityId,
    purpose,
    ...changes,
  });

  if (list.outcome !== "found") {
    throw new Error(JSON.stringify(list));
  }

  return list;
}

type Scope = { tenant: string; entity: string; finance: FieldAccountCaller };

export async function startsOf(db: Database, org: Scope, purpose: string) {
  const { records } = await listOf(db, org.finance, org.entity, purpose);

  return Object.fromEntries(
    records.map(({ key, startedAt }) => [key, startedAt]),
  );
}

const answerRows = z.array(
  z.strictObject({
    record_key: z.string(),
    started_at: z.date().nullable(),
    keep_until: z.date().nullable(),
    keep_no_longer_than: z.date().nullable(),
    held: z.boolean(),
    step: z.string(),
    state: z.string(),
    cause: z.string().nullable(),
  }),
);

type RecordAnswer = z.infer<typeof answerRows>[number];

export async function answersAfter(
  db: Database,
  org: Scope,
  purpose: string,
  later = "0 days",
) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT a.record_key, a.started_at, a.keep_until, a.keep_no_longer_than, a.held, a.step, a.state, a.cause
       FROM private.field_record_answers($1, $2, $3, clock_timestamp() + $4::interval) AS a`,
    [org.tenant, org.entity, purpose, later],
  );

  return Object.fromEntries(
    answerRows
      .parse(rows)
      .map(({ record_key, ...answer }) => [record_key, answer]),
  );
}

export const yearsKept = (
  answer?: Pick<RecordAnswer, "started_at" | "keep_until">,
) =>
  answer?.started_at && answer.keep_until
    ? answer.keep_until.getUTCFullYear() - answer.started_at.getUTCFullYear()
    : null;

export async function statesAfter(
  db: Database,
  org: Scope,
  purpose: string,
  later?: string,
) {
  const answers = await answersAfter(db, org, purpose, later);

  return Object.fromEntries(
    Object.entries(answers).map(([key, { state }]) => [key, state]),
  );
}

export function utcMoment(expression: string) {
  return `((to_jsonb((${expression}) AT TIME ZONE 'UTC') #>> '{}') || '+00:00')`;
}

export async function timeOf(
  db: Database,
  table: string,
  column: string,
  id: string,
  time = "recorded_at",
) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT ${utcMoment(time)} AS at FROM ${table} WHERE ${column} = $1`,
    [id],
  );

  return readText(readRow(rows[0]).at);
}

export async function endedOn(
  db: Database,
  org: RecordsOrg,
  party: string,
  ends: readonly string[],
) {
  let startsAt = "2000-01-01T00:00:00Z";
  const ended: string[] = [];

  for (const endsAt of ends) {
    ended.push(
      await plantEnd(
        db,
        org,
        org.y,
        await plantAssociation(db, org, org.y, party, startsAt),
        endsAt,
      ),
    );
    startsAt = endsAt;
  }

  return ended;
}

export async function withdrawnOn(
  db: Database,
  org: RecordsOrg,
  supportAssignmentId: string,
  times: readonly string[],
) {
  const keys: string[] = [];

  for (const withdrawnAt of times) {
    const who = await missionary(db, org);
    await role(db, null);

    const { rows } = await db.query(
      `INSERT INTO authz.assignment_support_grants
         (tenant_id, membership_id, legal_entity_id, support_assignment_id, granted_at, granted_by, withdrawn_at)
       VALUES ($1, $2, $3, $4, '2010-01-01Z', $5, $6)
       RETURNING id || ':' || (extract(epoch FROM granted_at) * 1000000)::bigint AS key`,
      [
        org.tenant,
        who.assignment,
        org.entity,
        supportAssignmentId,
        org.finance.user,
        withdrawnAt,
      ],
    );

    keys.push(readText(readRow(rows[0]).key));
  }

  return keys;
}

export async function monthsAgo(db: Database, months: number) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT to_jsonb(clock_timestamp() - make_interval(months => $1)) AS at",
    [months],
  );

  return readText(readRow(rows[0]).at);
}

export async function plantSchedule(
  db: Database,
  purpose: string,
  {
    version = 1,
    unit = "year",
    floor = 7,
    ceiling = null as number | null,
    lengths = [7],
    effectiveFrom = "2000-01-01T00:00:00Z",
    previousEffectiveFrom = null as string | null,
    relationship = null as string | null,
    moves = false,
    jurisdiction = "US",
    reviewDueOn = "2999-01-01",
    recordedAt = null as string | null,
  } = {},
) {
  await role(db, null);
  await db.query(
    `INSERT INTO private.field_records_schedules
       (purpose, starts_from, jurisdiction, relationship, version, period_unit, floor_length,
        ceiling_length, keep_lengths, kept_because, use_limits, copies, sources, reviewed_by,
        reviewed_on, review_due_on, effective_from, previous_effective_from, earlier_results, recorded_at)
     SELECT p.purpose, p.starts_from, $2, $3, $4, $5, $6, $7, $8, 'Fixture, not a law.',
            'Fixture use.', 'Fixture copies.', ARRAY['Fixture source'], 'Fixture reviewer',
            '2000-01-01', $9, $10, $11, CASE WHEN $12 THEN 'move' ELSE 'keep' END,
            COALESCE($13::timestamptz, clock_timestamp())
       FROM private.field_records_purposes AS p WHERE p.purpose = $1`,
    [
      purpose,
      jurisdiction,
      relationship,
      version,
      unit,
      floor,
      ceiling,
      lengths,
      reviewDueOn,
      effectiveFrom,
      previousEffectiveFrom,
      moves,
      recordedAt,
    ],
  );
}

const command = (body: JsonObject, changes: JsonObject) => ({
  ...body,
  commandId: randomUUID(),
  ...changes,
});

export const period = (
  org: { entity: string },
  length: number,
  changes: JsonObject = {},
) =>
  command(
    {
      legalEntityId: org.entity,
      schedule: "support_participant.US",
      scheduleVersion: 1,
      expectedVersion: 0,
      length,
      reason: "Our auditors ask for it",
    },
    changes,
  );

export const holding = (org: { entity: string }, changes: JsonObject = {}) =>
  command(
    {
      legalEntityId: org.entity,
      family: null,
      supportAssignmentId: null,
      basis: "litigation",
      reference: "Matter 26-104",
      reviewOn: "2999-01-01",
    },
    changes,
  );

export const releasingHold = (
  org: { entity: string },
  holdId: string,
  changes: JsonObject = {},
) =>
  command(
    { legalEntityId: org.entity, holdId, reason: "matter_ended" },
    changes,
  );

export const recording = (
  org: { entity: string },
  reviewedSha256: string,
  changes: JsonObject = {},
) =>
  command(
    {
      legalEntityId: org.entity,
      purpose: "support_participant",
      reviewedSha256,
    },
    changes,
  );

export async function held(
  db: Database,
  org: Scope,
  changes: JsonObject = {},
): Promise<string> {
  const placed = await fieldAccountsFor(
    db,
    org.finance,
  ).service.placeFieldRecordsHold(holding(org, changes));

  if (placed.outcome !== "applied") {
    throw new Error(JSON.stringify(placed));
  }

  return placed.holdId;
}

export async function recordedResults(
  db: Database,
  org: Scope,
  purpose = "support_participant",
) {
  const { next } = await kindOf(db, org.finance, purpose);

  const saved = await fieldAccountsFor(
    db,
    org.finance,
  ).service.recordFieldRecordResults(recording(org, next.sha256, { purpose }));

  if (saved.outcome !== "applied") {
    throw new Error(JSON.stringify(saved));
  }

  return saved;
}

export async function impactsOf(db: Database, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT change, purpose, content::jsonb AS content,
            content_sha256 = encode(sha256(convert_to(content, 'UTF8')), 'hex') AS digest_matches
       FROM private.field_records_impacts WHERE tenant_id = $1 ORDER BY recorded_at`,
    [tenant],
  );

  return readRows(rows);
}

export async function auditsOf(db: Database, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT user_id, action, resource_type, resource_id, details
       FROM public.audit_logs
      WHERE tenant_id = $1 AND action LIKE 'field_records_%'
      ORDER BY created_at`,
    [tenant],
  );

  return readRows(rows);
}

export const keysDigest = (keys: readonly string[]) =>
  createHash("sha256")
    .update([...keys].sort().join("\n"))
    .digest("hex");
