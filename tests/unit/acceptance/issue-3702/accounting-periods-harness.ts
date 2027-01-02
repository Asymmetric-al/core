import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";

import { createAccountingOperationsService } from "../../../../packages/api/src/admin/accounting/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import {
  callerOf,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  asCaller,
  attempt,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { asGuard } from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { BOOKS_TIME_ZONE, CHART, month, opensIn } from "./native-books-answers";
import {
  confirmNativePolicy,
  prepare,
  runWithProof,
  setTaxTimeZone,
  start,
} from "./native-books-harness";

export { month, opensIn } from "./native-books-answers";

export const CHANGES = "private.accounting_period_changes";

export const CLOSES = "private.accounting_closes";

const ARGUMENTS = {
  read_accounting_periods: ["p_tenant_id", "p_legal_entity_id"],
  change_accounting_period: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_action",
    "p_period_start",
    "p_expected_revision",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

type PeriodCall = keyof typeof ARGUMENTS;

export const PERIOD_CALLS = [
  "read_accounting_periods",
  "change_accounting_period",
] as const satisfies readonly PeriodCall[];

const isPeriodCall = (name: string): name is PeriodCall => name in ARGUMENTS;

export const periodSql = (call: PeriodCall) =>
  `SELECT public.${call}(${ARGUMENTS[call]
    .map((argument, index) => `${argument} => $${index + 1}`)
    .join(", ")}) AS r`;

export const periodParams = (call: PeriodCall, args: JsonObject) =>
  ARGUMENTS[call].map((argument) => args[argument] ?? null);

export async function callPeriods(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
  proof: "fresh" | "old" = "fresh",
) {
  if (!isPeriodCall(name)) {
    throw new Error(`Unexpected call ${name}`);
  }

  if (
    Object.keys(args).toSorted().join(",") !==
    [...ARGUMENTS[name]].toSorted().join(",")
  ) {
    throw new Error(`Unexpected arguments for ${name}`);
  }

  const sql = periodSql(name);
  const params = periodParams(name, args);

  const answer =
    proof === "old"
      ? await runWithProof(db, who, proof, sql, params)
      : await asCaller(db, who, sql, params);

  return answer.ok
    ? { data: answer.rows[0]?.r ?? null, error: null }
    : {
        data: null,
        error: {
          code: answer.code ?? null,
          message: answer.message ?? null,
          hint: answer.hint ?? null,
          details: null,
        },
      };
}

export function periodsServiceFor(db: Client, who: Staff) {
  return createAccountingOperationsService(
    { tenantId: who.tenant, correlationId: randomUUID() },
    createClient<Database>("http://database.test", "fixture", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: {
          "x-asym-tenant": who.tenant,
          "x-asym-assignment": who.assignment,
        },
        fetch: rpcFetch(
          callerOf(who, "finance"),
          async (name, args) => await callPeriods(db, who, name, args),
        ),
      },
    }),
  );
}

export async function booksSince(
  db: Client,
  monthsAgo: number,
  org?: Org,
): Promise<Org> {
  const books = org ?? (await startedOrg(db));
  await role(db, null);

  const { tax_time_zone: storedZone, transfers } = readRow(
    (
      await db.query(
        `SELECT tax_time_zone,
                to_regprocedure('private.native_moved_restriction(uuid,text,uuid)') IS NOT NULL AS transfers
           FROM public.legal_entities WHERE id = $1`,
        [books.entity],
      )
    ).rows[0],
  );

  const zone = storedZone === null ? BOOKS_TIME_ZONE : readText(storedZone);

  if (storedZone === null) {
    await setTaxTimeZone(db, books.entity, zone);
  }

  const prepared = await prepare(db, books, {
    ...opensIn(month(-monthsAgo, zone)),
    ...(transfers === false && {
      chart: CHART.filter((line) => line.account_role !== "fund_transfer"),
    }),
  });

  if (readRow(prepared.data).outcome !== "applied") {
    throw new Error("Expected the preparation to be kept");
  }

  await confirmNativePolicy(db, books);

  if (readRow((await start(db, books)).data).outcome !== "applied") {
    throw new Error("Expected the books to start");
  }

  await role(db, null);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");

  return books;
}

