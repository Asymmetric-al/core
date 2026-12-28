import { createHash, randomUUID } from "node:crypto";
import type { JsonObject } from "@asym/database/types";
import type pg from "pg";
import { z } from "zod";

import { attempt, role, storeEvent } from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";
import {
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
} from "../issue-2681/postgres-result";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";

export const DAY = 86_400;

export const nowSeconds = () => Math.floor(Date.now() / 1000);

export const sha = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const unique = () => randomUUID().replaceAll("-", "");

export type ComponentFacts = {
  id: string;
  amount: number;
  fee: number;
  net: number;
  currency: string;
  balance_type: string;
  type: string;
  reporting_category: string;
  status: string;
  created: number;
  available_on: number;
  exchange_rate: string | null;
  source_id: string | null;
  source_kind: string | null;
  source_livemode: boolean | null;
  payment_intent: string | null;
  fee_parts: { amount: number; currency: string; type: string }[];
  sha256: string;
};

export function component({
  amount = 1000,
  fee = 59,
  ...over
}: Partial<ComponentFacts> = {}): ComponentFacts {
  return {
    id: `txn_${unique()}`,
    amount,
    fee,
    net: amount - fee,
    currency: "usd",
    balance_type: "payments",
    type: "charge",
    reporting_category: "charge",
    status: "pending",
    created: nowSeconds() - 2 * DAY,
    available_on: nowSeconds() + DAY,
    exchange_rate: null,
    source_id: `ch_${unique()}`,
    source_kind: "charge",
    source_livemode: false,
    payment_intent: `pi_${unique()}`,
    fee_parts:
      fee === 0 ? [] : [{ amount: fee, currency: "usd", type: "stripe_fee" }],
    sha256: sha(randomUUID()),
    ...over,
  };
}

export type PayoutFacts = {
  id: string;
  amount: number;
  currency: string;
  status: string;
  automatic: boolean;
  method: string;
  type: string;
  source_type: string;
  reconciliation_status: string;
  created: number;
  arrival_date: number;
  livemode: boolean;
  balance_transaction: string | null;
  failure_balance_transaction: string | null;
  original_payout: string | null;
  reversed_by: string | null;
  failure_code: string | null;
  destination: string | null;
  sha256: string;
};

export function payout(over: Partial<PayoutFacts> = {}): PayoutFacts {
  return {
    id: `po_${unique()}`,
    amount: 5000,
    currency: "usd",
    status: "paid",
    automatic: true,
    method: "standard",
    type: "bank_account",
    source_type: "card",
    reconciliation_status: "completed",
    created: nowSeconds() - 2 * DAY,
    arrival_date: nowSeconds() - DAY,
    livemode: false,
    balance_transaction: `txn_${unique()}`,
    failure_balance_transaction: null,
    original_payout: null,
    reversed_by: null,
    failure_code: null,
    destination: `ba_${unique()}`,
    sha256: sha(randomUUID()),
    ...over,
  };
}

const nextRead = z.object({
  stage: z.string(),
  created_gte: z.number().nullable().default(null),
  created_lt: z.number().default(0),
  starting_after: z.string().nullable().default(null),
  payouts: z.array(z.string()).default([]),
  payout: z.string().default(""),
});

export type Next = z.infer<typeof nextRead>;

type Answer = ReturnType<typeof readCommand>;

export const nextOf = (answer: Answer): Next => nextRead.parse(answer.next);

export async function accountId(db: pg.Client, account: string) {
  await role(db, null);

  return readRowId(
    (
      await db.query(
        "SELECT id FROM public.payment_provider_accounts WHERE provider_account_id = $1",
        [account],
      )
    ).rows[0],
  );
}

export async function command(db: pg.Client, sql: string, params: unknown[]) {
  await role(db, null);
  await db.query(
    "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
  );
  await role(db, "service_role");
  const answer = await attempt(db, sql, params);
  await role(db, null);

  return answer;
}

export async function said(
  db: pg.Client,
  sql: string,
  params: unknown[],
): Promise<Answer> {
  const answer = await command(db, sql, params);

  return answer.ok
    ? readCommand(answer.rows[0])
    : { refused: answer.code, message: answer.message };
}

export const START = "SELECT public.start_settlement_read($1::uuid) AS r";

export const RECORD =
  "SELECT public.record_settlement_page($1::uuid, $2::uuid, $3::jsonb) AS r";

export const FAIL =
  "SELECT public.record_settlement_failure($1::uuid, $2::uuid, $3, $4) AS r";

export const start = (db: pg.Client, id: string) => said(db, START, [id]);

export const record = (
  db: pg.Client,
  id: string,
  ticket: unknown,
  page: JsonObject,
) => said(db, RECORD, [id, ticket, JSON.stringify(page)]);

