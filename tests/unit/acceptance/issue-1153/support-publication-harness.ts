import { randomUUID } from "node:crypto";

import type { Client as Database } from "pg";

import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import { asCaller, attempt, role } from "../issue-2681/wp8a-rest2a-harness";

export type PublicationScope = { tenant: string; entity: string };

export const NOTHING = { outcome: "not_permitted_or_not_found" };

export const startsAt = (instant: string) =>
  `CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
     p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
     OUT started_at timestamptz, OUT cutover_zone text)
     RETURNS record LANGUAGE sql STABLE SET search_path='' AS $$
     SELECT (${instant})::timestamptz, 'UTC'::text $$`;

export async function newestVersion(
  db: Database,
  { tenant, entity }: PublicationScope,
) {
  await role(db, null);

  return readInteger(
    readRow(
      (
        await db.query(
          `SELECT coalesce(max(version), 0)::int AS version FROM private.field_account_publications
            WHERE tenant_id = $1 AND legal_entity_id = $2`,
          [tenant, entity],
        )
      ).rows[0],
    ).version,
  );
}

export async function publish(
  db: Database,
  finance: FieldAccountCaller,
  entity: string,
  profile: string,
) {
  const saved = await fieldAccountsFor(db, finance).service.savePublication({
    legalEntityId: entity,
    expectedVersion: await newestVersion(db, {
      tenant: finance.tenant,
      entity,
    }),
    profile,
    commandId: randomUUID(),
  });

  await role(db, null);

  if (saved.outcome !== "applied") {
    throw new Error(saved.outcome);
  }

  return saved.version;
}

export async function linkOf(db: Database, who: FieldAccountCaller) {
  const answer = await asCaller(
    db,
    who,
    "SELECT public.read_own_support_accounts($1) AS r",
    [who.tenant],
    {
      "x-asym-tenant": who.tenant,
      "x-asym-assignment": who.assignment,
      "x-asym-support-view": "entry",
    },
  );

  return readRow(answer.rows[0]).r;
}

export const listOf = async (db: Database, who: FieldAccountCaller) =>
  await fieldAccountsFor(db, who).service.listOwnSupportAccounts();

export async function accountOf(db: Database, supportAssignmentId: string) {
  await role(db, null);

  return readText(
    readRow(
      (
        await db.query(
          "SELECT id FROM private.field_accounts WHERE support_assignment_id = $1",
          [supportAssignmentId],
        )
      ).rows[0],
    ).id,
  );
}

export async function contentOf(
  db: Database,
  who: FieldAccountCaller,
  account: string,
) {
  await role(db, null);
  await db.query(
    `SELECT set_config('request.jwt.claims', $1, true),
            set_config('request.headers', $2, true),
            set_config('app.current_tenant_id', $3, true)`,
    [
      JSON.stringify({ sub: who.user, role: "authenticated" }),
      JSON.stringify({
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment,
      }),
      who.tenant,
    ],
  );
  await role(db, "tenant_guard");

  const answer = await attempt(
    db,
    "SELECT private.published_support_account($1, $2, clock_timestamp()) AS r",
    [who.tenant, account],
  );

  await role(db, null);
  await db.query(
    `SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true),
            set_config('app.current_tenant_id', '', true)`,
  );

  return answer.ok ? readRow(answer.rows[0]).r : answer.message;
}

export async function shownIn(
  db: Database,
  { tenant, entity }: PublicationScope,
) {
  await role(db, null);

  return readRow(
    (
      await db.query(
        "SELECT private.field_account_shown_profile($1, $2) AS shown",
        [tenant, entity],
      )
    ).rows[0],
  ).shown;
}

export async function proofOf(
  db: Database,
  { tenant, entity }: PublicationScope,
) {
  await role(db, null);

  return readRow(
    (
      await db.query(
        "SELECT * FROM private.field_account_publication_proof($1, $2)",
        [tenant, entity],
      )
    ).rows[0],
  );
}

export async function faultsOf(
  db: Database,
  { tenant, entity }: PublicationScope,
  proof: string | null,
) {
  await role(db, null);

  return readRow(
    (
      await db.query(
        "SELECT private.field_account_publication_faults($1, $2, $3) AS faults",
        [tenant, entity, proof],
      )
    ).rows[0],
  ).faults;
}