export const readPeriods = async (db: Client, org: Org, who = org.finance) =>
  readRow(
    (
      await callPeriods(db, who, "read_accounting_periods", {
        p_tenant_id: org.tenant,
        p_legal_entity_id: org.entity,
      })
    ).data,
  );

export async function periodsOf(db: Client, org: Org) {
  const { periods } = await readPeriods(db, org);

  if (!Array.isArray(periods)) {
    throw new TypeError("Expected the periods");
  }

  return readRows(periods);
}

export async function periodAt(db: Client, org: Org, start_: string) {
  const period = (await periodsOf(db, org)).find(
    (one) => one.period_start === start_,
  );

  if (!period) {
    throw new Error(`Expected a period from ${start_}`);
  }

  return period;
}

export const standing = async (db: Client, org: Org, count: number) =>
  (await periodsOf(db, org))
    .slice(0, count)
    .map(
      ({ state, out_of_date: outOfDate }) =>
        `${readText(state)}${outOfDate === true ? " (out of date)" : ""}`,
    );

export type Action = "soft_close" | "reopen_to_soft_closed" | "reopen_to_open";

export const changing = (
  org: Org,
  action: Action,
  periodStart: string,
  revision: number,
  extra: JsonObject = {},
): JsonObject => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_action: action,
  p_period_start: periodStart,
  p_expected_revision: revision,
  p_reason: "The bank statement is reconciled.",
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...extra,
});

export const send = async (
  db: Client,
  org: Org,
  args: JsonObject,
  who = org.finance,
) => (await callPeriods(db, who, "change_accounting_period", args)).data;

export const revisionOf = async (db: Client, org: Org) =>
  readInteger((await readPeriods(db, org)).revision);

export const act = async (
  db: Client,
  org: Org,
  action: Action,
  periodStart: string,
  who = org.finance,
) =>
  await send(
    db,
    org,
    changing(org, action, periodStart, await revisionOf(db, org)),
    who,
  );

export async function softClose(db: Client, org: Org, ...starts: string[]) {
  for (const start_ of starts) {
    const answer = readRow(await act(db, org, "soft_close", start_));

    if (answer.outcome !== "applied") {
      throw new Error(`Expected ${start_} to close: ${JSON.stringify(answer)}`);
    }
  }
}

const VIEW = "private.accounting_close_view(uuid, uuid, bigint, date)";

async function closeSeen(
  db: Client,
  org: Pick<Org, "tenant" | "entity">,
  start_: string,
  preparation: number,
) {
  const { rows } = await db.query(
    "SELECT to_regprocedure($1) IS NOT NULL AS known",
    [VIEW],
  );

  if (readRow(rows[0]).known !== true) {
    return null;
  }

  const entered = await db.query(
    `SELECT COALESCE(current_setting('app.current_tenant_id', true), '') AS before,
            set_config('app.current_tenant_id', $1, true)`,
    [org.tenant],
  );

  const seen = await db.query(
    "SELECT private.accounting_close_view($1, $2, $3, $4)::text AS view",
    [org.tenant, org.entity, preparation, start_],
  );

  await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
    readText(readRow(entered.rows[0]).before),
  ]);

  const { view } = readRow(seen.rows[0]);

  return view === null ? null : readText(view);
}

const recordClose = async (
  db: Client,
  org: Pick<Org, "tenant" | "entity">,
  row: { sequence: number; start: string; preparation: number; view: string },
) =>
  await attempt(
    db,
    `INSERT INTO ${CLOSES}
       (tenant_id, legal_entity_id, native_preparation, sequence, period_start, entry_count,
        entries_sha256, chain_sha256, content, content_sha256)
     SELECT $1, $2, $3, $4, $5, (v.view ->> 'entry_count')::bigint, v.view ->> 'entries_sha256',
            v.view ->> 'chain_sha256', c.content,
            encode(sha256(convert_to(c.content, 'UTF8')), 'hex')
       FROM (SELECT $6::jsonb AS view) AS v
      CROSS JOIN LATERAL private.accounting_close_content($1, $2, $3, v.view, '{}') AS c(content)`,
    [
      org.tenant,
      org.entity,
      row.preparation,
      row.sequence,
      row.start,
      row.view,
    ],
  );

