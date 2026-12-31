import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  asCaller,
  endClean,
  enterAs,
  existingDonor,
  giftIntake,
  IN_MIGRATE_JOB,
  inTx,
  outcomeOf,
  paymentIntent,
  role,
  storeEvent,
} from "../issue-2681/wp8a-rest2a-harness";
import { settleKit } from "./settle-message-harness";

type Payment = "message" | "adoption";

type Settling = "never" | "at once" | "at every point";

type Life = {
  name: string;
  kind: "refund" | "dispute";
  told: readonly string[];
  payment: Payment;
  settling: Settling;
  amount?: number;
  currency?: string;
};

const refund = {
  name: "a refund",
  kind: "refund",
  told: ["pending", "succeeded", "failed"],
} as const;

const lives: Life[] = [
  { ...refund, payment: "message", settling: "at every point" },
  { ...refund, payment: "adoption", settling: "at once" },
  {
    name: "a dispute that began as a question, was lost and then won",
    kind: "dispute",
    told: ["warning_needs_response", "needs_response", "lost", "won"],
    payment: "message",
    settling: "at once",
  },
  {
    name: "a question of the bank that was closed beside a dispute",
    kind: "dispute",
    told: ["warning_needs_response", "warning_closed", "needs_response"],
    payment: "adoption",
    settling: "at every point",
  },
];

const stopping: Life[] = [
  {
    name: "a refund in another currency that failed",
    kind: "refund",
    told: ["pending", "succeeded", "failed"],
    payment: "message",
    settling: "at every point",
    currency: "eur",
  },
  {
    name: "a refund in another currency that succeeded after it failed",
    kind: "refund",
    told: ["pending", "failed", "succeeded"],
    payment: "adoption",
    settling: "at once",
    currency: "eur",
  },
  {
    name: "a dispute in another currency that was won",
    kind: "dispute",
    told: ["warning_needs_response", "needs_response", "won"],
    payment: "message",
    settling: "at every point",
    currency: "eur",
  },
];

