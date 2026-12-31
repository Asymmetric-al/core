import { expect } from "vitest";
import type pg from "pg";

import { asCaller, giftOf } from "../issue-2681/wp8a-rest2a-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
} from "../issue-2681/postgres-result";
import { reference, settleKit } from "./settle-message-harness";
import type { MessageGift, Staff } from "./settle-message-harness";

export const STEPS_MIGRATION =
  "20270357366767_al3702_dispute_above_balance.sql";

const STEPS = `select s.step, s.kind, s.amount_cents::int amount, s.gift_cents::int gift,
    case when s.line_shares is null then null else coalesce((
      select jsonb_agg((s.line_shares->>l.id::text)::int order by l.line_number)
        from public.posted_gift_lines l
       where l.tenant_id=s.tenant_id and s.line_shares ? l.id::text), '[]') end lines
  from private.gift_dispute_steps s
  join public.gift_disputes d on d.tenant_id=s.tenant_id and d.id=s.gift_dispute_id
 where d.tenant_id=$1 and d.dispute_id=$2 order by s.step`;

export function disputeKit(db: pg.Client) {
  const kit = settleKit(db);

  const rows = async (sql: string, args: unknown[]) =>
    readRows((await db.query(sql, args)).rows);

  const dispute = async (f: MessageGift, id: string) =>
    readRow(
      (
        await db.query(
          `select status, amount_cents::int amount, gift_cents::int gift, reserved_cents::int reserved, loss_posted
             from public.gift_disputes where tenant_id=$1 and dispute_id=$2`,
          [f.A.tenant, id],
        )
      ).rows[0],
    );

  const steps = (f: MessageGift, id: string) => rows(STEPS, [f.A.tenant, id]);

  const left = async (f: MessageGift) =>
    (
      await rows(
        `select (l.amount+coalesce((select sum(e.amount_delta_cents) from public.posted_gift_entries e
            where e.tenant_id=l.tenant_id and e.posted_gift_line_id=l.id),0))::int cents
           from public.posted_gift_lines l join public.posted_gifts g on g.tenant_id=l.tenant_id and g.id=l.posted_gift_id
          where g.tenant_id=$1 and g.donation_id=$2 order by l.line_number`,
        [f.A.tenant, f.id],
      )
    ).map((row) => readInteger(row.cents));

  const entries = (f: MessageGift, id: string) =>
    rows(
      `select e.entry_kind kind, array_agg(e.amount_delta_cents::int order by l.line_number) cents
         from public.posted_gift_entries e
         join public.posted_gift_lines l on l.tenant_id=e.tenant_id and l.id=e.posted_gift_line_id
        where e.tenant_id=$1 and split_part(e.source_key,'/',1)=$2 group by e.entry_kind order by e.entry_kind`,
      [f.A.tenant, id],
    );

  const receipts = (f: MessageGift) =>
    rows(
      `select r.fact_reason reason, r.total_amount_cents::int total from public.gift_receipt_facts r
         join public.posted_gifts g on g.tenant_id=r.tenant_id and g.id=r.posted_gift_id
        where g.tenant_id=$1 and g.donation_id=$2 order by r.facts_version`,
      [f.A.tenant, f.id],
    );

  const available = async (f: MessageGift) =>
    readInteger(
      readRow(
        (
          await db.query(
            "select set_config('app.current_tenant_id',$1,true), private.available_dispute_cents($1::uuid,$2,null,null,null)::int cents",
            [f.A.tenant, f.id],
          )
        ).rows[0],
      ).cents,
    );

  const checked = () =>
    db.query(
      "set constraints private.gift_dispute_steps_complete immediate; set constraints private.gift_dispute_steps_complete deferred",
    );

  const tell = async (
    f: MessageGift,
    id: string,
    status: string,
    amount: number,
    created?: number,
  ) => {
    const answer = await kit.dispute(f, { id, status, amount }, created);

    await checked();

    return answer;
  };

  async function refundLines(f: MessageGift, amounts: number[]) {
    const id = reference("re");
    const amount = amounts.reduce((sum, cents) => sum + cents, 0);

    if (amount === 0) {
      return id;
    }

    await kit.refund(f, { id, status: "pending", amount });
    await db.query(
      `update private.gift_refunds r set named_lines=(
         select jsonb_object_agg(l.id,n.cents) from public.posted_gift_lines l
           join public.posted_gifts g on g.tenant_id=l.tenant_id and g.id=l.posted_gift_id
           join unnest($2::bigint[]) with ordinality n(cents,line) on n.line=l.line_number
          where g.donation_id=r.donation_id and n.cents>0) where r.refund_id=$1`,
      [id, amounts],
    );
    expect(
      (await kit.refund(f, { id, status: "succeeded", amount })).outcome,
    ).toBe("applied");

    return id;
  }

  const postedGift = async (f: MessageGift) =>
    readRowId(
      (
        await db.query(
          "select id from public.posted_gifts where tenant_id=$1 and donation_id=$2",
          [f.A.tenant, f.id],
        )
      ).rows[0],
    );

  const correct = async (
    f: MessageGift & { finance: Staff },
    cents: number,
    c: pg.Client = db,
  ) => {
    const gift = await postedGift(f);

    const revision = readInteger(
      readRow(
        (
          await db.query(
            "select revision::int n from private.posted_gift_revision_state where tenant_id=$1 and posted_gift_id=$2",
            [f.A.tenant, gift],
          )
        ).rows[0],
      ).n,
    );

    return await asCaller(
      c,
      f.finance,
      "select public.correct_posted_gift($1,$2,gen_random_uuid(),'amount_correction',$3,'The donor gave another amount',true) r",
      [gift, revision, { amountCents: cents }],
    );
  };

  const allowPosting = (f: MessageGift & { admin: Staff }) =>
    asCaller(
      db,
      f.admin,
      "select public.set_auto_posting_enabled($1,true,'Post eligible gifts') r",
      [f.A.tenant],
    );

  const stage = async (f: MessageGift) =>
    readStagedGift(await giftOf(db, f.id));

  return {
    ...kit,
    disputeRow: dispute,
    steps,
    left,
    entries,
    receipts,
    available,
    checked,
    tell,
    refundLines,
    postedGift,
    correct,
    allowPosting,
    stage,
  };
}
