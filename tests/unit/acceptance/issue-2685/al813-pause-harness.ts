import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import {
  DonorCommitment,
  MissionarySupportLine,
  RecurringPausePreview,
  StaffCommitment,
} from "../../../../packages/api/src/donate/recurring-contract";
import type {
  RecurringCollectionPause,
  RecurringProviderAnswer,
} from "../../../../packages/api/src/donate/recurring-contract";
import { staffCommitmentsArgs } from "../../../../packages/api/src/admin/recurring/service";
import { supportArgs } from "../../../../packages/api/src/missionary-portal/recurring-support";
import {
  readInteger,
  readRow,
  readRowId,
  readText,
} from "../issue-2681/postgres-result";
import {
  asCaller,
  attempt,
  claimEvent,
  outcomeOf,
  requiredFixture,
  role,
  staff,
  storeEvent,
} from "../issue-2681/wp8a-rest1-harness";
import {
  claim,
  dayFrom,
  donorPage,
  makeDue,
  monthAfter,
  report,
  rowsOf,
  skippableGift,
} from "./al813-skip-harness";
import type { Caller, Gift } from "./al813-skip-harness";

export const HELD = { behavior: "void", resumesAt: null } as const;

export const PAUSE_SQL =
  "SELECT public.pause_recurring_gift($1,$2,$3,$4,$5,$6) AS r";

export const RESUME_SQL =
  "SELECT public.resume_recurring_gift($1,$2,$3,$4,$5) AS r";

type Command = { revision?: number; key?: string; who?: Caller };

export type PauseInput = Command & {
  resumesOn?: string | null;
  startsOn?: string;
};

export type ResumeInput = Command & { endsOn?: string };

export async function giftDueIn(db: Client, days: number) {
  return await skippableGift(db, {
    anchorDay: Number(dayFrom(days).slice(8)),
  });
}

export async function revisionOf(db: Client, gift: Gift) {
  const [row] = await rowsOf(
    db,
    "SELECT commitment_revision AS revision FROM public.recurring_groups WHERE id=$1",
    [gift.group],
  );

  return readInteger(readRow(row).revision);
}

export async function preview(
  db: Client,
  gift: Gift,
  action: "pause" | "resume",
  resumesOn: string | null = null,
  who = gift.donor,
) {
  const answer = await asCaller(
    db,
    who,
    "SELECT public.preview_recurring_pause($1,$2,$3,$4) AS r",
    [who.tenant, gift.group, action, resumesOn],
  );

  if (!answer.ok) {
    return answer;
  }

  return RecurringPausePreview.parse(requiredFixture(answer.rows[0]).r);
}

export async function plan(
  db: Client,
  gift: Gift,
  action: "pause" | "resume",
  resumesOn: string | null = null,
) {
  return RecurringPausePreview.parse(
    await preview(db, gift, action, resumesOn),
  );
}

export async function pause(db: Client, gift: Gift, input: PauseInput = {}) {
  const who = input.who ?? gift.donor;
  const resumesOn = input.resumesOn ?? null;

  const startsOn =
    input.startsOn ?? (await plan(db, gift, "pause", resumesOn)).starts_on;

  return await asCaller(db, who, PAUSE_SQL, [
    who.tenant,
    gift.group,
    startsOn,
    resumesOn,
    input.revision ?? (await revisionOf(db, gift)),
    input.key ?? randomUUID(),
  ]);
}

export async function resume(db: Client, gift: Gift, input: ResumeInput = {}) {
  const who = input.who ?? gift.donor;
  const endsOn = input.endsOn ?? (await plan(db, gift, "resume")).ends_on;

  return await asCaller(db, who, RESUME_SQL, [
    who.tenant,
    gift.group,
    endsOn,
    input.revision ?? (await revisionOf(db, gift)),
    input.key ?? randomUUID(),
  ]);
}

export async function pauseOp(db: Client, gift: Gift, input: PauseInput = {}) {
  return readText(outcomeOf(await pause(db, gift, input)).op_id);
}

export async function resumeOp(
  db: Client,
  gift: Gift,
  input: ResumeInput = {},
) {
  return readText(outcomeOf(await resume(db, gift, input)).op_id);
}

export function shown(
  gift: Gift,
  pauseCollection: RecurringCollectionPause,
): RecurringProviderAnswer {
  return {
    result: "succeeded",
    providerObjectId: gift.sub,
    status: "active",
    pauseCollection,
  };
}

export async function answerHold(
  db: Client,
  gift: Gift,
  op: string,
  answer: RecurringProviderAnswer | RecurringCollectionPause,
) {
  const claimed = await claim(db, op);

  return await report(
    db,
    op,
    readInteger(claimed.attempt),
    answer !== null && "result" in answer ? answer : shown(gift, answer),
  );
}