const steps = `
create function pg_temp.drive(p_event uuid, p_kind text) returns void language plpgsql as $$
declare job jsonb;
begin
  perform set_config('app.current_tenant_id','',true);
  set local role service_role;
  execute format('select public.claim_deferred_%s($1)',p_kind) into job using p_event;
  if (job->>'claimed')::boolean then
    execute format('select public.reduce_deferred_%s($1,$2)',p_kind) using p_event,(job->>'attempt')::integer;
  end if;
  reset role;
end $$;
create function pg_temp.deliver(p_tenant uuid, p_account text, p_pi text, p_kind text, p_told text, p_at integer, p_amount integer, p_currency text) returns void language plpgsql as $$
declare event uuid:=gen_random_uuid(); name text:='evt_'||replace(event::text,'-',''); type text; body jsonb;
begin
  type:=case when p_kind='dispute' then 'charge.dispute.updated' when p_told='failed' then 'refund.failed' else 'refund.updated' end;
  body:=jsonb_build_object('id',name,'type',type,'account',p_account,'livemode',false,'created',1700000000+p_at,'data',jsonb_build_object('object',
    jsonb_build_object('object',p_kind,'id',case p_kind when 'dispute' then 'dp_order' else 're_order' end,'status',p_told,
      'amount',p_amount,'currency',p_currency,'payment_intent',p_pi,'livemode',false)));
  insert into public.stripe_connect_events(id,tenant_id,stripe_event_id,event_type,livemode,provider_account_id,event_created_at,payload_sha256,raw_payload,received_at)
  values(event,p_tenant,name,type,false,p_account,to_timestamp(1700000000+p_at),encode(sha256(convert_to(body::text,'UTF8')),'hex'),body,clock_timestamp());
  perform set_config('app.current_tenant_id','',true);
  set local role service_role;
  perform public.claim_provider_event(event);
  perform public.defer_payment_event(event,1);
  reset role;
  update public.stripe_connect_events set process_attempts=7 where id=event;
  perform pg_temp.drive(event,p_kind);
end $$;
create function pg_temp.work(p_tenant uuid) returns void language plpgsql as $$
declare due record;
begin
  if not exists (select 1 from public.staged_gifts where tenant_id=p_tenant) then
    return;
  end if;
  for due in select e.id,case when e.event_type like 'charge.dispute.%' then 'dispute' else 'refund' end kind
      from public.stripe_connect_events e where e.tenant_id=p_tenant and e.processing_status='deferred' order by e.next_attempt_at,e.received_at,e.id loop
    perform pg_temp.drive(due.id,due.kind);
  end loop;
  perform pg_temp.post(p_tenant);
end $$;
create function pg_temp.post(p_tenant uuid) returns void language plpgsql as $$
declare stage uuid;
begin
  for stage in select id from public.staged_gifts where tenant_id=p_tenant loop
    perform set_config('app.current_tenant_id','',true);
    set local role service_role;
    perform public.auto_post_staged_gift(stage);
    reset role;
  end loop;
end $$;
create function pg_temp.offered(p_tenant uuid) returns table(id uuid, told text, generation integer, choice jsonb) language plpgsql as $$
begin
  perform set_config('app.current_tenant_id',p_tenant::text,true);
  return query select e.id,e.raw_payload#>>'{data,object,status}',e.process_attempts,
      jsonb_build_object('seen',m.message->>'seen','as',m.message->>'settle')
    from public.stripe_connect_events e cross join lateral (select private.stopped_provider_message(p_tenant,e.id) message) m
    where e.tenant_id=p_tenant and e.event_type not like 'payment_intent.%' and m.message?'settle' order by e.received_at,e.id;
end $$;
create function pg_temp.core(p_tenant uuid) returns jsonb language plpgsql as $$
begin
  perform set_config('app.current_tenant_id',p_tenant::text,true);
  return jsonb_build_object(
    'gifts',(select jsonb_agg(jsonb_build_array(d.status,d.amount,d.refund_amount,s.status,s.review_reason,
        (select jsonb_agg(h.reason order by h.reason) from public.staged_gift_holds h where h.tenant_id=s.tenant_id and h.staged_gift_id=s.id and h.resolved_at is null),
        (select jsonb_build_array(g.amount,(select jsonb_agg(jsonb_build_array(n.entry_kind,n.amount_delta_cents) order by n.entry_kind,n.amount_delta_cents) from public.posted_gift_entries n where n.tenant_id=g.tenant_id and n.posted_gift_id=g.id))
           from public.posted_gifts g where g.tenant_id=d.tenant_id and g.donation_id=d.id)) order by d.status,s.status)
      from public.donations d left join public.staged_gifts s on s.tenant_id=d.tenant_id and s.donation_id=d.id where d.tenant_id=p_tenant),
    'refunds',(select jsonb_agg(jsonb_build_array(f.state,f.amount,f.posted)) from private.gift_refunds f where f.tenant_id=p_tenant),
    'disputes',(select jsonb_agg(jsonb_build_array(c.status,c.amount_cents,c.reserved_cents,c.loss_posted)) from public.gift_disputes c where c.tenant_id=p_tenant),
    'listed',(select jsonb_agg(jsonb_build_array(e.raw_payload#>>'{data,object,status}',private.stopped_provider_message(p_tenant,e.id)->>'cause') order by e.event_created_at)
      from public.stripe_connect_events e where e.tenant_id=p_tenant and e.processing_status in ('deferred','dead_letter') and e.event_type not like 'payment_intent.%'),
    'cases',(select count(*) from public.payment_event_cases c where c.tenant_id=p_tenant and c.resolved_at is null),
    'tasks',(select jsonb_agg(distinct t.issue_type) from public.mission_control_tasks t where t.tenant_id=p_tenant and t.status in ('open','in_progress')));
end $$;
create function pg_temp.past(p_tenant uuid) returns jsonb language sql as $$
  select jsonb_build_object(
    'unfinished',(select jsonb_agg(jsonb_build_array(e.raw_payload#>>'{data,object,status}',e.processing_status,e.processing_outcome->>'outcome',
        e.processing_outcome->>'settled_as',e.processing_outcome?'recovery_attempt',e.process_attempts) order by e.received_at,e.id)
      from public.stripe_connect_events e where e.tenant_id=p_tenant and e.processing_status<>'processed'),
    'paid',(select count(*) from public.stripe_connect_events e where e.tenant_id=p_tenant and e.event_type like 'payment_intent.%'),
    'observed',(select jsonb_agg(c.observed_at) from public.gift_disputes c where c.tenant_id=p_tenant),
    'last',(select jsonb_agg(e.event_created_at) from private.gift_refunds f join public.stripe_connect_events e on e.tenant_id=f.tenant_id and e.id=f.last_event_id where f.tenant_id=p_tenant))
$$;
`;

