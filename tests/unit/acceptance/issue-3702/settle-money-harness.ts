import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { listOf, settle } from "../issue-1041/accounting-release-harness";
import {
  dayIn,
  giftOn,
  noonOf,
  plantLaterEntry,
  refundBooks,
  refunded,
  releaseRefunds,
} from "../issue-1091/refunds-harness";
import { chargeOn } from "../issue-1099/fees-harness";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
import { readRow, readText } from "../issue-2681/postgres-result";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { disputeTold } from "./dispute-books-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { givingKit } from "./openings-harness";
import {
  ARRIVED,
  GIVEN,
  LEFT,
  booksOpenedWith,
  chargeOf,
  disputeMoved,
  processorFor,
  refundOf,
  releaseAll,
} from "./payouts-harness";
import type { PayoutBooks } from "./payouts-harness";
import { AGENT, given, released } from "./posted-gifts-harness";
import { faultsIn } from "./restore-check-harness";

export const MONEY_MIGRATION =
  "20270358101500_al3702_settle_processor_money.sql";

export const ENDED = dayIn(-1, 25);

const ARGUMENTS = {
  read_money_to_settle: ["p_tenant_id", "p_legal_entity_id"],
  preview_settled_money: ["p_tenant_id", "p_legal_entity_id", "p_money"],
  settle_processor_money: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_money",
    "p_review_sha256",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

export type MoneyCall = keyof typeof ARGUMENTS;

export const MONEY_CALLS = [
  "read_money_to_settle",
  "preview_settled_money",
  "settle_processor_money",
] as const satisfies readonly MoneyCall[];

const isMoneyCall = (name: string): name is MoneyCall => name in ARGUMENTS;

export const moneySql = (call: MoneyCall) =>
  `SELECT public.${call}(${ARGUMENTS[call]
    .map((argument, index) => `${argument} => $${index + 1}`)
    .join(", ")}) AS r`;

export const moneyParams = (call: MoneyCall, args: JsonObject) =>
  ARGUMENTS[call].map((argument) =>
    argument === "p_money"
      ? JSON.stringify(args[argument] ?? null)
      : (args[argument] ?? null),
  );

export async function callMoney(
  db: Client,
  who: Books["finance"],
  name: string,
  args: JsonObject,
) {
  if (!isMoneyCall(name)) {
    throw new Error(`Unexpected call ${name}`);
  }

  const answer = await asCaller(
    db,
    who,
    moneySql(name),
    moneyParams(name, args),
  );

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

const named = (org: Books): JsonObject => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
});

export async function moneyOf(db: Client, org: Books, who = org.finance) {
  const { data, error } = await callMoney(
    db,
    who,
    "read_money_to_settle",
    named(org),
  );

  return error ? { error: error.code } : readRow(data);
}

type MoneyList = Awaited<ReturnType<typeof moneyOf>>;

const rowsOf = (list: MoneyList, part: string) => {
  if ("error" in list) {
    throw new Error("Expected a list");
  }

  return listOf(readRow(list[part]).rows);
};

export const decidedBy = async (db: Client, org: Books) =>
  rowsOf(await moneyOf(db, org), "decide");

export const settledIn = async (db: Client, org: Books) =>
  rowsOf(await moneyOf(db, org), "settled");

export const waitingMoney = async (db: Client, org: Books) =>
  (await decidedBy(db, org)).map(({ kind, amount, reason }) => [
    kind,
    amount,
    reason,
  ]);

export async function onlyMoney(db: Client, org: Books) {
  const [row, ...others] = await decidedBy(db, org);

  if (!row || others.length > 0) {
    throw new Error("Expected one amount to decide");
  }

  return readText(row.money_id);
}

export const asCost = (
  money: string,
  account: string,
  fund: string | null,
  extra: JsonObject = {},
): JsonObject => ({
  money_id: money,
  role: "expense",
  account_id: account,
  fund_id: fund,
  expense_function: "management",
  activity_region: "united_states",
  ...extra,
});

export const asOwed = (
  money: string,
  account: string,
  fund: string | null,
  extra: JsonObject = {},
): JsonObject => ({
  money_id: money,
  role: "other_asset",
  account_id: account,
  fund_id: fund,
  ...extra,
});

export const goingTo = (
  money: string,
  accountRole: string,
  account: string,
  fund: string | null,
  extra: JsonObject = {},
): JsonObject => ({
  money_id: money,
  role: accountRole,
  account_id: account,
  fund_id: fund,
  ...extra,
});

