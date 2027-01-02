import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import {
  readInteger,
  readRowId,
  readText,
} from "../issue-2681/postgres-result";
import {
  asCaller,
  outcomeOf,
  requiredFixture,
} from "../issue-2681/wp8a-rest1-harness";
import {
  claim,
  invoiceEvent,
  invoiceFor,
  makeDue,
  report,
  rowsOf,
} from "./al813-skip-harness";
import type { Caller, Gift } from "./al813-skip-harness";

export type LineAction = "destination" | "last_date" | "end" | "next_date";

export type Change = {
  line?: string | undefined;
  fund?: string | null;
  missionary?: string | null;
  date?: string | null;
  seen?: string;
  revision?: number;
  key?: string;
  who?: Caller;
};

export const lineOf = (gift: Gift, index: number) =>
  requiredFixture(gift.lines[index]);

export async function change(
  db: Client,
  gift: Gift,
  action: LineAction,
  input: Change = {},
) {
  const who = input.who ?? gift.donor;
  const line = input.line ?? lineOf(gift, 0).id;

  const seen = [
    input.seen ?? gift.next,
    input.revision ?? 1,
    input.key ?? randomUUID(),
  ];

  const date = input.date ?? null;

  const calls = {
    destination: {
      name: "change_recurring_destination",
      args: [line, input.fund ?? null, input.missionary ?? null],
    },
    last_date: { name: "set_recurring_last_date", args: [line, date] },
    end: { name: "end_recurring_line", args: [line] },
    next_date: { name: "change_recurring_next_date", args: [date] },
  };

  const { name, args } = calls[action];
  const params = [who.tenant, gift.group, ...args, ...seen];
  const marks = params.map((_, index) => `$${index + 1}`).join(",");

  return await asCaller(
    db,
    who,
    `SELECT public.${name}(${marks}) AS r`,
    params,
  );
}

export async function changed(
  db: Client,
  gift: Gift,
  action: LineAction,
  input: Change = {},
) {
  return outcomeOf(await change(db, gift, action, input));
}

export async function preview(
  db: Client,
  gift: Gift,
  action: LineAction,
  input: Change = {},
) {
  const who = input.who ?? gift.donor;

  return await asCaller(
    db,
    who,
    "SELECT public.preview_recurring_change($1,$2,$3,$4,$5,$6,$7) AS r",
    [
      who.tenant,
      gift.group,
      action,
      action === "next_date" ? null : (input.line ?? lineOf(gift, 0).id),
      input.fund ?? null,
      input.missionary ?? null,
      input.date ?? null,
    ],
  );
}