const ends = z.record(z.string(), z.unknown());

const offers = z.array(
  z.object({
    id: z.string(),
    told: z.string(),
    generation: z.number(),
    choice: z.object({ seen: z.string(), as: z.string() }),
  }),
);

type Ends = Map<string, Set<string>>;

async function organizations(db: Client, count: number) {
  const kit = settleKit(db);
  const found: Awaited<ReturnType<typeof kit.organization>>[] = [];

  for (let made = 0; made < count; made += 1) {
    await db.query("begin");
    const organization = await kit.organization();

    outcomeOf(
      await asCaller(
        db,
        organization.finance,
        "select public.set_auto_posting_enabled($1,true,'Post eligible gifts') r",
        [organization.A.tenant],
      ),
    );
    await db.query("commit");
    found.push(organization);
  }

  return found;
}

type Organization = Awaited<ReturnType<typeof organizations>>[number];

async function explore(
  { A, finance }: Organization,
  life: Life,
  settling: Settling,
) {
  const db = new Client({ connectionString: ADMIN_URL });
  await db.connect();

  try {
    await db.query(`set jit=off;${steps}`);

    return await inTx(db, async () => {
      const kit = settleKit(db);
      const pi = paymentIntent();
      const email = `${randomUUID()}@example.test`;
      await existingDonor(db, A, { name: "Order Donor", email });
      const known = new Map<string, Ends>();
      let settled = 0;
      let ended = 0;
      let paid = "";

      const json = async (sql: string) =>
        JSON.stringify((await db.query(sql, [A.tenant])).rows[0]);

      async function branch<T>(act: () => Promise<T>) {
        await db.query("savepoint branch");
        const result = await act();
        await db.query(
          "rollback to savepoint branch; release savepoint branch",
        );

        return result;
      }

      async function pay() {
        if (life.payment === "message") {
          const intake = await giftIntake(db, A, {
            lines: [{ amount: 10_000 }],
            contact: {
              email,
              first: "Order",
              last: "Donor",
            },
          });

          await enterAs(db, "tenant_guard", A.tenant);
          await db.query(
            "update public.donations set stripe_payment_intent_id=$2 where id=$1",
            [intake.donationId, pi],
          );
          await role(db, null);
        }

        const { id } = await storeEvent(db, A, { pi, amount: 10_000 });
        await kit.takePayment(id);
        paid = id;
      }

      async function take(step: string) {
        if (step === "payment") {
          await pay();
        } else if (step === "adoption") {
          await kit.adopt(finance, A, paid, 10_000);
        } else {
          await db.query("select pg_temp.deliver($1,$2,$3,$4,$5,$6,$7,$8)", [
            A.tenant,
            A.account,
            pi,
            life.kind,
            step,
            100 * (life.told.indexOf(step) + 1),
            life.amount ?? 2500,
            life.currency ?? "usd",
          ]);

          return;
        }

        await db.query("select pg_temp.post($1)", [A.tenant]);
      }

      const offered = async () =>
        offers.parse(
          (await db.query("select * from pg_temp.offered($1)", [A.tenant]))
            .rows,
        );

      async function settleAll(chosen: z.infer<typeof offers>) {
        for (const { id } of chosen) {
          const message = (await offered()).find((now) => now.id === id);

          if (!message) {
            continue;
          }

          const answer = await asCaller(
            db,
            finance,
            "select public.resolve_parked_provider_work('event',$1,$2,'abandon','Checked with the provider',true,null,$3::jsonb) r",
            [message.id, message.generation, JSON.stringify(message.choice)],
          );

          expect(answer.ok, answer.message).toBe(true);
          settled += 1;

          if (message.choice.as === "no_money_moved") {
            ended += 1;
          }
        }
      }

      async function choices() {
        if (settling === "never") {
          return [[]];
        }

        const open = await offered();

        if (settling === "at once" || open.length === 0) {
          return [open];
        }

        return Array.from({ length: 2 ** open.length }, (_, mask) =>
          open.filter((_message, index) => Math.floor(mask / 2 ** index) % 2),
        );
      }

      async function onwards(left: string[]): Promise<Ends> {
        const key = `${left.join(",")} ${await json("select pg_temp.past($1) past, pg_temp.core($1) core")}`;
        const before = known.get(key);

        if (before) {
          return before;
        }

        const found: Ends = new Map();

        if (left.length === 0) {
          const end = ends.parse(
            JSON.parse(await json("select pg_temp.core($1) core")),
          );

          found.set("", new Set([JSON.stringify(end.core)]));
        }

        for (const chosen of await choices()) {
          await branch(async () => {
            await settleAll(chosen);

            const possible = left.filter(
              (step) => step !== "adoption" || !left.includes("payment"),
            );

            for (const next of possible) {
              const after = await branch(async () => {
                await take(next);
                await db.query("select pg_temp.work($1)", [A.tenant]);

                return await onwards(left.filter((other) => other !== next));
              });

              for (const [order, results] of after) {
                const whole = order ? `${next}, ${order}` : next;
                found.set(
                  whole,
                  new Set([...(found.get(whole) ?? []), ...results]),
                );
              }
            }

            if (left.length === 0 && chosen.length > 0) {
              found
                .get("")
                ?.add(
                  JSON.stringify(
                    ends.parse(
                      JSON.parse(await json("select pg_temp.core($1) core")),
                    ).core,
                  ),
                );
            }
          });
        }

        known.set(key, found);

        return found;
      }

      const orders = await onwards([
        "payment",
        ...(life.payment === "adoption" ? ["adoption"] : []),
        ...life.told,
      ]);

      return { orders, settled, ended };
    });
  } finally {
    await db.end();
  }
}