export async function insertChange(
  db: Client,
  org: Org,
  row: {
    sequence: number;
    start: string;
    from: string;
    to: string;
    preparation?: number;
  },
) {
  await role(db, null);

  const preparation = row.preparation ?? 1;

  const view =
    row.to === "hard_closed"
      ? await closeSeen(db, org, row.start, preparation)
      : null;

  const changed = await attempt(
    db,
    `INSERT INTO ${CHANGES}
       (tenant_id, legal_entity_id, native_preparation, sequence, period_start, from_state,
        to_state, reason, changed_at, changed_by, changed_by_assignment_id, command_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'Planted.', clock_timestamp(), $8, $9, gen_random_uuid())`,
    [
      org.tenant,
      org.entity,
      preparation,
      row.sequence,
      row.start,
      row.from,
      row.to,
      org.finance.user,
      org.finance.assignment,
    ],
  );

  if (!changed.ok || view === null) {
    return changed;
  }

  const recorded = await recordClose(db, org, {
    sequence: row.sequence,
    start: row.start,
    preparation,
    view,
  });

  return recorded.ok ? changed : recorded;
}

async function preparationOf(db: Client, org: Org) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT b.native_preparation::int AS preparation
       FROM private.accounting_books_state($1, $2) AS b`,
    [org.tenant, org.entity],
  );

  return readInteger(readRow(rows[0]).preparation);
}

export async function hardClose(db: Client, org: Org, ...starts: string[]) {
  const preparation = await preparationOf(db, org);

  for (const start_ of starts) {
    const sequence = (await revisionOf(db, org)) + 1;
    const { state } = await periodAt(db, org, start_);

    const planted = await insertChange(db, org, {
      sequence,
      start: start_,
      from: readText(state),
      to: "hard_closed",
      preparation,
    });

    if (!planted.ok) {
      throw new Error(`Expected a hard close: ${planted.message}`);
    }

    await db.query(
      `INSERT INTO public.audit_logs
         (tenant_id, user_id, action, resource_type, resource_id, details)
       SELECT c.tenant_id, c.changed_by, 'accounting_period_hard_closed', 'legal_entity',
              c.legal_entity_id,
              jsonb_build_object(
                'assignment_id', c.changed_by_assignment_id,
                'native_preparation', c.native_preparation,
                'period_start', c.period_start,
                'from_state', c.from_state,
                'to_state', c.to_state,
                'revision', c.sequence,
                'reason', c.reason,
                'changed_at', to_char(
                  c.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                'command_id', c.command_id)
         FROM ${CHANGES} AS c
        WHERE c.tenant_id = $1 AND c.legal_entity_id = $2
          AND c.native_preparation = $4 AND c.sequence = $3`,
      [org.tenant, org.entity, sequence, preparation],
    );
  }
}

export async function tenantAdmin(db: Client, org: Org) {
  const who = await staff(db, org, "admin");
  await grantAllEntities(db, who);

  return who;
}

export const KINDS = [
  "ordinary",
  "adjusting",
  "reconciling",
  "release",
] as const;

export const mayTake = async (
  db: Client,
  org: Pick<Org, "tenant" | "entity">,
  date: string | null,
  kind: string | null,
  person: Staff | null = null,
  reason: string | null = null,
) =>
  await asGuard(db, org.tenant, async () => {
    const answer = await attempt(
      db,
      `SELECT status, native_preparation::int, period_start::text, period_state
         FROM private.native_period_admission($1, $2, $3, $4,
           CASE WHEN $5::uuid IS NOT NULL THEN
             ROW($5::uuid, $6::uuid, $7::uuid, NULL, NULL, NULL)::tenant_guard.command_context END, $8)`,
      [
        org.tenant,
        org.entity,
        date,
        kind,
        person?.user ?? null,
        person?.tenant ?? null,
        person?.assignment ?? null,
        reason,
      ],
    );

    return answer.ok
      ? readRow(answer.rows[0])
      : { code: answer.code, message: answer.message };
  });