export async function pausedGift(
  db: Client,
  options: { dueIn?: number; resumesOn?: string | null } = {},
) {
  const gift = await giftDueIn(db, options.dueIn ?? 10);
  const op = await pauseOp(db, gift, { resumesOn: options.resumesOn });
  await answerHold(db, gift, op, HELD);

  return { gift, op };
}

export async function donorView(db: Client, gift: Gift) {
  const [first] = DonorCommitment.array().parse(await donorPage(db, gift));

  if (!first || first.unverified) {
    throw new Error("The donor has no verified monthly gift.");
  }

  return first;
}

export async function look(db: Client, op: string) {
  await makeDue(db, op);

  return await claim(db, op);
}

export async function dueOps(db: Client) {
  await role(db, null);
  await role(db, "service_role");

  const answer = await attempt(
    db,
    "SELECT id, detail->>'request_kind' AS kind FROM public.recurring_due_work(1000) WHERE kind='recurring_op'",
    [],
  );

  await role(db, null);

  return answer.rows;
}

export async function holdOps(db: Client, gift: Gift) {
  return await rowsOf(
    db,
    `SELECT id, request_kind AS kind, status, last_error AS error
       FROM public.recurring_provider_ops
      WHERE cohort_id=$1 AND request_kind IN ('skip_occurrence','pause_collection','resume_collection','check_collection')
      ORDER BY cohort_seq`,
    [gift.cohort],
  );
}

export async function lastOp(db: Client, gift: Gift, kind: string) {
  const ops = (await holdOps(db, gift)).filter(
    (row) => readRow(row).kind === kind,
  );

  return readRowId(ops.at(-1));
}

export async function pauseEvents(db: Client, gift: Gift) {
  return await rowsOf(
    db,
    `SELECT kind, starts_on::text, resumes_on::text, ended_on::text, by_kind, op_id
       FROM public.recurring_pause_events WHERE cohort_id=$1 ORDER BY event_num`,
    [gift.cohort],
  );
}

export async function tasksOf(db: Client, gift: Gift) {
  const rows = await rowsOf(
    db,
    `SELECT issue_type FROM public.mission_control_tasks
      WHERE tenant_id=$1 AND issue_type LIKE 'recurring%' ORDER BY created_at, id`,
    [gift.side.tenant],
  );

  return rows.map((row) => readRow(row).issue_type);
}

export async function reschedule(
  db: Client,
  gift: Gift,
  change: { anchorDay?: number; finalDate?: string; days?: number },
) {
  await rowsOf(
    db,
    `INSERT INTO public.recurring_schedule_epochs
      (tenant_id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date,final_date)
     SELECT tenant_id,cohort_id,epoch_num+1,cadence,giving_tz,anchor_date-$3::integer,
            COALESCE($2::integer,anchor_day),effective_date-$3::integer,COALESCE($4::date,final_date)
       FROM public.recurring_schedule_epochs WHERE cohort_id=$1 ORDER BY epoch_num DESC LIMIT 1`,
    [
      gift.cohort,
      change.anchorDay ?? null,
      change.days ?? 0,
      change.finalDate ?? null,
    ],
  );
}