export const takingMoneyBack = (money: string): JsonObject => ({
  money_id: money,
  take_back: true,
});

export const confirming = (money: string): JsonObject => ({
  money_id: money,
  confirm: true,
});

export async function previewedMoney(
  db: Client,
  org: Books,
  money: JsonObject,
  who = org.finance,
) {
  const { data, error } = await callMoney(db, who, "preview_settled_money", {
    ...named(org),
    p_money: money,
  });

  return error ? { error: error.code } : readRow(data);
}

export type MoneyPreview = Awaited<ReturnType<typeof previewedMoney>>;

export const refusalsOf = (preview: MoneyPreview) =>
  "refusals" in preview
    ? listOf(preview.refusals).map(({ reason }) => reason)
    : [JSON.stringify(preview)];

export const moneyDigestOf = (preview: MoneyPreview) =>
  "review_sha256" in preview && preview.review_sha256 !== null
    ? readText(preview.review_sha256)
    : null;

export const settlingMoney = (
  org: Books,
  money: JsonObject,
  preview: MoneyPreview,
  extra: JsonObject = {},
): JsonObject => ({
  ...named(org),
  p_money: money,
  p_review_sha256: moneyDigestOf(preview) ?? "0".repeat(64),
  p_reason: "The provider's letter of the 20th says what it was.",
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...extra,
});

export async function sendMoney(
  db: Client,
  org: Books,
  args: JsonObject,
  who = org.finance,
) {
  const { data, error } = await callMoney(
    db,
    who,
    "settle_processor_money",
    args,
  );

  return error ? { error: error.code } : readRow(data);
}

export async function settledMoney(
  db: Client,
  org: Books,
  money: JsonObject,
  extra: JsonObject = {},
) {
  const preview = await previewedMoney(db, org, money);

  const answer = await sendMoney(
    db,
    org,
    settlingMoney(org, money, preview, extra),
  );

  if (!("outcome" in answer) || answer.outcome !== "applied") {
    throw new Error("Expected the money to be booked");
  }

  await settle(db);

  return readText(answer.release_id);
}

export const costAccount = async (db: Client, org: Books) =>
  (await accountFor(db, org, "expense")).id;

export const bookedAsCost = async (
  db: Client,
  org: Books,
  fund: string | null,
  money?: string,
) =>
  await settledMoney(
    db,
    org,
    asCost(
      money ?? (await onlyMoney(db, org)),
      await costAccount(db, org),
      fund,
    ),
  );

export async function excessOf(db: Client, dispute: string, step: number) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT private.accounting_money_excess_id(d.id, $2) AS id FROM public.gift_disputes AS d WHERE d.dispute_id = $1",
    [dispute, step],
  );

  return readText(readRow(rows[0]).id);
}

export const withoutAGift = (
  date: string,
  cents: number,
  over: Partial<ComponentFacts> = {},
  later = 0,
) =>
  chargeOn(
    date,
    cents,
    0,
    {
      type: "adjustment",
      reporting_category: "other_adjustment",
      source_id: null,
      source_kind: null,
      source_livemode: null,
      payment_intent: null,
      ...over,
    },
    later,
  );

export async function linesOfRelease(db: Client, release: string) {
  await role(db, null);

  const { rows } = await db.query<{
    entry_date: string;
    lines: [role: string, fund: string, cents: number][];
  }>(
    `SELECT e.entry_date::TEXT, (
       SELECT jsonb_agg(jsonb_build_array(
                a.account_role, f.name,
                COALESCE(l.debit_amount, -l.credit_amount))
                ORDER BY COALESCE(l.debit_amount, -l.credit_amount) DESC, a.account_role, f.name)
         FROM private.accounting_entry_lines AS l
         JOIN private.accounting_accounts AS a
           ON a.tenant_id = l.tenant_id AND a.account_id = l.account_id
         JOIN public.funds AS f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
        WHERE l.tenant_id = e.tenant_id AND l.entry_id = e.id) AS lines
       FROM private.accounting_release_gifts AS g
       JOIN private.accounting_entries AS e
         ON e.tenant_id = g.tenant_id AND e.posting_intent_id = g.posting_intent_id
      WHERE g.release_id = $1
      ORDER BY g.ordinal`,
    [release],
  );

  return rows.map(({ entry_date: on, lines }) => ({ on, lines }));
}