const stillListed = z.object({
  listed: z.array(z.tuple([z.string(), z.string()])).nullable(),
});

const subsets = (told: readonly string[]) =>
  Array.from({ length: 2 ** told.length }, (_, mask) =>
    told.filter((_step, index) => Math.floor(mask / 2 ** index) % 2),
  );

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "whatever a person settles, Core ends where it would have ended without it",
  () => {
    const cases = lives.map((life, place) => ({ life, place, ...life }));

    const setup = new Client({ connectionString: ADMIN_URL });
    let found: Organization[] = [];

    beforeAll(async () => {
      await setup.connect();
      found = await organizations(setup, cases.length + stopping.length);
    });

    afterAll(() => endClean(setup));

    it.concurrent.each(cases)(
      "$name, settled $settling, the payment recorded by $payment",
      async ({ life, place }) => {
        const organization = found[place];

        if (!organization) {
          throw new Error("No organization for this case");
        }

        const without = await explore(organization, life, "never");
        const withIt = await explore(organization, life, life.settling);

        expect(withIt.settled).toBeGreaterThan(0);
        expect(withIt.orders.size).toBe(without.orders.size);

        const wrong = [...withIt.orders].flatMap(([order, results]) =>
          [...results].flatMap((end) => {
            const instead = [...(without.orders.get(order) ?? [])];

            return instead.includes(end) ? [] : [{ order, end, instead }];
          }),
        );

        expect(wrong, JSON.stringify(wrong.slice(0, 2), null, 1)).toHaveLength(
          0,
        );
      },
      180_000,
    );

    it.concurrent.each(
      stopping.map((life, place) => ({
        life,
        place: cases.length + place,
        ...life,
      })),
    )(
      "$name: Core ends as if only the messages still listed had come, in some order",
      async ({ life, place }) => {
        const organization = found[place];

        if (!organization) {
          throw new Error("No organization for this case");
        }

        const without = new Map<string, Ends>();

        for (const told of subsets(life.told)) {
          const { orders } = await explore(
            organization,
            { ...life, told },
            "never",
          );

          without.set(told.join(","), orders);
        }

        const withIt = await explore(organization, life, life.settling);
        const newest = life.told.at(-1) ?? "";
        const isEnd = newest === "failed" || newest === "won";

        expect(withIt.ended).toBeGreaterThan(0);

        const all = [...withIt.orders].flatMap(([order, results]) =>
          [...results].map((end) => {
            const { listed } = stillListed.parse(JSON.parse(end));
            const left = new Set((listed ?? []).map(([told]) => told));
            const told = life.told.filter((step) => left.has(step));

            const instead = [
              ...(without.get(told.join(","))?.values() ?? []),
            ].flatMap((others) => [...others]);

            return { order, end, instead, left };
          }),
        );

        const wrong = all.filter(
          ({ end, instead, left }) =>
            !instead.includes(end) || (!isEnd && !left.has(newest)),
        );

        expect(wrong, JSON.stringify(wrong.slice(0, 2), null, 1)).toHaveLength(
          0,
        );
        expect(all.some(({ left }) => left.size === 0)).toBe(isEnd);
      },
      180_000,
    );
  },
);
