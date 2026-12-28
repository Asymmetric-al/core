import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";

import { callAccounting, read } from "../issue-1041/accounting-policy-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  attempt,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  booksSince,
  hardClose,
  month,
  softClose,
} from "../issue-3702/accounting-periods-harness";
import { asGuard } from "../issue-3702/chart-of-accounts-harness";
import type { Org } from "../issue-3702/chart-of-accounts-harness";
import { BOOKS_TIME_ZONE, dateIn } from "../issue-3702/native-books-answers";

export const CORRECTION_MIGRATION =
  "20270357363500_al1090_correction_policy.sql";

export const CORRECTIONS = "corrections";

export const HARD_CLOSED_ANSWERS = [
  "first_open_month",
  "reopen_own_month",
  "either_first_open_month_suggested",
  "accountant_decides",
] as const;

export const BEFORE_OPENING_ANSWERS = [
  "first_open_month",
  "accountant_decides",
] as const;

export const CAUSES = [
  "subsequent_economic_event",
  "source_fact_correction",
  "accounting_policy_or_mapping_correction",
  "delivery_duplicate_or_omission",
  "provider_record_drift",
  "potential_prior_period_error",
] as const;

export const FIRST_OPEN = {
  hard_closed_month: "first_open_month",
  before_opening: "first_open_month",
};

export const EITHER = {
  hard_closed_month: "either_first_open_month_suggested",
  before_opening: "accountant_decides",
};

export const readCorrections = async (
  db: Client,
  org: Org,
  choices: JsonObject | null = null,
  who = org.finance,
) =>
  await read(
    db,
    org,
    { p_source_family: CORRECTIONS, p_choices: choices },
    who,
  );

export async function correcting(
  db: Client,
  org: Org,
  choices: JsonObject = FIRST_OPEN,
  extra: JsonObject = {},
): Promise<JsonObject> {
  const answer = readRow((await readCorrections(db, org, choices)).data);
  const version = Number(answer.version);

  return {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    p_source_family: CORRECTIONS,
    p_contract_version: 1,
    p_choices: choices,
    p_expected_version: version,
    p_content_sha256: readText(readRow(answer.proposed).content_sha256),
    p_accepted: true,
    p_reason: version === 0 ? null : "Our accountant asked for this.",
    p_command_id: randomUUID(),
    p_correlation_id: randomUUID(),
    ...extra,
  };
}

export async function confirmCorrections(
  db: Client,
  org: Org,
  choices: JsonObject = FIRST_OPEN,
  extra: JsonObject = {},
  who = org.finance,
) {
  const { data } = await callAccounting(
    db,
    who,
    "confirm_accounting_policy",
    await correcting(db, org, choices, extra),
  );

  return readRow(data);
}

export interface Question {
  booking?: string | null;
  cause?: string | null;
  happened: string | null;
  discovered?: string | null;
  providerDate?: string | null;
  version?: number | null;
  treatment?: string | null;
  reason?: string | null;
  person?: Staff | null;
}

export const today = (zone = BOOKS_TIME_ZONE) => dateIn(zone);

export function dayAfter(date: string, days = 1) {
  const [year = 0, month_ = 1, day = 1] = date.split("-").map(Number);

  return new Date(Date.UTC(year, month_ - 1, day + days))
    .toISOString()
    .slice(0, 10);
}

export async function ask(
  db: Client,
  org: Pick<Org, "tenant" | "entity">,
  {
    booking = "correction",
    cause = "subsequent_economic_event",
    happened,
    discovered = today(),
    providerDate = null,
    version = null,
    treatment = null,
    reason = null,
    person = null,
  }: Question,
) {
  return await asGuard(db, org.tenant, async () => {
    const answer = await attempt(
      db,
      `SELECT private.correction_policy_evaluation($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
         CASE WHEN $11::uuid IS NOT NULL THEN
           ROW($11::uuid, $12::uuid, $13::uuid, NULL, NULL, NULL)::tenant_guard.command_context END) AS r`,
      [
        org.tenant,
        org.entity,
        booking,
        cause,
        happened,
        discovered,
        providerDate,
        version,
        treatment,
        reason,
        person?.user ?? null,
        person?.tenant ?? null,
        person?.assignment ?? null,
      ],
    );

    return answer.ok
      ? readRow(answer.rows[0]?.r)
      : { code: answer.code, message: answer.message };
  });
}

export async function closedBooks(db: Client) {
  const org = await booksSince(db, 5);
  await softClose(db, org, month(-5), month(-4), month(-3));
  await hardClose(db, org, month(-5), month(-4));

  return org;
}

export async function movePreparation(
  db: Client,
  org: Org,
  opening: string,
  firstMonth: string,
) {
  await role(db, null);
  const table = "private.accounting_native_preparations";
  const trigger = "accounting_native_preparations_no_mutate";
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
  await db.query(
    `ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS accounting_native_preparations_opening_check`,
  );
  await db.query(
    `UPDATE ${table} SET opening_date = $2, fiscal_year_first_month = $3 WHERE tenant_id = $1`,
    [org.tenant, opening, Number(firstMonth.slice(5, 7))],
  );
  await db.query(`ALTER TABLE ${table} ENABLE ALWAYS TRIGGER ${trigger}`);
  await db.query("SET CONSTRAINTS ALL DEFERRED");
}

export async function lastYearsBooks(db: Client) {
  const org = await booksSince(db, 0);
  await movePreparation(db, org, month(-14), month(-14));
  const lastYear = Array.from({ length: 12 }, (_one, at) => month(at - 14));
  await softClose(db, org, ...lastYear);
  await hardClose(db, org, ...lastYear);

  return org;
}

export async function correctionVersions(db: Client, tenant: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT version::int, replaces_version::int, books_kind, content, content_sha256, reason,
                rules_version, contract_version, confirmed_by
           FROM private.accounting_policy_versions
          WHERE tenant_id = $1 AND source_family = 'corrections' ORDER BY version`,
        [tenant],
      )
    ).rows,
  );
}

export async function withTwoClosingSessions(
  db: Client,
  committed: CommittedFixtures,
  run: (sessions: {
    org: Org;
    s1: Client;
    s2: Client;
    pid: number;
  }) => Promise<void>,
) {
  const s1 = new Client({ connectionString: ADMIN_URL });
  const s2 = new Client({ connectionString: ADMIN_URL });
  await Promise.all([s1.connect(), s2.connect()]);

  try {
    await db.query("BEGIN");
    const org = await booksSince(db, 2);
    await role(db, null);
    await db.query("COMMIT");
    committed.tenants.push(org.tenant);
    committed.users.push(org.finance.user);
    await s1.query("BEGIN");
    await s2.query("BEGIN");
    await run({ org, s1, s2, pid: await pidOf(s2) });
  } finally {
    await Promise.all([s1.end(), s2.end()]);
  }
}
