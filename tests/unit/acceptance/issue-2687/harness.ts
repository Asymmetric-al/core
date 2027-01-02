import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";

import type pg from "pg";

import { readColumn, readRow, readText } from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import { caller, fixtureIds, fixtureSql, keepAs } from "../issue-2678/harness";
import type { Caller } from "../issue-2678/harness";

export const MIGRATION_SUFFIX = "_al2687_worker_clearance.sql";

const DIRECTORY = "supabase/migrations";

export function migrationSql(suffix: string, rollback: boolean) {
  const [name, ...others] = readdirSync(DIRECTORY).filter(
    (file) =>
      file.endsWith(suffix) && file.startsWith("rollback_") === rollback,
  );

  if (!name || others.length > 0) {
    throw new Error(`Expected one file ending in ${suffix}`);
  }

  return migrationBody(`${DIRECTORY}/${name}`);
}

export const IDENTITY = {
  legal_name: "Legal Kestrel",
  real_country: "Country Kestrel",
  precise_location: "Place Kestrel",
};

export const EMERGENCY_REASON =
  "The worker was detained and the consulate needs a legal name now";

export function clearanceIds() {
  return {
    ...fixtureIds(),
    UF: randomUUID(),
    mF: randomUUID(),
    UC: randomUUID(),
    mC: randomUUID(),
    UH: randomUUID(),
    mH: randomUUID(),
    UOP: randomUUID(),
    pK: randomUUID(),
    wK: randomUUID(),
    pV: randomUUID(),
    wV: randomUUID(),
    pZ: randomUUID(),
    wZ: randomUUID(),
  };
}

export type ClearanceIds = ReturnType<typeof clearanceIds>;

export async function seedClearance(db: pg.Client, id: ClearanceIds) {
  await db.query(fixtureSql(id));
  await db.query(
    "update authz.memberships set is_tenant_admin = true where id = any($1::uuid[])",
    [[id.mS, id.mBS]],
  );
  const staff = [id.UF, id.UC, id.UH, id.UOP];
  await db.query(
    "insert into auth.users (id, email, email_confirmed_at) select u, 'acc2687-' || u || '@example.test', now() from unnest($1::uuid[]) u",
    [staff],
  );
  await db.query(
    "delete from authz.memberships where user_id = any($1::uuid[])",
    [staff],
  );
  await db.query(
    `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active) values
       ($1, $2, $7, 'staff', 'finance', true),
       ($3, $4, $7, 'staff', 'member_care', true),
       ($5, $6, $7, 'staff', 'hr', true)`,
    [id.mF, id.UF, id.mC, id.UC, id.mH, id.UH, id.TA],
  );
  await db.query(
    "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'acc2687', 'fixture operator')",
    [id.UOP],
  );
  await db.query(
    `insert into public.parties (id, tenant_id, display_name, security_level, security_level_source, public_alias) values
       ($1, $4, 'Worker Kestrel', 'restricted', 'manual', 'Birch'),
       ($2, $4, 'Worker Vale', 'high_risk', 'manual', 'Elm'),
       ($3, $5, 'Worker Zed', 'restricted', 'manual', 'Oak')`,
    [id.pK, id.pV, id.pZ, id.TA, id.TB],
  );
  await db.query(
    `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id) values
       ($1, $7, $2, null, $7), ($3, $7, $4, null, $7), ($5, $8, $6, null, $8)`,
    [id.wK, id.pK, id.wV, id.pV, id.wZ, id.pZ, id.TA, id.TB],
  );
  await db.query(
    `insert into private.party_restricted (party_id, tenant_id, legal_name, real_country, precise_location) values
       ($1, $4, 'Legal Kestrel', 'Country Kestrel', 'Place Kestrel'),
       ($2, $4, 'Legal Vale', 'Country Vale', 'Place Vale'),
       ($3, $5, 'Legal Zed', 'Country Zed', 'Place Zed')`,
    [id.pK, id.pV, id.pZ, id.TA, id.TB],
  );
}

export const text = (value: string | null) =>
  value === null ? "null" : `'${value.replaceAll("'", "''")}'`;

export function clearanceCalls(db: pg.Client, id: ClearanceIds) {
  const keep = keepAs(db, id);

  const callerOf = (
    user: keyof ClearanceIds,
    membership: keyof ClearanceIds,
    tenant: keyof ClearanceIds = "TA",
  ): Caller => ({
    sub: user,
    headers: {
      "x-asym-tenant": id[tenant],
      "x-asym-assignment": id[membership],
    },
  });

  const people = {
    admin: caller(id, "US", "mS", "TA"),
    finance: callerOf("UF", "mF"),
    care: callerOf("UC", "mC"),
    hr: callerOf("UH", "mH"),
    adminB: caller(id, "UBS", "mBS", "TB"),
    donor: caller(id, "UDA", "mDA", "TA"),
    missionary: caller(id, "UM", "mM", "TA"),
    operator: { sub: "UOP", aal: "aal2", headers: { "x-asym-tenant": id.TA } },
  } satisfies Record<string, Caller>;

  const ask = async (who: Caller, call: string) =>
    await keep("authenticated", who, `select public.${call} as r`);

  const must = async (who: Caller, call: string) => {
    const result = await ask(who, call);

    if (result.code !== null) {
      throw new Error(`${call}: ${result.code} ${result.message}`);
    }

    return readColumn(result.rows[0], "r");
  };

  return {
    people,
    ask,
    must,
    keep,
    reveal: (who: Caller, party: string, reason = "Visa paperwork") =>
      ask(
        who,
        `reveal_worker_identity('${id.TA}', '${party}', ${text(reason)})`,
      ),
    revealWithPhoto: (
      who: Caller,
      party: string,
      reason = "Visa paperwork",
      tenant = id.TA,
    ) =>
      ask(
        who,
        `reveal_worker_identity_with_photo('${tenant}', '${party}', ${text(reason)})`,
      ),
    setRole: (role: string, holds: boolean) =>
      `set_security_clearance_role('${role}', ${holds}, 'Team change')`,
    request: (party: string, days: number | null = 7, request = randomUUID()) =>
      `request_identity_access('${party}', '${request}', 'Visa paperwork', ${days})`,
    decide: (grant: string, allow: boolean, days: number | null = 7) =>
      `decide_identity_access('${grant}', ${allow}, ${allow ? days : null}, ${allow && days === null})`,
    emergency: (
      party: string,
      reason = EMERGENCY_REASON,
      request = randomUUID(),
    ) => `start_identity_emergency('${party}', '${request}', ${text(reason)})`,
    end: (grant: string) => `end_identity_access('${grant}')`,
    review: (grant: string, note = "Called the responder; the use was right") =>
      `review_identity_emergency('${grant}', ${text(note)})`,
  };
}

export async function grantRow(db: pg.Client, grant: string) {
  const found = await db.query(
    "select * from authz.identity_access_grants where id = $1",
    [grant],
  );

  return readRow(found.rows[0]);
}

export const grantId = (answer: unknown) => readText(readColumn(answer, "id"));