export async function aboveTheGift(
  db: Client,
  books: PayoutBooks,
  status: "needs_response" | "lost" = "lost",
) {
  const { org, water } = books;
  const gift = await giftOn(db, org, GIVEN, [{ amount: 10_000, fund: water }]);
  const other = await giftOn(db, org, GIVEN, [{ amount: 30_000, fund: water }]);
  const refund = await refunded(db, org, gift, 4000, LEFT);
  await released(db, org, {}, month(-1));
  await releaseRefunds(db, org);

  const dispute = await disputeTold(db, org, gift, {
    status: "needs_response",
    cents: 10_000,
    on: ARRIVED,
  });

  const processor = processorFor(db, org);

  const listed = [
    chargeOf(gift, GIVEN, 10_000, 0),
    chargeOf(other, GIVEN, 30_000, 0, 1),
    refundOf(gift, refund, LEFT, 4000),
    disputeMoved(gift, dispute, ARRIVED, 10_000),
  ];

  await processor.counts(...listed);

  if (status === "lost") {
    await disputeTold(db, org, gift, {
      status: "lost",
      cents: 10_000,
      on: ENDED,
      id: dispute,
    });
  }

  await releaseAll(db, org);

  return { gift, other, refund, dispute, processor, listed };
}

export async function withOtherCode(
  db: Client,
  name: string,
  from: string,
  to: string,
) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT pg_get_functiondef($1::regproc) AS body",
    [name],
  );

  const body = readText(readRow(rows[0]).body);

  if (!body.includes(from)) {
    throw new Error(`${name} doesn't say ${from}`);
  }

  await db.query(body.replace(from, to));
}

export const heldForOthers = async (db: Client, org: Books) => {
  await confirmNativePolicy(db, org, {
    gifts_held_as_agent: "accepted_terms_decide",
    opening_restriction_evidence: "accountant_schedule",
  });
  await given(db, { 1: AGENT });
};

export async function passedOn(db: Client, cents: number) {
  const org = await refundBooks(db);
  await heldForOthers(db, org);
  const gift = await giftOn(db, org, dayIn(-2, 10), [{ amount: 20_000 }]);
  await released(db, org, {}, month(-2));
  await plantLaterEntry(db, gift.gift, [
    { accountRole: "agent_gift_liability", side: "debit", cents },
    { accountRole: "processor_clearing", side: "credit", cents },
  ]);

  return { org, gift, planted: await faultsIn(db, org) };
}

export const BEFORE_THE_BOOKS = dayIn(-4, 28);

export const WENT_BACK = dayIn(-3, 10);

type Payment = { stage: Awaited<ReturnType<typeof stagedBefore>> };

export const stagedBefore = async (
  db: Client,
  org: Books,
  lines: { amount: number; fund: string; fee?: true }[],
) => await givingKit(db).given(org, noonOf(BEFORE_THE_BOOKS), lines);

export async function refundTold(
  db: Client,
  org: Books,
  { stage }: Payment,
  cents: number,
  {
    on = WENT_BACK,
    status = "succeeded",
    id,
  }: {
    on?: string;
    status?: string;
    id?: string;
  } = {},
) {
  const heard = await givingKit(db).refund(org, stage, {
    status,
    cents,
    at: noonOf(on),
    created: noonOf(WENT_BACK),
    id,
  });

  return heard.id;
}

type Shares = NonNullable<Parameters<typeof booksOpenedWith>[1]["processor"]>;

export async function wentBack(
  db: Client,
  processor: Shares,
  own: Shares,
  transit: Shares = {},
) {
  const books = await booksOpenedWith(db, { processor, transit });
  const { org } = books;

  const lines = (["operating", "water", "meals", "teachers"] as const).flatMap(
    (fund) =>
      own[fund] === undefined ? [] : [{ amount: own[fund], fund: books[fund] }],
  );

  const payment = { stage: await stagedBefore(db, org, lines) };

  const cents = lines.reduce((sum, { amount }) => sum + amount, 0);

  const id = await refundTold(db, org, payment, cents);
  const reader = processorFor(db, org);
  const charge = chargeOf(payment, BEFORE_THE_BOOKS, cents, 0);
  const refund = refundOf(payment, id, WENT_BACK, cents);

  const others =
    Object.values(processor).reduce((sum, amount) => sum + amount, 0) - cents;

  await reader.counts(
    charge,
    refund,
    ...(others > 0 ? [chargeOn(BEFORE_THE_BOOKS, others, 0)] : []),
  );

  return { ...books, payment, cents, id, reader, charge, refund };
}
