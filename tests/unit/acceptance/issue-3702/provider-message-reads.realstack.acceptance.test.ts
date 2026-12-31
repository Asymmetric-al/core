import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  asCaller,
  endClean,
  IN_MIGRATE_JOB,
  inTx,
  paymentIntent,
  replica,
  role,
  storeEvent,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRow, readRows } from "../issue-2681/postgres-result";
import { answerOf, reference, settleKit } from "./settle-message-harness";
import type { MessageGift } from "./settle-message-harness";

const OTHER_MESSAGES = Number(process.env.PROVIDER_MESSAGES ?? 20_000);

const OPEN_WORK = Number(process.env.PROVIDER_OPEN_WORK ?? 12);

const MOST_ROWS = 4000;

const MANY_TASKS = 400;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the work on one provider message beside many others",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = settleKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    async function others(f: MessageGift) {
      await replica(
        db,
        `insert into public.stripe_connect_events(id,tenant_id,stripe_event_id,event_type,livemode,provider_account_id,event_created_at,payload_sha256,raw_payload,received_at,processing_status,processed_at,processing_outcome)
         select gen_random_uuid(),$1,'evt_other'||n,type,false,$2,clock_timestamp(),repeat('0',64),
           jsonb_build_object('id','evt_other'||n,'type',type,'account',$2::text,'livemode',false,'data',jsonb_build_object('object',jsonb_build_object(
             'object',split_part(type,'.',1),'id','other_'||n,'payment_intent','pi_other'||n,'currency','usd','amount_refunded',9000))),
           clock_timestamp(),'processed',clock_timestamp(),
           case when type='invoice.paid' then jsonb_build_object('outcome','not_recurring','invoice_id','in_other'||n) else '{"outcome":"applied"}' end
         from (select n,(array['payment_intent.succeeded','payment_intent.succeeded','payment_intent.succeeded','payment_intent.succeeded',
           'invoice.paid','refund.updated','charge.refunded','charge.dispute.closed'])[1+n%8] type from generate_series(1,$3::int) n) made returning id`,
        [f.A.tenant, f.A.account, OTHER_MESSAGES],
      );
    }

    async function crowded(
      options: { post?: boolean; refunded?: boolean } = {},
    ) {
      const f = await kit.gift(options);

      for (let n = 0; n < OPEN_WORK; n += 1) {
        await kit.dispute({ A: f.A, pi: paymentIntent() });

        const payment = await storeEvent(db, f.A, {
          pi: paymentIntent(),
          amount: 5000,
        });

        await kit.takePayment(payment.id);

        if (n % 2 === 0) {
          await db.query(
            "update public.stripe_connect_events set raw_payload=jsonb_set(raw_payload,'{data,object,payment_details}',jsonb_build_object('order_reference','in_unknown'||$2::int)) where id=$1",
            [payment.id, n],
          );
        }
      }

      if (options.refunded !== false) {
        await kit.refund(f, { amount: 500 });
      }

      await others(f);
      await db.query("analyze public.stripe_connect_events");

      return f;
    }

    async function expectDispute(
      f: MessageGift,
      eventId: string,
      issue: "payment_dispute" | "payment_refund_review",
    ) {
      const stored = await db.query(
        `select status, amount_cents::int cents, reserved_cents::int reserved, loss_posted
           from public.gift_disputes where tenant_id=$1 and donation_id=$2`,
        [f.A.tenant, f.id],
      );

      expect(readRows(stored.rows)).toEqual([
        {
          status: "open",
          cents: 2500,
          reserved: 2500,
          loss_posted: false,
        },
      ]);
      await expect(kit.tasks(eventId)).resolves.toMatchObject([
        { issue_type: issue },
      ]);
    }

    async function readBy<T>(name: string, act: () => Promise<T>) {
      const count = async () =>
        z.coerce.number().parse(
          readRow(
            (
              await db.query(
                `select sum(pg_stat_get_xact_tuples_returned(id)+pg_stat_get_xact_tuples_fetched(id)) n
                   from (select 'public.stripe_connect_events'::regclass::oid id
                     union all select indexrelid from pg_index where indrelid='public.stripe_connect_events'::regclass) asked`,
              )
            ).rows[0],
          ).n,
        );

      const before = await count();
      const start = performance.now();
      const answer = await act();
      const took = performance.now() - start;
      const rows = (await count()) - before;

      if (process.env.PROVIDER_MESSAGES) {
        process.stdout.write(
          `MEASURED ${name}: ${rows} rows, ${Math.round(took)} ms\n`,
        );
      }

      return { answer, rows };
    }

    it("reads a stored refund list once alongside a direct refund without account statistics", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const charge = reference("ch");

        const listed = {
          object: "refund",
          id: reference("re"),
          status: "succeeded",
          amount: 1000,
          currency: "usd",
          payment_intent: f.pi,
          charge,
          created: 1_700_000_001,
        };

        await kit.deliver(
          f,
          "charge.refunded",
          {
            object: "charge",
            id: charge,
            amount: 10_000,
            amount_refunded: listed.amount,
            refunds: { has_more: false, data: [listed] },
          },
          { created: listed.created + 1 },
        );
        const direct = reference("re");

        await kit.refund(f, { id: direct, charge }, listed.created + 2);
        await others(f);
        await db.query(
          `WITH relations AS (
             SELECT 'public.stripe_connect_events'::regclass AS id
             UNION ALL SELECT indexrelid FROM pg_index WHERE indrelid = 'public.stripe_connect_events'::regclass
           ), gone AS (
             DELETE FROM pg_statistic WHERE starelid IN (SELECT id FROM relations)
           )
           UPDATE pg_class SET reltuples = -1, relpages = 0, relallvisible = 0 WHERE oid IN (SELECT id FROM relations)`,
        );
        await db.query("DISCARD PLANS");

        const keptEventLookups = async () => {
          const { rows } = await db.query(
            "SELECT pg_stat_get_xact_numscans('public.stripe_connect_events_pkey'::regclass)::int AS n",
          );

          return z.number().parse(readRow(rows[0]).n);
        };

        const before = await keptEventLookups();

        const answer = await db.query(
          `SELECT r.refund_id, a.status, extract(epoch FROM a.told_at)::int AS told
             FROM private.gift_refunds AS r
            CROSS JOIN LATERAL private.gift_refund_answers(r) AS a
            WHERE r.tenant_id = $1 AND r.donation_id = $2 AND r.first_event_id = r.last_event_id
            ORDER BY a.told_at`,
          [f.A.tenant, f.id],
        );

        expect(readRows(answer.rows)).toEqual([
          {
            refund_id: listed.id,
            status: "succeeded",
            told: listed.created + 1,
          },
          { refund_id: direct, status: "succeeded", told: listed.created + 2 },
        ]);
        expect((await keptEventLookups()) - before).toBe(2);
      }));

    it.each([false, true])("records a refund (posted: %s)", (post) =>
      inTx(db, async () => {
        const f = await crowded({ post });

        const { answer, rows } = await readBy(`refund, posted ${post}`, () =>
          kit.refund(f, { amount: 700 }),
        );

        expect(answer.outcome).toBe(
          post ? "applied" : "awaiting_staff_posting",
        );
        await expect(kit.refundRows(f)).resolves.toMatchObject([
          { state: "confirmed", amount: 500 },
          { state: "confirmed", amount: 700 },
        ]);
        expect(rows).toBeLessThan(MOST_ROWS);
      }),
    );

    it.each([false, true])("records a dispute (posted: %s)", (post) =>
      inTx(db, async () => {
        const f = await crowded({ post });

        const { answer, rows } = await readBy(`dispute, posted ${post}`, () =>
          kit.dispute(f),
        );

        expect(answer.outcome).toBe("applied");
        await expectDispute(f, answer.id, "payment_refund_review");
        expect(rows).toBeLessThan(MOST_ROWS);
      }),
    );

    it("records a dispute of a gift without a refund", () =>
      inTx(db, async () => {
        const f = await crowded({ refunded: false });

        const { answer, rows } = await readBy("dispute, no refund", () =>
          kit.dispute(f),
        );

        expect(answer.outcome).toBe("applied");
        await expectDispute(f, answer.id, "payment_dispute");
        expect(rows).toBeLessThan(MOST_ROWS);
      }));

    it.each(["refund", "dispute"] as const)(
      "records the first and the second %s of a payment Core doesn't know",
      (kind) =>
        inTx(db, async () => {
          const f = await crowded();
          const unknown = { A: f.A, pi: paymentIntent() };

          for (const turn of ["first", "second"]) {
            const { rows } = await readBy(`${kind}, unknown, ${turn}`, () =>
              kind === "refund"
                ? kit.refund(unknown, { amount: 700 })
                : kit.dispute(unknown),
            );

            expect(rows).toBeLessThan(MOST_ROWS);
          }
        }),
    );

    it("records a dispute while hundreds of tasks hold other disputes", () =>
      inTx(db, async () => {
        const f = await crowded();

        await replica(
          db,
          `with held as (select e.id,gen_random_uuid() task from public.stripe_connect_events e
             where e.tenant_id=$1 and e.event_type='charge.dispute.closed' order by e.id limit $2),
           tasks as (insert into public.mission_control_tasks(id,tenant_id,title,status,source_module,issue_type)
             select task,$1,'Payment dispute','open','payments','payment_dispute' from held returning id)
           insert into public.mission_control_task_links(tenant_id,task_id,record_type,record_id,relationship)
           select $1,task,'stripe_connect_event',id::text,'payment_event_deferred' from held returning task_id id`,
          [f.A.tenant, MANY_TASKS],
        );
        await db.query("analyze public.mission_control_tasks");
        await db.query("analyze public.mission_control_task_links");

        const { answer, rows } = await readBy("dispute, many tasks", () =>
          kit.dispute(f),
        );

        expect(answer.outcome).toBe("applied");
        await expectDispute(f, answer.id, "payment_refund_review");
        expect(rows).toBeLessThan(MOST_ROWS);
      }));

    it("lets staff start a refund of an unposted gift", () =>
      inTx(db, async () => {
        const f = await crowded();

        const { rows } = await readBy("staff refund, unposted", async () => {
          await role(db, "service_role");
          await db.query(
            "select public.claim_contribution_refund_attempt_locked($1,$2,3500,$3)",
            [f.A.tenant, f.id, `refund-${randomUUID()}`],
          );
          await role(db, null);
        });

        expect(rows).toBeLessThan(MOST_ROWS);
      }));

    it("lets staff start a refund of a posted gift", () =>
      inTx(db, async () => {
        const f = await crowded({ post: true });
        await db.query(
          "insert into private.staff_refund_activation(tenant_id) values($1)",
          [f.A.tenant],
        );

        const { rows: gifts } = await db.query(
          "select id from public.posted_gifts where tenant_id=$1 and donation_id=$2",
          [f.A.tenant, f.id],
        );

        const { answer, rows } = await readBy("staff refund, posted", () =>
          asCaller(
            db,
            f.admin,
            "select public.request_gift_refund($1,$2,$3,$4,$5,true) r",
            [readRow(gifts[0]).id, 600, null, randomUUID(), "Donor asked"],
          ),
        );

        expect(answer.ok, answer.message).toBe(true);
        expect(rows).toBeLessThan(MOST_ROWS);
      }));

    it("settles a message", () =>
      inTx(db, async () => {
        const f = await crowded();
        const id = reference("re");
        await kit.refund(f, { id, amount: 800 });
        const sent = await kit.dispute(f, { status: "won", currency: "eur" });
        const seen = await kit.stopped(f.finance, sent.id);

        const { answer, rows } = await readBy("settle", () =>
          kit.settle(f.finance, seen),
        );

        answerOf(answer);
        expect(rows).toBeLessThan(MOST_ROWS);
      }));

    it("settles a message of a payment from outside Core", () =>
      inTx(db, async () => {
        const f = await crowded();
        const sent = await kit.unmatched({ A: f.A, pi: paymentIntent() });
        const seen = await kit.stopped(f.finance, sent);

        const { answer, rows } = await readBy("settle, outside Core", () =>
          kit.settle(f.finance, seen),
        );

        answerOf(answer);
        expect(rows).toBeLessThan(MOST_ROWS);
      }));

    it("lets a person say which refund a message is", () =>
      inTx(db, async () => {
        const f = await crowded();
        await db.query(
          "update public.donations set refund_amount=refund_amount+900 where id=$1",
          [f.id],
        );
        const sent = await kit.refund(f, { amount: 900 });
        const seen = await kit.stopped(f.finance, sent.id);

        const { answer, rows } = await readBy("identify", () =>
          kit.identify(f.finance, seen),
        );

        answerOf(answer);
        expect(rows).toBeLessThan(MOST_ROWS);
      }));

    it("lists a page of parked work", () =>
      inTx(db, async () => {
        const f = await crowded();

        const { answer, rows } = await readBy("page", () =>
          kit.items(f.finance),
        );

        expect(answer.filter(({ kind }) => kind === "event_case")).toHaveLength(
          OPEN_WORK,
        );
        expect(rows).toBeLessThan(MOST_ROWS * 2);
      }));

    const FORMER_INVOICE = `exists (select 1 from public.recurring_invoices i
        where i.tenant_id=$1 and i.provider_account_id=q.account and i.livemode=q.mode and i.pi_id=q.pi)
      or exists (select 1 from (
        select e.raw_payload#>>'{data,object,payment_details,order_reference}' invoice_id from public.stripe_connect_events e
         where e.tenant_id=$1 and e.provider_account_id=q.account and e.livemode=q.mode
           and e.event_type='payment_intent.succeeded' and e.raw_payload#>>'{data,object,id}'=q.pi
        union all
        select l.invoice_id from private.listed_payment_invoices l
          join public.payment_provider_accounts a on a.tenant_id=l.tenant_id and a.id=l.account_id
         where l.tenant_id=$1 and a.provider_account_id=q.account and a.livemode=q.mode and l.payment_intent=q.pi) named
       where named.invoice_id ~ '^in_[A-Za-z0-9]+$' and not exists (select 1 from public.stripe_connect_events paid
         where paid.tenant_id=$1 and paid.provider_account_id=q.account and paid.livemode=q.mode
           and paid.event_type='invoice.paid' and paid.processing_status='processed'
           and paid.processing_outcome->>'outcome'='not_recurring' and paid.processing_outcome->>'invoice_id'=named.invoice_id))`;

    const FORMER_CUSTOMER = `exists (select 1 from public.stripe_connect_events e
        join public.recurring_cohorts k on k.tenant_id=e.tenant_id and k.provider_account_id=e.provider_account_id
          and k.livemode=e.livemode and k.customer_id=e.raw_payload#>>'{data,object,customer}'
        where e.tenant_id=$1 and e.provider_account_id=q.account and e.livemode=q.mode
          and e.event_type='payment_intent.succeeded' and e.raw_payload#>>'{data,object,id}'=q.pi
          and (e.raw_payload#>>'{data,object,payment_details,order_reference}' ~ '^in_[A-Za-z0-9]+$') is not true)
      and not exists (select 1 from private.listed_payment_invoices l
        join public.payment_provider_accounts a on a.tenant_id=l.tenant_id and a.id=l.account_id
        where l.tenant_id=$1 and a.provider_account_id=q.account and a.livemode=q.mode
          and l.payment_intent=q.pi and l.invoice_id is not null)`;

    it("answers the same as the former rules about the invoice and the customer of a payment", () =>
      inTx(db, async () => {
        const { A, B } = await kit.organization();

        await replica(
          db,
          `insert into public.stripe_connect_events(id,tenant_id,stripe_event_id,event_type,livemode,provider_account_id,event_created_at,payload_sha256,raw_payload,received_at,processing_status,processed_at,processing_outcome)
           select gen_random_uuid(),side.tenant,'evt_'||gen_random_uuid(),type,mode,side.account,clock_timestamp(),repeat('0',64),
             jsonb_build_object('data',jsonb_build_object('object',jsonb_strip_nulls(jsonb_build_object('id',pi,'customer',customer,
               'payment_details',case when invoice is not null then jsonb_build_object('order_reference',invoice) end)))),
             clock_timestamp(),'processed',clock_timestamp(),coalesce(outcome,'{}')
           from (values ($1::uuid,$2::text),($3::uuid,$4::text)) side(tenant,account)
           cross join (values (false),(true)) modes(mode)
           cross join (values
             ('payment_intent.succeeded','pi_named','cus_monthly','in_open',null::jsonb),
             ('payment_intent.succeeded','pi_answered','cus_monthly','in_answered',null),
             ('payment_intent.succeeded','pi_other_word','cus_monthly','order 7',null),
             ('payment_intent.succeeded','pi_customer','cus_monthly',null,null),
             ('payment_intent.succeeded','pi_stranger','cus_other',null,null),
             ('payment_intent.succeeded',null,'cus_monthly','in_open',null),
             ('payment_intent.canceled','pi_canceled','cus_monthly','in_open',null),
             ('payment_intent.processing','pi_processing','cus_monthly','in_open',null),
             ('invoice.paid','in_answered',null,null,'{"outcome":"not_recurring","invoice_id":"in_answered"}'),
             ('invoice.paid','in_open',null,null,'{"outcome":"applied","invoice_id":"in_open"}'),
             ('invoice.paid','in_none',null,null,'{"outcome":"not_recurring"}')) made(type,pi,customer,invoice,outcome)
           where pi is distinct from 'in_answered' or (side.tenant=$1 and not mode)
           returning id`,
          [A.tenant, A.account, B.tenant, B.account],
        );
        await replica(
          db,
          "insert into public.recurring_cohorts(tenant_id,group_id,binding_id,provider_account_id,livemode,customer_id,ctrl_state,cohort_rev) values($1,gen_random_uuid(),$2,$3,false,'cus_monthly','managed',1) returning id",
          [A.tenant, A.binding, A.account],
        );

        for (const side of [A, B]) {
          await db.query("select set_config('app.current_tenant_id',$1,true)", [
            side.tenant,
          ]);
          await db.query("set local role tenant_guard");

          const proof = await db.query(
            `select private.invoice_was_not_recurring($1,$2,false,'in_answered') matching,
                    private.invoice_was_not_recurring($1,$3,false,'in_answered') other_account,
                    private.invoice_was_not_recurring($1,$2,true,'in_answered') live`,
            [side.tenant, A.account, B.account],
          );

          expect(readRows(proof.rows)).toEqual([
            {
              matching: side.tenant === A.tenant,
              other_account: false,
              live: false,
            },
          ]);

          const { rows } = await db.query(
            `select q.account,q.mode,q.pi,private.payment_awaits_invoice($1,q.account,q.mode,q.pi) invoice,(${FORMER_INVOICE}) former_invoice,
               private.payment_of_monthly_customer($1,q.account,q.mode,q.pi) customer,(${FORMER_CUSTOMER}) former_customer
             from (select account,mode,pi from unnest(array[$2,$3,null]) account cross join unnest(array[false,true,null]) mode
               cross join unnest(array['pi_named','pi_answered','pi_other_word','pi_customer','pi_stranger','pi_canceled','pi_processing','pi_unknown',null]) pi) q`,
            [side.tenant, A.account, B.account],
          );

          await db.query("reset role");
          const answers = readRows(rows);

          expect(answers).toHaveLength(81);
          expect(answers.map(({ invoice }) => invoice)).toEqual(
            answers.map(({ former_invoice }) => former_invoice),
          );
          expect(answers.map(({ customer }) => customer)).toEqual(
            answers.map(({ former_customer }) => former_customer),
          );
          expect(
            answers.filter(({ invoice }) => invoice === true),
          ).toHaveLength(side === A ? 3 : 4);
          expect(
            answers.filter(({ customer }) => customer === true),
          ).toHaveLength(side === A ? 2 : 0);
        }
      }));

    it.each([
      ["no ID", "not a message", "completed"],
      ["the ID in capitals", "capitals", "completed"],
      ["the ID", "exact", "open"],
    ])(
      "a task link that holds %s of a waiting message leaves the task %s",
      (_name, link, status) =>
        inTx(db, async () => {
          const f = await kit.gift();

          const { id } = await kit.dispute(f, {
            status: "won",
            currency: "eur",
          });

          const waiting = (await kit.dispute({ A: f.A, pi: paymentIntent() }))
            .id;

          const [task] = await kit.tasks(id);

          const record =
            { capitals: waiting.toUpperCase(), exact: waiting }[link] ?? link;

          await db.query(
            "insert into public.mission_control_task_links(tenant_id,task_id,record_type,record_id,relationship) values($1,$2,'stripe_connect_event',$3,'payment_event_deferred')",
            [f.A.tenant, readRow(task).id, record],
          );
          answerOf(
            await kit.settle(f.finance, await kit.stopped(f.finance, id)),
          );
          await expect(kit.tasks(id)).resolves.toMatchObject([{ status }]);
        }),
    );

    it.each([
      "select * from private.payment_messages($1,'acct_a',false,'pi_a',null)",
      "select private.invoice_was_not_recurring($1,'acct_a',false,'in_a')",
    ])("refuses another organization than the one entered: %s", (sql) =>
      inTx(db, async () => {
        const { A, B } = await kit.organization();
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          A.tenant,
        ]);
        await db.query("set local role tenant_guard");
        await expect(db.query(sql, [B.tenant])).rejects.toMatchObject({
          code: "42501",
        });
      }),
    );
  },
);
