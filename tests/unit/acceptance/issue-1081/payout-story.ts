import { randomUUID } from "node:crypto";
import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { z } from "zod";

import {
  component,
  nowSeconds,
  payout,
  DAY,
} from "../issue-1080/settlement-kit";
import type { ComponentFacts, PayoutFacts } from "../issue-1080/settlement-kit";
import { deferredFixtures } from "../issue-2681/wp8c2-deferred-harness";
import {
  asCaller,
  existingDonor,
  giftIntake,
  giftOf,
  outcomeOf,
  pay,
  role,
  staff,
  uniqueEmail,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Line, Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import { readStagedGift } from "../issue-2681/postgres-result";

const object = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

export async function fundNamed(db: Client, side: Side, name: string) {
  await role(db, null);
  const id = randomUUID();
  await db.query(
    `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, public_visibility)
     VALUES ($1, $2, $3, $4, 'direct_link_only')`,
    [id, side.tenant, side.entity, name],
  );

  return id;
}

export async function givingFor(db: Client, side: Side) {
  const deferred = deferredFixtures(db);
  const admin = await staff(db, side, "admin");
  await db.query(
    "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
    [side.entity],
  );
  outcomeOf(
    await asCaller(
      db,
      admin,
      "SELECT public.set_auto_posting_enabled($1, true, 'Post clean gifts') AS r",
      [side.tenant],
    ),
  );

  async function cardGift(lines: Line[], posted = true) {
    const email = uniqueEmail();
    await existingDonor(db, side, { name: "Sample Giver", email });

    const intake = await giftIntake(db, side, {
      lines,
      contact: { email, first: "Sample", last: "Giver" },
    });

    const { pi } = await pay(db, intake);

    if (posted) {
      const answer = await deferred.post(
        readStagedGift(await giftOf(db, intake.donationId)).id,
      );

      if (answer.outcome !== "posted") {
        throw new Error(`The gift was not posted: ${JSON.stringify(answer)}`);
      }
    }

    return pi;
  }

  async function reversal(
    kind: "refund" | "dispute",
    pi: string,
    amount: number,
    status: string,
    objectId = object(kind === "refund" ? "re" : "dp"),
  ) {
    await deferred.drain(
      await deferred.defer(side, pi, kind, { amount, status, objectId }),
    );

    return objectId;
  }

  return {
    cardGift,
    refund: (pi: string, amount: number, status = "succeeded", id?: string) =>
      reversal("refund", pi, amount, status, id),
    dispute: (pi: string, amount: number, status = "lost", id?: string) =>
      reversal("dispute", pi, amount, status, id),
  };
}

export async function copiesOfGift(db: Client, pi: string, copies: number) {
  await role(db, null);
  await db.query("SET LOCAL session_replication_role = 'replica'");
  await db.query(
    `CREATE TEMP TABLE copied ON COMMIT DROP AS
       SELECT n, gen_random_uuid() AS donation, gen_random_uuid() AS gift
         FROM generate_series(1, $1::int) AS n`,
    [copies],
  );
  await db.query(
    `INSERT INTO public.donations SELECT x.*
       FROM public.donations AS d, pg_temp.copied AS c,
            jsonb_populate_record(d, jsonb_build_object('id', c.donation,
              'stripe_payment_intent_id', $1 || c.n)) AS x
      WHERE d.stripe_payment_intent_id = $1`,
    [pi],
  );
  await db.query(
    `INSERT INTO public.posted_gifts SELECT x.*
       FROM public.donations AS d JOIN public.posted_gifts AS g ON g.donation_id = d.id,
            pg_temp.copied AS c,
            jsonb_populate_record(g, jsonb_build_object('id', c.gift, 'donation_id', c.donation,
              'staged_gift_id', gen_random_uuid(), 'source_occurrence_key', c.gift)) AS x
      WHERE d.stripe_payment_intent_id = $1`,
    [pi],
  );
  await db.query(
    `INSERT INTO public.posted_gift_lines SELECT x.*
       FROM public.donations AS d JOIN public.posted_gifts AS g ON g.donation_id = d.id
       JOIN public.posted_gift_lines AS l ON l.posted_gift_id = g.id,
            pg_temp.copied AS c,
            jsonb_populate_record(l, jsonb_build_object('id', gen_random_uuid(),
              'posted_gift_id', c.gift)) AS x
      WHERE d.stripe_payment_intent_id = $1`,
    [pi],
  );
  await db.query("SET LOCAL session_replication_role = 'origin'");
  await db.query(
    "ANALYZE public.donations, public.posted_gifts, public.posted_gift_lines",
  );
}

const at = (daysAgo: number, place = 0) =>
  nowSeconds() - daysAgo * DAY - place * 60;

export const charge = (
  pi: string,
  amount: number,
  fee: number,
  created: number,
) => component({ payment_intent: pi, amount, fee, created });

export const refunded = (
  refundId: string,
  pi: string,
  amount: number,
  created: number,
) =>
  component({
    amount: -amount,
    fee: 0,
    type: "refund",
    reporting_category: "refund",
    source_id: refundId,
    source_kind: "refund",
    payment_intent: pi,
    created,
  });

export const disputed = (
  disputeId: string,
  pi: string,
  amount: number,
  fee: number,
  created: number,
) =>
  component({
    amount: -amount,
    fee,
    type: "adjustment",
    reporting_category: "dispute",
    source_id: disputeId,
    source_kind: "dispute",
    payment_intent: pi,
    created,
  });

export const ownFee = (amount: number, created: number) =>
  component({
    amount: -amount,
    fee: 0,
    type: "stripe_fee",
    reporting_category: "fee",
    source_id: null,
    source_kind: null,
    source_livemode: null,
    payment_intent: null,
    created,
  });

export const debitOf = (paid: PayoutFacts, net = -paid.amount) =>
  component({
    id: paid.balance_transaction ?? object("txn"),
    amount: net,
    fee: 0,
    type: "payout",
    reporting_category: "payout",
    source_id: paid.id,
    source_kind: "payout",
    payment_intent: null,
    created: paid.created,
    available_on: paid.arrival_date,
  });

export async function twoPayouts(db: Client, side: Side) {
  const giving = await givingFor(db, side);
  const water = await fundNamed(db, side, "Clean water");
  const meals = await fundNamed(db, side, "School meals");
  const teachers = await fundNamed(db, side, "Teacher training");

  const gift1 = await giving.cardGift([
    { amount: 6000, fund: water },
    { amount: 4000, fund: meals },
  ]);

  const gift2 = await giving.cardGift([{ amount: 5000, fund: teachers }]);
  const gift3 = await giving.cardGift([{ amount: 4000, fund: meals }]);
  const gift4 = await giving.cardGift([{ amount: 2500, fund: water }]);

  const gift5 = await giving.cardGift([
    { amount: 5501, fund: teachers },
    { amount: 2499, fund: water },
  ]);

  const refund = await giving.refund(gift1, 1000);
  const dispute = await giving.dispute(gift4, 2500);

  const first = {
    paid: payout({ amount: 16_702, created: at(12), arrival_date: at(10) }),
    members: [
      charge(gift1, 10_000, 320, at(15)),
      charge(gift2, 5000, 175, at(15, 1)),
      charge(gift4, 2500, 103, at(15, 2)),
      ownFee(200, at(15, 3)),
    ],
  };

  const second = {
    paid: payout({ amount: 6592, created: at(5), arrival_date: at(3) }),
    members: [
      charge(gift3, 4000, 146, at(8)),
      charge(gift5, 8000, 262, at(8, 1)),
      refunded(refund, gift1, 1000, at(8, 2)),
      disputed(dispute, gift4, 2500, 1500, at(8, 3)),
    ],
  };

  return { giving, funds: { water, meals, teachers }, first, second };
}

type Told = { paid: PayoutFacts; members: ComponentFacts[] };

export const providerOf = (...told: Told[]) => ({
  components: told.flatMap(({ paid, members }) => [debitOf(paid), ...members]),
  payouts: told.map(({ paid }) => paid),
  members: Object.fromEntries(
    told.map(({ paid, members }): [string, ComponentFacts[]] => [
      paid.id,
      [debitOf(paid), ...members],
    ]),
  ),
});

const fundShare = z.object({
  fund_id: z.string().nullable(),
  name: z.string().nullable(),
  gifts_minor: z.number(),
  refunds_minor: z.number(),
  disputes_minor: z.number(),
  total_minor: z.number(),
});

const transaction = z.object({
  transaction_id: z.string(),
  class: z.string().nullable(),
  amount_minor: z.number(),
  fee_minor: z.number(),
  net_minor: z.number(),
  contribution_id: z.string().nullable(),
  reason: z.string().nullable(),
  parts: z.array(
    z.object({
      fund_id: z.string().nullable(),
      name: z.string().nullable(),
      amount_minor: z.number(),
    }),
  ),
});

const payoutEntry = z.object({
  payout_id: z.string(),
  amount_minor: z.number(),
  currency: z.string(),
  status: z.string(),
  state: z.string(),
  problems: z.array(z.string()),
  difference_minor: z.number().nullable(),
  transaction_count: z.number().nullable(),
  unread_class: z.string().nullable(),
  unread_since: z.string().nullable(),
  bank_difference_minor: z.number().nullable(),
});

const bankLine = z.object({
  bank_date: z.string(),
  amount_minor: z.number(),
  difference_minor: z.number(),
});

const composition = z.object({
  funds: z.array(fundShare),
  unattributed: z.array(
    z.object({
      reason: z.string(),
      count: z.number(),
      amount_minor: z.number(),
    }),
  ),
  transaction_fees_minor: z.number(),
  own_fees_minor: z.number(),
  other_currency_count: z.number(),
  other: z.array(
    z.object({
      class: z.string().nullable(),
      count: z.number(),
      amount_minor: z.number(),
    }),
  ),
  transactions: z.array(transaction),
  next_after: z.string().nullable(),
});

const payoutAnswer = z.object({
  outcome: z.string(),
  payout: payoutEntry.optional(),
  composition: composition.nullish(),
  bank_lines: z.array(bankLine).optional(),
});

const payoutsAnswer = z.object({
  outcome: z.string(),
  payouts: z.array(payoutEntry).default([]),
  has_more: z.boolean().default(false),
  readings: z.array(z.unknown()).default([]),
});

export const READ_PAYOUT = "SELECT public.read_payout($1, $2, $3, $4, $5) AS r";

export const READ_PAYOUTS =
  "SELECT public.read_payouts($1, $2, $3, $4, $5) AS r";

async function ask(db: Client, who: Staff, sql: string, params: unknown[]) {
  const answer = await asCaller(db, who, sql, params);
  await role(db, null);

  if (!answer.ok) {
    throw new Error(`${answer.code} ${answer.message}`);
  }

  return z
    .object({ r: z.record(z.string(), z.unknown()) })
    .parse(answer.rows[0]).r;
}

export async function askPayout(
  db: Client,
  who: Staff,
  payoutId: string,
  {
    entity = null,
    after = null,
    limit = 100,
  }: { entity?: string | null; after?: string | null; limit?: number } = {},
) {
  return await ask(db, who, READ_PAYOUT, [
    who.tenant,
    entity,
    payoutId,
    after,
    limit,
  ]);
}

export const readPayout = async (...asked: Parameters<typeof askPayout>) =>
  payoutAnswer.parse(await askPayout(...asked));

export async function readPayouts(
  db: Client,
  who: Staff,
  {
    entity = null,
    before = null,
    limit = 50,
  }: {
    entity?: string | null;
    before?: { created: string; id: string } | null;
    limit?: number;
  } = {},
) {
  return payoutsAnswer.parse(
    await ask(db, who, READ_PAYOUTS, [
      who.tenant,
      entity,
      before?.created ?? null,
      before?.id ?? null,
      limit,
    ]),
  );
}

export function shares(told: z.infer<typeof payoutAnswer>) {
  return Object.fromEntries(
    (told.composition?.funds ?? []).map((share): [string, JsonObject] => [
      share.name ?? "Missionary support",
      {
        gifts: share.gifts_minor,
        refunds: share.refunds_minor,
        disputes: share.disputes_minor,
        total: share.total_minor,
      },
    ]),
  );
}

export function wholeOf(told: z.infer<typeof payoutAnswer>) {
  const parts = told.composition;

  if (!parts) {
    throw new Error("The payout has no composition.");
  }

  const sum = (rows: number[]) => rows.reduce((all, one) => all + one, 0);

  return (
    sum(parts.funds.map((share) => share.total_minor)) +
    sum(parts.unattributed.map((row) => row.amount_minor)) +
    sum(parts.other.map((row) => row.amount_minor)) -
    parts.transaction_fees_minor -
    parts.own_fees_minor
  );
}
