import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { listOf, settle } from "../issue-1041/accounting-release-harness";
import { giftOn } from "../issue-1091/refunds-harness";
import { chargeOn } from "../issue-1099/fees-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import {
  ARRIVED,
  GIVEN,
  LEFT,
  bookedMovements,
  chargeOf,
  paidOn,
  payoutReview,
  processorFor,
} from "./payouts-harness";
import type { PayoutBooks } from "./payouts-harness";

export const BY_HAND_MIGRATION = "20270357366936_al3702_settle_payouts.sql";

const ARGUMENTS = {
  preview_settled_payout: ["p_tenant_id", "p_legal_entity_id", "p_payout"],
  settle_payout: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_payout",
    "p_review_sha256",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

export type SettleCall = keyof typeof ARGUMENTS;

export const SETTLE_CALLS = [
  "preview_settled_payout",
  "settle_payout",
] as const satisfies readonly SettleCall[];

const isSettleCall = (name: string): name is SettleCall => name in ARGUMENTS;

export async function callSettled(
  db: Client,
  who: Books["finance"],
  name: string,
  args: JsonObject,
) {
  if (!isSettleCall(name)) {
    throw new Error(`Unexpected call ${name}`);
  }

  const named = ARGUMENTS[name];

  const answer = await asCaller(
    db,
    who,
    `SELECT public.${name}(${named
      .map((argument, index) => `${argument} => $${index + 1}`)
      .join(", ")}) AS r`,
    named.map((argument) =>
      argument === "p_payout"
        ? JSON.stringify(args[argument] ?? null)
        : (args[argument] ?? null),
    ),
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

export type Shares = Readonly<Record<string, number>>;

export const sharing = (factId: string, shares: Shares): JsonObject => ({
  fact_id: factId,
  shares: Object.entries(shares).map(([fund, amount]) => ({
    fund_id: fund,
    amount,
  })),
});

export const takingBack = (factId: string): JsonObject => ({
  fact_id: factId,
  take_back: true,
});

const named = (org: Books): JsonObject => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
});

export async function previewed(
  db: Client,
  org: Books,
  payout: JsonObject,
  who = org.finance,
) {
  const { data, error } = await callSettled(db, who, "preview_settled_payout", {
    ...named(org),
    p_payout: payout,
  });

  return error ? { error: error.code } : readRow(data);
}

export type Preview = Awaited<ReturnType<typeof previewed>>;

export const refusalsIn = (preview: Preview) =>
  "refusals" in preview
    ? listOf(preview.refusals).map(({ reason }) => reason)
    : [JSON.stringify(preview)];

export const digestOf = (preview: Preview) =>
  "review_sha256" in preview && preview.review_sha256 !== null
    ? readText(preview.review_sha256)
    : null;

export const settling = (
  org: Books,
  payout: JsonObject,
  preview: Preview,
  extra: JsonObject = {},
): JsonObject => ({
  ...named(org),
  p_payout: payout,
  p_review_sha256: digestOf(preview) ?? "0".repeat(64),
  p_reason: "The bank statement and the agency's letter say whose it is.",
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...extra,
});

export async function sendSettled(
  db: Client,
  org: Books,
  args: JsonObject,
  who = org.finance,
) {
  const { data, error } = await callSettled(db, who, "settle_payout", args);

  return error ? { error: error.code } : readRow(data);
}

export async function settledPayout(
  db: Client,
  org: Books,
  payout: JsonObject,
  extra: JsonObject = {},
) {
  const preview = await previewed(db, org, payout);

  const answer = await sendSettled(
    db,
    org,
    settling(org, payout, preview, extra),
  );

  if (!("outcome" in answer) || answer.outcome !== "applied") {
    throw new Error("Expected the payout to be booked");
  }

  await settle(db);

  return readText(answer.release_id);
}

export async function stepOf(
  db: Client,
  org: Books,
  payout: string,
  event = "payout_left",
) {
  const step = listOf((await payoutReview(db, org)).payouts).find(
    ({ payout_id: id, event: happened }) => id === payout && happened === event,
  );

  if (!step) {
    throw new Error(`Expected ${event} of ${payout} to wait`);
  }

  return {
    fact: readText(step.fact_id),
    reason: step.reason,
    by_hand: step.by_hand,
  };
}

export async function readAgain(db: Client, org: Books, payout: string) {
  await role(db, null);
  await db.query(
    `UPDATE private.settlement_member_lists SET ask_after = NULL
      WHERE tenant_id = $1 AND payout_id = $2`,
    [org.tenant, payout],
  );
}

export const UNKNOWN = 2000;

export async function withUnknownMoney(db: Client, books: PayoutBooks) {
  const { org, water, operating } = books;

  const gift = await giftOn(db, org, GIVEN, [
    { amount: 6000, fund: water },
    { amount: 4000, fund: operating },
  ]);

  const processor = processorFor(db, org);
  const paid = paidOn(LEFT, ARRIVED, 9700 + UNKNOWN);
  const stray = chargeOn(GIVEN, UNKNOWN, 0, {}, 1);
  await processor.pays(paid, [chargeOf(gift, GIVEN, 10_000, 300), stray]);
  await bookedMovements(db, org);
  const { fact } = await stepOf(db, org, paid.id);

  const shares = {
    [water]: 6000,
    [operating]: 3700,
    [books.meals]: UNKNOWN,
  } satisfies Shares;

  return { gift, paid, stray, processor, fact, shares };
}