export async function fundOf(
  db: Client,
  side: Gift["side"],
  options: { active?: boolean; visibility?: string; name?: string } = {},
) {
  const [row] = await rowsOf(
    db,
    `INSERT INTO public.funds(tenant_id,legal_entity_id,name,is_active,public_visibility)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [
      side.tenant,
      side.entity,
      options.name ?? "Clean Water",
      options.active ?? true,
      options.visibility ?? "listed",
    ],
  );

  return readRowId(row);
}

export async function addLine(
  db: Client,
  gift: Gift,
  cents: number,
  fund: string,
  isFee = false,
) {
  const id = randomUUID();
  const item = `si_${id.slice(0, 8)}`;
  const { tenant, entity } = gift.side;

  await rowsOf(
    db,
    `INSERT INTO public.recurring_lines(tenant_id,id,group_id,legal_entity_id,line_num,fund_id,is_fee_cover,status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'active')`,
    [tenant, id, gift.group, entity, gift.lines.length + 1, fund, isFee],
  );
  await rowsOf(
    db,
    `INSERT INTO public.recurring_line_terms(tenant_id,group_id,line_id,term_rev,version_num,fund_id,is_fee_cover,amount_cents,effective_date,by_kind)
     VALUES ($1,$2,$3,1,1,$4,$5,$6,(now() at time zone 'UTC')::date-40,'intake')`,
    [tenant, gift.group, id, fund, isFee, cents],
  );
  await rowsOf(
    db,
    `INSERT INTO public.recurring_item_bindings(tenant_id,leg_id,line_id,item_id,active_cents,is_current)
     VALUES ($1,$2,$3,$4,$5,true)`,
    [tenant, gift.leg, id, item, cents],
  );

  const line = { id, item, cents };
  gift.lines.push(line);

  return line;
}

export async function addFeeLine(db: Client, gift: Gift, cents: number) {
  const { tenant, entity } = gift.side;

  const [fund] = await rowsOf(
    db,
    "INSERT INTO public.funds(tenant_id,legal_entity_id,name,system_purpose) VALUES ($1,$2,'Fee cover','fee_cover') RETURNING id",
    [tenant, entity],
  );

  await rowsOf(
    db,
    "UPDATE public.recurring_groups SET cover_fees=true WHERE id=$1",
    [gift.group],
  );

  return await addLine(db, gift, cents, readRowId(fund), true);
}

export async function pay(
  db: Client,
  gift: Gift,
  date: string,
  lines = gift.lines,
) {
  const invoice = invoiceFor(gift, date, undefined, lines);

  return await invoiceEvent(db, gift, "paid", invoice);
}

export async function terms(db: Client, line: string) {
  return await rowsOf(
    db,
    `SELECT term_rev, version_num, fund_id, missionary_id, amount_cents::integer AS cents,
            effective_date::text AS effective, last_date::text AS last
       FROM public.recurring_line_terms WHERE line_id=$1 ORDER BY version_num`,
    [line],
  );
}

export async function epochs(db: Client, gift: Gift) {
  return await rowsOf(
    db,
    `SELECT epoch_num, anchor_date::text AS anchor, anchor_day, effective_date::text AS effective, final_date::text AS final
       FROM public.recurring_schedule_epochs WHERE cohort_id=$1 ORDER BY epoch_num`,
    [gift.cohort],
  );
}

export async function opsOf(db: Client, gift: Gift) {
  return await rowsOf(
    db,
    `SELECT id, request_kind, status, last_error, unknown_out, next_at > now() AS waits
       FROM public.recurring_provider_ops WHERE cohort_id=$1 ORDER BY cohort_seq`,
    [gift.cohort],
  );
}

export async function lastDatesPass(db: Client, gift: Gift) {
  await rowsOf(
    db,
    `INSERT INTO public.recurring_line_terms
       (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,last_date,by_kind,by_user_id)
     SELECT DISTINCT ON (line_id) tenant_id,group_id,line_id,term_rev+100,version_num+1,fund_id,missionary_id,is_fee_cover,amount_cents,
            effective_date,(now() at time zone 'UTC')::date-1,by_kind,by_user_id
       FROM public.recurring_line_terms WHERE group_id=$1 AND last_date IS NOT NULL
      ORDER BY line_id, version_num DESC`,
    [gift.group],
  );
  await rowsOf(
    db,
    `INSERT INTO public.recurring_schedule_epochs
       (tenant_id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date,final_date)
     SELECT tenant_id,cohort_id,epoch_num+1,cadence,giving_tz,anchor_date,anchor_day,
            (now() at time zone 'UTC')::date-1,(now() at time zone 'UTC')::date-1
       FROM public.recurring_schedule_epochs WHERE cohort_id=$1 ORDER BY epoch_num DESC LIMIT 1`,
    [gift.cohort],
  );
}

export async function send(
  db: Client,
  op: string,
  answer: Parameters<typeof report>[3],
) {
  await makeDue(db, op);
  const claimed = await claim(db, op);

  return {
    claimed,
    reported: await report(db, op, readInteger(claimed.attempt), answer),
  };
}

export const opId = (answer: { op_id?: unknown }) => readText(answer.op_id);