export function listed(
  account: string,
  next: Next,
  items: JsonObject[],
  more = false,
) {
  return {
    account,
    stage: next.stage,
    request_id: "req_test",
    items,
    has_more: more,
    created_gte: next.created_gte,
    created_lt: next.created_lt,
    starting_after: next.starting_after,
  };
}

export type Provider = {
  components: ComponentFacts[];
  payouts: PayoutFacts[];
  pageSize?: number;
  unread?: string[];
  members?: Record<string, ComponentFacts[]>;
};

export const unreadPayout = (
  id: string,
  created: number | null,
  why = "malformed",
) => ({ id, created, unread: why });

export function memberPage(
  account: string,
  next: Next,
  items: JsonObject[],
  more = false,
) {
  return {
    account,
    stage: next.stage,
    payout: next.payout,
    request_id: "req_members",
    items,
    has_more: more,
    starting_after: next.starting_after,
  };
}

export const failedList = (account: string, next: Next, why: string) => ({
  ...memberPage(account, next, []),
  request_id: null,
  unread: why,
});

const newestFirst = (
  left: { created: number; id: string },
  right: { created: number; id: string },
) => right.created - left.created || (left.id < right.id ? 1 : -1);

export function answerOf(account: string, next: Next, provider: Provider) {
  if (next.stage === "payout_reads") {
    const found = provider.payouts
      .filter((p) => next.payouts.includes(p.id))
      .map((p) =>
        provider.unread?.includes(p.id)
          ? unreadPayout(p.id, null, "read_failed")
          : p,
      );

    return {
      account,
      stage: next.stage,
      request_ids: Object.fromEntries(
        found.map((p): [string, string | null] => [
          p.id,
          "unread" in p ? null : `req_${p.id}`,
        ]),
      ),
      items: found,
      missing: next.payouts.filter((id) => !found.some((p) => p.id === id)),
    };
  }

  if (next.stage === "payout_members") {
    const members = provider.members?.[next.payout] ?? [];

    const from =
      members.findIndex((item) => item.id === next.starting_after) + 1;

    const size = provider.pageSize ?? 100;

    return memberPage(
      account,
      next,
      members.slice(from, from + size),
      members.length > from + size,
    );
  }

  const source: (ComponentFacts | PayoutFacts)[] =
    next.stage === "balance" ? provider.components : provider.payouts;

  const inside = source
    .filter(
      (item) =>
        item.created < next.created_lt &&
        (next.created_gte === null || item.created >= next.created_gte),
    )
    .toSorted(newestFirst);

  const from = next.starting_after
    ? inside.findIndex((item) => item.id === next.starting_after) + 1
    : 0;

  const size = provider.pageSize ?? 100;

  return listed(
    account,
    next,
    inside
      .slice(from, from + size)
      .map((item) =>
        provider.unread?.includes(item.id)
          ? unreadPayout(item.id, item.created)
          : item,
      ),
    inside.length > from + size,
  );
}

export async function readAll(
  db: pg.Client,
  id: string,
  account: string,
  provider: Provider,
) {
  let answer = await start(db, id);
  const ticket = answer.ticket;
  const asked: Next[] = [];

  while (isRecord(answer.next)) {
    const next = nextOf(answer);
    asked.push(next);
    answer = await record(db, id, ticket, answerOf(account, next, provider));

    if (asked.length > 200) {
      throw new Error("The pass does not end.");
    }
  }

  return { answer, asked };
}

export async function kept(
  db: pg.Client,
  table: "settlement_components" | "processor_payouts",
  tenant: string,
) {
  await role(db, null);
  const key = table === "processor_payouts" ? "payout_id" : "component_id";

  return readRows(
    (
      await db.query(
        `SELECT * FROM private.${table} WHERE tenant_id = $1 ORDER BY ${key}, revision`,
        [tenant],
      )
    ).rows,
  );
}

export async function state(db: pg.Client, account: string) {
  await role(db, null);

  return readRow(
    (
      await db.query(
        "SELECT * FROM private.settlement_accounts WHERE provider_account_id = $1",
        [account],
      )
    ).rows[0],
  );
}

export async function hint(db: pg.Client, side: Side, payoutId: string) {
  return await storeEvent(db, side, {
    type: "payout.failed",
    payload: (event) => ({
      ...event,
      type: "payout.failed",
      data: { object: { id: payoutId, object: "payout" } },
    }),
  });
}

export async function countOf(db: pg.Client, sql: string, params: unknown[]) {
  await role(db, null);

  return readInteger(readRow((await db.query(sql, params)).rows[0]).n);
}