export async function daysPass(db: Client, gift: Gift, days: number) {
  const due = new Date(Date.parse(gift.next) - days * 86_400_000)
    .toISOString()
    .slice(0, 10);

  const anchorDay = Number(due.slice(8));

  await rowsOf(
    db,
    `WITH open AS (
       SELECT o.*, (SELECT max(n.event_num) FROM public.recurring_pause_events n WHERE n.cohort_id=$1) AS last
         FROM public.recurring_pause_events o
        WHERE o.cohort_id=$1 AND o.kind='opened'
          AND NOT EXISTS (SELECT FROM public.recurring_pause_events x WHERE x.pred_id=o.id AND x.kind<>'opened')
     ), closed AS (
       INSERT INTO public.recurring_pause_events(tenant_id,group_id,cohort_id,event_num,kind,pred_id,by_kind)
       SELECT tenant_id,group_id,cohort_id,last+1,'superseded',id,'system' FROM open
     )
     INSERT INTO public.recurring_pause_events
       (tenant_id,group_id,cohort_id,event_num,kind,pred_id,starts_on,resumes_on,by_kind,op_id,created_at)
     SELECT tenant_id,group_id,cohort_id,last+2,'opened',id,starts_on-$2::integer,
            CASE WHEN resumes_on=$3::date THEN $4::date ELSE resumes_on-$2::integer END,
            'system',op_id,created_at-make_interval(days=>$2::integer) FROM open`,
    [gift.cohort, days, gift.following, monthAfter(due, anchorDay)],
  );
  await rowsOf(
    db,
    `UPDATE public.recurring_provider_ops
        SET created_at=created_at-make_interval(days=>$2::integer),
            updated_at=updated_at-make_interval(days=>$2::integer),
            sent_at=sent_at-make_interval(days=>$2::integer),
            next_at=next_at-make_interval(days=>$2::integer),
            send_deadline=send_deadline-make_interval(days=>$2::integer),
            lease_at=lease_at-make_interval(days=>$2::integer),
            req_params=req_params
              || CASE WHEN req_params->>'first_date' IS NULL THEN '{}'::jsonb
                 ELSE jsonb_build_object('first_date',((req_params->>'first_date')::date-$2::integer)::text) END
              || CASE WHEN request_kind<>'skip_occurrence' THEN '{}'::jsonb
                 ELSE jsonb_build_object('change',jsonb_build_object('date',((req_params#>>'{change,date}')::date-$2::integer)::text)) END
      WHERE cohort_id=$1`,
    [gift.cohort, days],
  );
  await rowsOf(
    db,
    `UPDATE public.recurring_occurrences
        SET scheduled_date=scheduled_date-$2::integer,
            period_start=period_start-make_interval(days=>$2::integer),
            period_end=period_end-make_interval(days=>$2::integer)
      WHERE cohort_id=$1`,
    [gift.cohort, days],
  );
  await rowsOf(
    db,
    `UPDATE public.recurring_invoices
        SET period_start=period_start-make_interval(days=>$2::integer),
            period_end=period_end-make_interval(days=>$2::integer)
      WHERE group_id=$1`,
    [gift.group, days],
  );
  await rowsOf(
    db,
    `UPDATE public.recurring_execution_legs
        SET pause_seen_at=pause_seen_at-make_interval(days=>$2::integer),
            last_event_at=last_event_at-make_interval(days=>$2::integer)
      WHERE cohort_id=$1`,
    [gift.cohort, days],
  );

  await reschedule(db, gift, { anchorDay, days });

  return due;
}

type SubscriptionEventOptions = {
  at?: number;
  status?: string;
  type?: string;
};

export async function prepareSubscriptionEvent(
  db: Client,
  gift: Gift,
  pauseCollection: JsonObject | null,
  options: SubscriptionEventOptions = {},
) {
  const created = options.at ?? Math.floor(Date.now() / 1000) + 5;

  const stored = await storeEvent(db, gift.side, {
    type: options.type ?? "customer.subscription.updated",
    created,
    payload: (event) => ({
      ...event,
      data: {
        object: {
          id: gift.sub,
          object: "subscription",
          status: options.status ?? "active",
          pause_collection: pauseCollection,
        },
      },
    }),
  });

  const claimed = await claimEvent(db, stored.id);

  return async (client: Client) => {
    await role(client, null);
    await role(client, "service_role");

    const answer = await attempt(
      client,
      "SELECT public.apply_subscription_state(p_event => $1::uuid, p_attempt => $2::integer) AS r",
      [stored.id, readInteger(claimed.attempt)],
    );

    await role(client, null);

    return outcomeOf(answer);
  };
}

export async function subscriptionEvent(
  db: Client,
  gift: Gift,
  pauseCollection: JsonObject | null,
  options: SubscriptionEventOptions = {},
) {
  return await (
    await prepareSubscriptionEvent(db, gift, pauseCollection, options)
  )(db);
}

export async function staffView(db: Client, gift: Gift) {
  const who = await staff(db, gift.side, "finance");
  const args = staffCommitmentsArgs(who.tenant, {});

  const answer = await asCaller(
    db,
    who,
    "SELECT public.staff_recurring_commitments($1,$2,$3,$4) AS r",
    [args.p_tenant, args.p_donor, args.p_status, args.p_limit],
  );

  return requiredFixture(StaffCommitment.array().parse(answer.rows[0]?.r)[0]);
}

export async function missionaryView(db: Client, gift: Gift) {
  const args = supportArgs(gift.side.tenant, null);

  const answer = await asCaller(
    db,
    gift.missionary,
    "SELECT public.missionary_recurring_support($1,$2,$3) AS r",
    [args.p_tenant, args.p_donor_ids, args.p_limit],
  );

  return requiredFixture(
    MissionarySupportLine.array().parse(answer.rows[0]?.r)[0],
  );
}

export async function behindAGift(db: Client, gift: Gift) {
  const [row] = await rowsOf(
    db,
    "SELECT donation_id FROM public.recurring_invoices WHERE group_id=$1 AND donation_id IS NOT NULL LIMIT 1",
    [gift.group],
  );

  const answer = await asCaller(
    db,
    await staff(db, gift.side, "finance"),
    "SELECT public.staff_gift_commitment($1) AS r",
    [readRow(row).donation_id],
  );

  return readRow(outcomeOf(answer).commitment);
}
