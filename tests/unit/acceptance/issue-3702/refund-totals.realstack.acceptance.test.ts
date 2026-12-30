import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { committing } from "../issue-2674/database-rules-harness";
import { attempt, removeTwoTenants } from "../issue-2681/wp8a-p2r1a-harness";
import {
  ADMIN_URL,
  asCaller,
  claim,
  endClean,
  giftIntake,
  giftOf,
  IN_MIGRATE_JOB,
  inTx,
  outcomeOf,
  paymentIntent,
  pidOf,
  report,
  storeEvent,
  windowEndsIn,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRow, readStagedGift } from "../issue-2681/postgres-result";
import { sqlOf } from "./posted-gifts-harness";
import { answerOf, reference, settleKit } from "./settle-message-harness";

const AT = 1_700_000_000;
const OTHER_MESSAGES = 20_000;
const MOST_ROWS = OTHER_MESSAGES / 4;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("a refund total without a list of refunds", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const kit = settleKit(db);

  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  async function charged(options: Parameters<typeof kit.gift>[0] = {}) {
    const f = await kit.gift(options);

    return { ...f, charge: reference("ch") };
  }

  type Gift = Awaited<ReturnType<typeof charged>>;

  type Payment = Pick<Gift, "A" | "pi" | "charge">;

  const refund = async (
    f: Payment,
    id: string,
    status: string,
    second: number,
    {
      amount = 4000,
      charge = f.charge,
      made = second,
      type = "refund.updated",
    } = {},
  ) =>
    await kit.deliver(
      f,
      type,
      { object: "refund", id, status, amount, charge, created: AT + made },
      { created: AT + second },
    );

  const at = (second: number) => (AT + second) * 1000;

  const hideAmounts = () =>
    db.query(
      "update public.field_policies set visible=false where surface='mission_control' and record_type='donations' and field_key='amount'",
    );

  const total = async (
    f: Payment,
    cents: number,
    second: number,
    charge = f.charge,
    extra: Parameters<typeof kit.deliver>[2] = {},
  ) =>
    await kit.deliver(
      f,
      "charge.refunded",
      {
        object: "charge",
        id: charge,
        amount: 10_000,
        amount_refunded: cents,
        ...extra,
      },
      { created: AT + second },
    );

  async function stop(sent: { id: string; outcome: unknown }) {
    expect(sent.outcome).toBe("waiting_for_evidence");
    await kit.lastAttempt(sent.id);
    expect((await kit.run(sent.id)).outcome).toBe("needs_review");

    return sent.id;
  }

  const ended = (id: string, how: string) =>
    expect(kit.event(id)).resolves.toMatchObject({
      status: "processed",
      outcome: { outcome: "total_explained", total: how },
    });

  const allowPosting = async (f: Gift) =>
    outcomeOf(
      await asCaller(
        db,
        f.admin,
        "select public.set_auto_posting_enabled($1,true,'Post eligible gifts') r",
        [f.A.tenant],
      ),
    );

  const postGift = async (f: Gift) =>
    await kit.post(readStagedGift(await giftOf(db, f.id)).id);

  const open = async (f: Gift) =>
    readRow(
      (
        await db.query(
          "select count(*)::int n from public.stripe_connect_events where tenant_id=$1 and processing_status not in ('processed','ignored')",
          [f.A.tenant],
        )
      ).rows[0],
    ).n;

  function permutations<T>(all: readonly T[]): T[][] {
    return all.length === 0
      ? [[]]
      : all.flatMap((one, index) =>
          permutations(all.toSpliced(index, 1)).map((rest) => [one, ...rest]),
        );
  }

  const ordinary = ["created", "total", "updated", "charge updated"] as const;

  it.each(permutations(ordinary).map((order) => [order.join(", "), order]))(
    "needs nobody after an ordinary refund told as %s",
    (_, order) =>
      inTx(db, async () => {
        const f = await charged();
        const id = reference("re");

        for (const step of order) {
          if (step === "total") {
            await total(f, 4000, 1);
          } else if (step === "created") {
            await refund(f, id, "succeeded", 1, { type: "refund.created" });
          } else {
            await refund(f, id, "succeeded", 60, {
              type:
                step === "updated" ? "refund.updated" : "charge.refund.updated",
            });
          }
        }

        await expect(open(f)).resolves.toBe(0);
        await expect(kit.items(f.finance)).resolves.toEqual([]);
        await allowPosting(f);
        await expect(postGift(f)).resolves.toMatchObject({ outcome: "posted" });
        await expect(kit.money(f)).resolves.toMatchObject({ refunded: 4000 });
      }),
  );

  it("stops when a refund message is missing, and ends once it comes", () =>
    inTx(db, async () => {
      const f = await charged();
      const id = await stop(await total(f, 4000, 1));
      const seen = await kit.stopped(f.finance, id);

      expect(seen.message.cause).toBe("total_incomplete");
      expect(seen.message.settle).toBeUndefined();
      await allowPosting(f);
      await expect(postGift(f)).resolves.toMatchObject({ outcome: "waiting" });
      await refund(f, reference("re"), "succeeded", 1);
      await ended(id, "explained");
      await expect(open(f)).resolves.toBe(0);
      await expect(kit.decisions(id)).resolves.toEqual([]);
      await expect(kit.money(f)).resolves.toMatchObject({ posted: 10_000 });
    }));

  it.each([
    ["is still waiting for it", false, []],
    [
      "stopped without it",
      true,
      [{ kind: "unmatched_payment", resolution: "matched" }],
    ],
  ])(
    "closes the task of a total that came before the payment and %s, also when the refund is told first",
    (_, stopped, cases) =>
      inTx(db, async () => {
        const { A, finance } = await kit.organization();
        const f = { A, pi: paymentIntent(), charge: reference("ch") };
        const sent = await total(f, 4000, 1);

        if (stopped) {
          await stop(sent);
        }

        const intake = await giftIntake(db, A, {
          lines: [{ amount: 10_000 }],
        });

        await db.query(
          "update public.donations set stripe_payment_intent_id=$2 where id=$1",
          [intake.donationId, f.pi],
        );

        const paid = await storeEvent(db, A, { pi: f.pi, amount: 10_000 });
        await kit.takePayment(paid.id);
        await refund(f, reference("re"), "succeeded", 1);
        await db.query(
          "update public.stripe_connect_events set next_attempt_at=clock_timestamp()-interval '1 day' where id=$1",
          [sent.id],
        );

        await expect(kit.due([sent.id])).resolves.toEqual([sent.id]);
        expect((await kit.run(sent.id)).outcome).toBe("applied");
        await ended(sent.id, "explained");
        await expect(kit.items(finance)).resolves.toEqual([]);
        await expect(kit.caseRows(A)).resolves.toMatchObject(cases);

        const waiting = (await kit.tasks(sent.id)).filter(
          (task) =>
            task.issue_type !== "payment_refund_review" &&
            task.status !== "completed",
        );

        expect(waiting).toEqual([]);
      }),
  );

  it("keeps the higher total of one second when only one of two equal refunds is known", () =>
    inTx(db, async () => {
      const f = await charged();
      const unknown = await total(f, 4000, 1);
      await refund(f, reference("re"), "succeeded", 1);
      const both = await stop(await total(f, 8000, 1));

      await ended(unknown.id, "explained");
      const { message } = await kit.stopped(f.finance, both);

      expect(message.cause).toBe("total_incomplete");
      expect(message.settle).toBeUndefined();
    }));

  it("counts every refund told by its second, and no later one", () =>
    inTx(db, async () => {
      const f = await charged();
      await refund(f, reference("re"), "succeeded", 1, { amount: 3000 });
      const between = await total(f, 3000, 2);
      await refund(f, reference("re"), "succeeded", 3, { amount: 2000 });
      const last = await total(f, 5000, 3);
      const early = await total(f, 5000, 2);

      await ended(between.id, "explained");
      await ended(last.id, "explained");
      await ended(early.id, "covered");
      await expect(open(f)).resolves.toBe(0);
    }));

  it("doesn't count a refund too many", () =>
    inTx(db, async () => {
      const f = await charged();
      await refund(f, reference("re"), "succeeded", 1);
      await refund(f, reference("re"), "succeeded", 1, { amount: 2000 });

      expect((await total(f, 4000, 1)).outcome).toBe("waiting_for_evidence");
    }));

  it("withdraws automatic closure when a second success contradicts the total", () =>
    inTx(db, async () => {
      const f = await charged();
      await refund(f, reference("re"), "succeeded", 1);
      const lower = await total(f, 4000, 1);
      await ended(lower.id, "explained");

      await refund(f, reference("re"), "succeeded", 1, { amount: 2000 });

      const { message } = await kit.stopped(f.finance, lower.id);
      expect(message.cause).toBe("total_incomplete");
      expect(message.returnedBy).toBeUndefined();
      const higher = await total(f, 6000, 1);
      await ended(higher.id, "explained");
      await ended(lower.id, "covered");
      await expect(open(f)).resolves.toBe(0);
    }));

  it("leaves a refund that was on its way by then to a person", () =>
    inTx(db, async () => {
      const f = await charged();
      const id = reference("re");
      await refund(f, id, "pending", 1);
      const sent = await total(f, 4000, 2);
      await refund(f, id, "succeeded", 5);
      const stopped = await stop(sent);
      const seen = await kit.stopped(f.finance, stopped);

      expect(seen.message.settle).toBe("already_recorded");
      answerOf(await kit.settle(f.finance, seen));
      await expect(open(f)).resolves.toBe(0);
    }));

  it.each(["before", "after"])(
    "ends a lower total when the later, higher one comes %s it",
    (when) =>
      inTx(db, async () => {
        const f = await charged();
        const id = reference("re");
        await refund(f, id, "succeeded", 3);
        await refund(f, reference("re"), "succeeded", 3, { amount: 2000 });

        if (when === "before") {
          await total(f, 6000, 4);
        }

        const lower = await total(f, 4000, 1);

        if (when === "after") {
          await stop(lower);
          await total(f, 6000, 4);
        }

        await ended(lower.id, "covered");
        await expect(open(f)).resolves.toBe(0);
      }),
  );

  it("reopens an older total when only a later total covered it and that evidence fails", () =>
    inTx(db, async () => {
      const f = await charged();
      const id = reference("re");
      await refund(f, reference("re"), "succeeded", 3);
      await refund(f, id, "succeeded", 3, { amount: 2000 });
      const higher = await total(f, 6000, 8);
      const lower = await total(f, 4000, 1);
      await ended(lower.id, "covered");
      await ended(higher.id, "explained");

      await refund(f, id, "failed", 6, { amount: 2000, made: 3 });

      for (const sent of [higher, lower]) {
        const { message } = await kit.stopped(f.finance, sent.id);
        expect(message.returnedBy?.amount).toBe(2000);
        expect(Date.parse(message.returnedBy?.failedAt ?? "")).toBe(at(6));
      }

      await expect(open(f)).resolves.toBe(2);
    }));

  it.each([true, false])(
    "rechecks cover after all members of an incomplete list (failure first: %s)",
    (failureFirst) =>
      inTx(db, async () => {
        const f = await charged();
        const id = reference("re");
        await refund(f, reference("re"), "succeeded", 3);
        await refund(f, id, "succeeded", 3, { amount: 2000 });
        const higher = await total(f, 6000, 8);
        const lower = await total(f, 4000, 1);
        await ended(lower.id, "covered");
        await ended(higher.id, "explained");

        const common = {
          object: "refund",
          currency: "usd",
          charge: f.charge,
          payment_intent: f.pi,
        };

        const failure = { ...common, id, status: "failed", amount: 2000 };

        const paid = {
          ...common,
          id: reference("re"),
          status: "succeeded",
          amount: 1000,
        };

        const listed = await kit.deliver(
          f,
          "charge.refunded",
          {
            object: "charge",
            id: f.charge,
            amount: 10_000,
            amount_refunded: 4000,
            refunds: {
              has_more: true,
              data: failureFirst ? [failure, paid] : [paid, failure],
            },
          },
          { created: AT + 6 },
        );

        expect(listed.outcome).toBe("waiting_for_evidence");
        await expect(kit.money(f)).resolves.toMatchObject({ refunded: 5000 });
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          f.A.tenant,
        ]);

        for (const sent of [lower, higher]) {
          const { rows } = await db.query(
            "select private.refund_total_explained($1,$2,$3) as explanation",
            [f.A.tenant, sent.id, f.id],
          );

          expect(rows).toEqual([{ explanation: null }]);
        }

        for (const sent of [lower, higher]) {
          const { message } = await kit.stopped(f.finance, sent.id);
          expect(message.returnedBy?.amount).toBe(2000);
        }
      }),
  );

  it("rechecks the earlier total when the success arrives after the failure", () =>
    inTx(db, async () => {
      const f = await charged();
      const id = reference("re");
      await refund(f, reference("re"), "succeeded", 1);
      const sent = await total(f, 4000, 1);
      await ended(sent.id, "explained");
      await refund(f, id, "failed", 6, { amount: 2000, made: 1 });
      await ended(sent.id, "explained");

      await refund(f, id, "succeeded", 2, { amount: 2000, made: 1 });

      const { message } = await kit.stopped(f.finance, sent.id);
      expect(message.returnedBy?.amount).toBe(2000);
      expect(Date.parse(message.returnedBy?.failedAt ?? "")).toBe(at(6));
      await expect(open(f)).resolves.toBe(1);
    }));

  it("isn't covered by an earlier, a lower or another charge's total", () =>
    inTx(db, async () => {
      const f = await charged();
      const other = reference("ch");
      await refund(f, reference("re"), "succeeded", 2);
      await refund(f, reference("re"), "succeeded", 2, {
        amount: 5000,
        charge: other,
      });
      await ended((await total(f, 4000, 2)).id, "explained");
      await ended((await total(f, 5000, 2, other)).id, "explained");

      for (const [cents, second] of [
        [3000, 3],
        [4500, 1],
      ] as const) {
        const sent = await total(f, cents, second);

        expect(sent.outcome).toBe("waiting_for_evidence");
      }
    }));

  it.each(permutations(["created", "updated", "total"]))(
    "needs nobody when a refund is called paid in the second after its total: %s, %s, %s",
    (...order) =>
      inTx(db, async () => {
        const f = await charged();
        const id = reference("re");

        for (const step of order) {
          await (step === "total"
            ? total(f, 4000, 1)
            : refund(f, id, "succeeded", 2, {
                made: 1,
                type: `refund.${step}`,
              }));
        }

        await expect(open(f)).resolves.toBe(0);
        await expect(kit.items(f.finance)).resolves.toEqual([]);
      }),
  );

  it.each([
    ["made after the total", 2, 2],
    ["called paid two seconds after it", 1, 3],
  ])("doesn't count a refund %s", (_, made, paid) =>
    inTx(db, async () => {
      const f = await charged();
      await refund(f, reference("re"), "succeeded", paid, { made });

      expect((await total(f, 4000, 1)).outcome).toBe("waiting_for_evidence");
    }),
  );

  it("keeps the higher total open when an unknown refund stands beside one called paid a second later", () =>
    inTx(db, async () => {
      const f = await charged();
      await total(f, 4000, 1);
      await refund(f, reference("re"), "succeeded", 2, { made: 1 });
      const both = await stop(await total(f, 8000, 1));
      const { message } = await kit.stopped(f.finance, both);

      expect(message.cause).toBe("total_incomplete");
      await expect(open(f)).resolves.toBe(1);
    }));

  it.each([
    ["before both messages", true, false],
    ["after both messages", false, false],
    ["between the failure and the success", true, true],
  ] as const)(
    "lists both totals when success and failure share the next second and the smaller total arrives %s",
    (_, earlyTotal, failureFirst) =>
      inTx(db, async () => {
        const f = await charged();
        const other = reference("re");
        await refund(f, reference("re"), "succeeded", 1);
        await refund(f, other, "pending", 1, { amount: 2000 });

        const tell = (status: string) =>
          refund(f, other, status, 2, { amount: 2000, made: 1 });

        if (failureFirst) {
          await tell("failed");
        }

        const early = earlyTotal ? await total(f, 4000, 1) : null;
        await tell("succeeded");
        const both = await total(f, 6000, 2);

        if (failureFirst) {
          await stop(both);
        } else {
          await ended(both.id, "explained");
          await tell("failed");
        }

        const smaller = early?.id ?? (await stop(await total(f, 4000, 1)));

        for (const id of [smaller, both.id]) {
          const { message } = await kit.stopped(f.finance, id);
          expect(message.settle).toBe("refunds_fit");
        }

        await expect(open(f)).resolves.toBe(2);
      }),
  );

  it("ends a total that stopped earlier with a refund message that changes nothing", () =>
    inTx(db, async () => {
      const f = await charged();
      const id = reference("re");
      await refund(f, id, "succeeded", 1, { type: "refund.created" });
      await refund(f, id, "succeeded", 1);
      const earlier = await total(f, 4000, 1);
      await ended(earlier.id, "explained");
      await db.query(
        `update public.stripe_connect_events set processing_status='deferred',processed_at=null,
          processing_outcome=processing_outcome||'{"outcome":"needs_review","reason":"attempts_exhausted"}' where id=$1`,
        [earlier.id],
      );
      await expect(open(f)).resolves.toBe(1);
      await refund(f, id, "succeeded", 1, { type: "charge.refund.updated" });
      await ended(earlier.id, "explained");
      await expect(open(f)).resolves.toBe(0);
    }));

  it("doesn't end or offer a total in another currency", () =>
    inTx(db, async () => {
      const f = await charged();
      await refund(f, reference("re"), "succeeded", 1);

      const sent = await kit.deliver(
        f,
        "charge.refunded",
        {
          object: "charge",
          id: f.charge,
          amount: 10_000,
          amount_refunded: 4000,
          currency: "eur",
        },
        { created: AT + 1 },
      );

      const { message } = await kit.stopped(f.finance, await stop(sent));

      expect(message.settle).toBeUndefined();
    }));

  describe("beside many later messages of other payments", () => {
    async function crowded(failed: boolean) {
      const f = await charged({ post: true });

      if (failed) {
        const id = reference("re");
        await refund(f, id, "succeeded", 1, { amount: 500 });
        await refund(f, id, "failed", 5, { amount: 500 });
      }

      for (const second of [1, 2, 3]) {
        await stop(await total(f, 8000, second));
      }

      await db.query(
        `insert into public.stripe_connect_events(id,tenant_id,stripe_event_id,event_type,livemode,provider_account_id,event_created_at,payload_sha256,raw_payload,received_at,processing_status,processed_at)
         select gen_random_uuid(),$1,'evt_other'||n,case n%4 when 0 then 'refund.updated' when 1 then 'payment_intent.succeeded' else 'charge.refunded' end,false,$2,
           to_timestamp($3::int+10+n),repeat('0',64),jsonb_build_object('account',$2::text,'livemode',false,'data',jsonb_build_object('object',jsonb_build_object(
             'object','charge','id','ch_other'||n,'payment_intent','pi_other'||n,'currency','usd','amount_refunded',9000))),
           clock_timestamp(),'processed',clock_timestamp()
         from generate_series(1,$4::int) n`,
        [f.A.tenant, f.A.account, AT, OTHER_MESSAGES],
      );
      await db.query("analyze public.stripe_connect_events");
      await db.query("set local enable_seqscan=off");

      return f;
    }

    async function readBy(act: () => Promise<void>) {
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
      await act();

      return (await count()) - before;
    }

    it("adds no read of them when a refund of the gift is written", () =>
      inTx(db, async () => {
        const f = await crowded(false);
        await refund(f, reference("re"), "succeeded", 1);
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          f.A.tenant,
        ]);
        await db.query("set local role tenant_guard");

        await expect(
          readBy(async () => {
            const written = await db.query(
              "update private.gift_refunds set last_event_id=last_event_id where tenant_id=$1 and donation_id=$2 and state='confirmed'",
              [f.A.tenant, f.id],
            );

            expect(written.rowCount).toBe(1);
          }),
        ).resolves.toBeLessThan(MOST_ROWS);
        await db.query("reset role");
        await expect(open(f)).resolves.toBe(3);
      }));

    it("rechecks ended totals after failure without reading other payments", () =>
      inTx(db, async () => {
        const f = await crowded(false);
        const id = reference("re");
        await refund(f, id, "succeeded", 1);
        const sent = await total(f, 4000, 5);
        await ended(sent.id, "explained");

        const failure = await kit.send(
          f,
          "refund.failed",
          {
            object: "refund",
            id,
            status: "failed",
            amount: 4000,
            charge: f.charge,
          },
          { created: AT + 3 },
        );

        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          f.A.tenant,
        ]);
        await db.query("set local role tenant_guard");

        await expect(
          readBy(async () => {
            const written = await db.query(
              `update private.gift_refunds set state='failed',last_event_id=$3,
                 earliest_failure_event_id=$3,failure_tracked_from_start=true
                 where tenant_id=$1 and donation_id=$2 and refund_id=$4`,
              [f.A.tenant, f.id, failure, id],
            );

            expect(written.rowCount).toBe(1);
          }),
        ).resolves.toBeLessThan(MOST_ROWS);
        await db.query("reset role");
        const { message } = await kit.stopped(f.finance, sent.id);
        expect(message.returnedBy?.amount).toBe(4000);
      }));

    it("reads only the messages of its own gift to end its totals, beside a failed refund", () =>
      inTx(db, async () => {
        const f = await crowded(true);
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          f.A.tenant,
        ]);
        await db.query("set local role tenant_guard");

        await expect(
          readBy(async () => {
            await db.query("select private.finish_refund_totals($1,null,$2)", [
              f.A.tenant,
              f.id,
            ]);
          }),
        ).resolves.toBeLessThan(MOST_ROWS);
        await db.query("reset role");
      }));

    it.each([false, true])(
      "reads only the messages of its own gift for the list (a failed refund: %s)",
      (failed) =>
        inTx(db, async () => {
          const f = await crowded(failed);

          await expect(
            readBy(async () => {
              await kit.items(f.finance);
            }),
          ).resolves.toBeLessThan(MOST_ROWS);
        }),
    );
  });

  it("refuses to look up ended totals outside the entered organization", () =>
    inTx(db, async () => {
      const f = await charged();
      await refund(f, reference("re"), "succeeded", 1);
      const sent = await total(f, 4000, 2);
      await ended(sent.id, "explained");
      const other = await charged();
      await db.query("select set_config('app.current_tenant_id',$1,true)", [
        other.A.tenant,
      ]);
      await db.query("set local role tenant_guard");
      const lookup = "select private.ended_refund_totals($1,$2)";
      const result = await db.query(lookup, [other.A.tenant, f.id]);
      expect(result.rows).toEqual([]);
      await expect(db.query(lookup, [f.A.tenant, f.id])).rejects.toThrow(
        "another organization is entered",
      );
    }));

  it("doesn't look up the totals of another organization", () =>
    inTx(db, async () => {
      const f = await charged();
      const { id } = await total(f, 4000, 1);
      const other = await charged();
      await db.query("select set_config('app.current_tenant_id',$1,true)", [
        other.A.tenant,
      ]);
      await db.query("set local role tenant_guard");

      await expect(
        db.query("select private.later_refund_totals($1,$2)", [f.A.tenant, id]),
      ).rejects.toThrow("another organization is entered");
    }));

  it("isn't covered by a higher total that nothing explains", () =>
    inTx(db, async () => {
      const f = await charged();
      const lower = await stop(await total(f, 4000, 1));
      const higher = await total(f, 8000, 2);

      expect(higher.outcome).toBe("waiting_for_evidence");
      await refund(f, reference("re"), "succeeded", 2);
      const { message } = await kit.stopped(f.finance, lower);

      expect(message.cause).toBe("total_incomplete");
    }));

  it("doesn't take the refund of another charge for its own", () =>
    inTx(db, async () => {
      const f = await charged();
      await refund(f, reference("re"), "succeeded", 1, {
        charge: reference("ch"),
      });

      const id = await stop(await total(f, 4000, 1));
      const { message } = await kit.stopped(f.finance, id);

      expect(message.settle).toBeUndefined();
    }));

  const migration = "20270357366674_al3702_refund_totals.sql";

  async function beforeUpgrade(failures: number[]) {
    await db.query(`${sqlOf(`rollback_${migration}`)}\nRESET search_path;`);
    const f = await charged();
    const id = reference("re");
    await refund(f, id, "succeeded", 1);

    for (const second of failures) {
      const told = await refund(f, id, "failed", second, { made: 1 });
      expect(told.outcome).toBe("applied");
    }

    const sent = await stop(await total(f, 4000, 3));
    const seen = await kit.stopped(f.finance, sent);
    expect(seen.message.settle).toBe("already_recorded");

    return { f, id, sent, seen };
  }

  async function upgrade() {
    await db.query("set constraints all immediate");
    await db.query(`${sqlOf(migration)}\nRESET search_path;`);
    await db.query("set constraints all deferred");
  }

  async function refuseDowngrade() {
    await db.query("set constraints all immediate");
    await expect(
      attempt(db, sqlOf(`rollback_${migration}`)),
    ).resolves.toMatchObject({
      ok: false,
      code: "55000",
      message:
        "Refund evidence exists. Keep the refund rules and repair forward.",
    });
    await db.query("set constraints all deferred");
  }

  it("allows rollback before refunds and refuses it once the first total arrives", () =>
    inTx(db, async () => {
      await db.query(`${sqlOf(`rollback_${migration}`)}\nRESET search_path;`);
      await upgrade();
      const f = await charged();
      const sent = await stop(await total(f, 4000, 3));
      await refuseDowngrade();
      expect((await kit.stopped(f.finance, sent)).message.cause).toBe(
        "total_incomplete",
      );
    }));

  it("keeps an unresolved total and the earlier of two failure dates on a refused rollback", () =>
    inTx(db, async () => {
      const f = await charged();
      const id = reference("re");
      await refund(f, id, "succeeded", 1);
      await refund(f, id, "failed", 5, { made: 1 });
      const first = await refund(f, id, "failed", 2, { made: 1 });
      const sent = await stop(await total(f, 4000, 3));

      await refuseDowngrade();

      const result = await db.query(
        `SELECT earliest_failure_event_id, failure_tracked_from_start
           FROM private.gift_refunds WHERE tenant_id=$1 AND refund_id=$2`,
        [f.A.tenant, id],
      );

      expect(result.rows).toEqual([
        {
          earliest_failure_event_id: first.id,
          failure_tracked_from_start: true,
        },
      ]);
      answerOf(await kit.retry(f.finance, await kit.stopped(f.finance, sent)));
      expect((await kit.run(sent)).outcome).toBe("needs_review");
      await stop(await total(f, 4000, 3));
    }));

  it("doesn't use the first failure received before the upgrade as the earliest failure", () =>
    inTx(db, async () => {
      const { f, id, sent } = await beforeUpgrade([5, 2]);
      await upgrade();
      const seen = await kit.stopped(f.finance, sent);
      answerOf(await kit.retry(f.finance, seen));
      expect((await kit.run(sent)).outcome).toBe("needs_review");
      expect(seen.message.settle).toBe("refunds_fit");
      await refund(f, id, "failed", 4, { made: 1 });
      const { message } = await kit.stopped(f.finance, sent);

      expect(message.settle).toBe("refunds_fit");
      expect(message.countedRefunds).toMatchObject([
        { amount: 4000, state: "failed" },
      ]);
      await refund(f, reference("re"), "succeeded", 3);
      await ended(sent, "explained");
    }));

  it("still reopens a pre-upgrade decision when an earlier failure arrives after the upgrade", () =>
    inTx(db, async () => {
      const { f, id, sent, seen } = await beforeUpgrade([5]);
      answerOf(await kit.settle(f.finance, seen));

      await upgrade();
      expect(answerOf(await kit.settle(f.finance, seen)).replayed).toBe(true);
      await refund(f, id, "failed", 2, { made: 1 });
      const { message } = await kit.stopped(f.finance, sent);
      expect(Date.parse(message.returnedBy?.failedAt ?? "")).toBe(at(2));
      await expect(kit.decisions(sent)).resolves.toHaveLength(1);
    }));

  it("ends a total whose refund fails later, and one told after the failure without it", () =>
    inTx(db, async () => {
      const f = await charged();
      const id = reference("re");
      await refund(f, id, "pending", 1);
      await refund(f, id, "succeeded", 1);
      await refund(f, id, "failed", 5);
      await refund(f, reference("re"), "succeeded", 7, { amount: 1000 });

      await ended((await total(f, 4000, 3)).id, "explained");
      await ended((await total(f, 1000, 7)).id, "explained");
      expect((await total(f, 5000, 8)).outcome).toBe("waiting_for_evidence");
    }));

  it("doesn't take a list for its own rule", () =>
    inTx(db, async () => {
      const f = await charged();
      await refund(f, reference("re"), "succeeded", 1);

      const listed = await kit.deliver(
        f,
        "charge.refunded",
        {
          object: "charge",
          id: f.charge,
          amount_refunded: 4000,
          refunds: { has_more: true, data: [] },
        },
        { created: AT + 1 },
      );

      expect(listed.outcome).toBe("waiting_for_evidence");
    }));

  describe("when a failure is told late", () => {
    async function hidden(settledByPerson: boolean) {
      const f = await charged();
      await allowPosting(f);
      const id = reference("re");

      if (settledByPerson) {
        await refund(f, id, "pending", 1);
        await refund(f, id, "succeeded", 5);
        const sent = await stop(await total(f, 4000, 3));
        const seen = await kit.stopped(f.finance, sent);
        answerOf(await kit.settle(f.finance, seen, "already_recorded"));

        return { f, id, sent };
      }

      await refund(f, id, "succeeded", 1);
      const { id: sent } = await total(f, 4000, 3);
      await ended(sent, "explained");

      return { f, id, sent };
    }

    it.each([
      ["Giving ended", false],
      ["a person settled as recorded", true],
    ] as const)(
      "puts back a total that %s and nothing explains now",
      (_, byPerson) =>
        inTx(db, async () => {
          const { f, id, sent } = await hidden(byPerson);
          const { posted } = await kit.money(f);
          const decided = await kit.decisions(sent);
          await refund(f, id, "failed", 2);
          const back = await kit.stopped(f.finance, sent);

          expect(back.message).toMatchObject({
            cause: "total_incomplete",
            returnedBy: { amount: 4000 },
          });
          expect(back.message.settle).not.toBe("already_recorded");
          await expect(kit.money(f)).resolves.toMatchObject({ posted });
          await expect(kit.decisions(sent)).resolves.toEqual(decided);
          expect(decided).toHaveLength(byPerson ? 1 : 0);
          await expect(kit.tasks(sent)).resolves.toContainEqual(
            expect.objectContaining({ status: "open" }),
          );
        }),
    );

    it.each([false, true])(
      "ends it again once the missing refund is told (%s)",
      (byPerson) =>
        inTx(db, async () => {
          const { f, id, sent } = await hidden(byPerson);
          await refund(f, id, "failed", 2);
          await refund(f, reference("re"), "succeeded", 3);
          await ended(sent, "explained");
          await expect(open(f)).resolves.toBe(0);
        }),
    );

    it.each([
      ["the later one first", false, [5, 2]],
      ["the later one first", true, [5, 2]],
      ["the earlier one first", false, [2, 5]],
      ["the earlier one first", true, [2, 5]],
    ] as const)(
      "counts from the earliest of two failure messages, %s (posted gift: %s)",
      (_, post, told) =>
        inTx(db, async () => {
          const f = await charged({ post });
          const id = reference("re");
          await refund(f, id, "succeeded", 1);
          const { id: sent } = await total(f, 4000, 3);
          await ended(sent, "explained");

          for (const second of told) {
            await refund(f, id, "failed", second, { made: 1 });
          }

          const { message } = await kit.stopped(f.finance, sent);

          expect(message).toMatchObject({
            cause: "total_incomplete",
            returnedBy: { amount: 4000 },
          });
          expect(Date.parse(message.returnedBy?.failedAt ?? "")).toBe(at(2));
          await expect(open(f)).resolves.toBe(1);
        }),
    );

    async function reopenedTotal() {
      const f = await charged();
      const id = reference("re");
      await refund(f, id, "succeeded", 1);
      const sent = await total(f, 4000, 7);
      await ended(sent.id, "explained");
      await refund(f, id, "failed", 5, { made: 1 });
      const earlier = await kit.stopped(f.finance, sent.id);
      expect(Date.parse(earlier.message.returnedBy?.failedAt ?? "")).toBe(
        at(5),
      );

      return { f, id, sent, earlier };
    }

    it("corrects the failure date on a total that is already open", () =>
      inTx(db, async () => {
        const { f, id, sent } = await reopenedTotal();
        await refund(f, id, "failed", 2, { made: 1 });
        const { message } = await kit.stopped(f.finance, sent.id);
        expect(Date.parse(message.returnedBy?.failedAt ?? "")).toBe(at(2));
        await expect(open(f)).resolves.toBe(1);
      }));

    async function whileTotalLocked(
      f: Gift,
      sent: string,
      apply: () => Promise<void>,
    ) {
      const locker = new Client({ connectionString: ADMIN_URL });
      await locker.connect();

      try {
        const pid = await pidOf(db);
        await locker.query("begin");

        const locked = await locker.query(
          "select id from public.stripe_connect_events where tenant_id=$1 and id=$2 for no key update",
          [f.A.tenant, sent],
        );

        expect(locked.rowCount).toBe(1);
        let finished = false;

        const delivery = committing(db, apply).finally(() => {
          finished = true;
        });

        delivery.catch(() => undefined);

        try {
          await expect
            .poll(
              async () =>
                finished ||
                (
                  await locker.query(
                    "select 1 where pg_backend_pid() = any(pg_blocking_pids($1))",
                    [pid],
                  )
                ).rowCount === 1,
              { timeout: 20_000 },
            )
            .toBe(true);
        } finally {
          await locker.query("rollback");
          await delivery;
        }
      } finally {
        await locker.end();
      }
    }

    it("rejects a stale decision when the open total was locked during the earlier failure", async () => {
      const { f, id, sent, earlier } = await committing(db, reopenedTotal);

      try {
        expect(earlier.message.settle).toBe("refunds_fit");
        await whileTotalLocked(f, sent.id, async () => {
          const failure = await refund(f, id, "failed", 2, { made: 1 });
          expect(failure.outcome).toBe("applied");
        });

        await inTx(db, async () => {
          await refuseDowngrade();
          const current = await kit.stopped(f.finance, sent.id);
          expect
            .soft(Date.parse(current.message.returnedBy?.failedAt ?? ""))
            .toBe(at(2));
          await expect
            .soft(kit.settle(f.finance, earlier))
            .resolves.toMatchObject({
              ok: false,
              hint: "PARKED_GENERATION_CHANGED",
            });
          await expect(kit.decisions(sent.id)).resolves.toEqual([]);
          answerOf(await kit.settle(f.finance, current));
        });
      } finally {
        await removeTwoTenants(db, f);
      }
    });

    describe("and Giving gave up on another message about it", () => {
      const parked = async (
        second: number,
        { post = false, listed = false, says = "failed" } = {},
      ) => {
        const f = await charged({ post });
        const id = reference("re");
        const other = reference("re");
        await refund(f, id, "succeeded", 1);
        const { id: sent } = await total(f, 4000, 3);
        await ended(sent, "explained");
        await refund(f, id, "failed", 5, { made: 1 });

        if (listed) {
          await refund(f, other, "succeeded", 5, { amount: 1000 });
        }

        const member = (of: string, status: string, amount: number) => ({
          object: "refund",
          id: of,
          status,
          amount,
          currency: "usd",
          payment_intent: f.pi,
        });

        const told = await (listed
          ? kit.send(
              f,
              "charge.refunded",
              {
                object: "charge",
                id: f.charge,
                amount: 10_000,
                amount_refunded: 1000,
                refunds: {
                  has_more: false,
                  data: [
                    member(id, "failed", 4000),
                    member(other, "succeeded", 1000),
                  ],
                },
              },
              { created: AT + second },
            )
          : kit.send(
              f,
              says === "failed" ? "refund.failed" : "refund.updated",
              {
                object: "refund",
                id,
                status: says,
                amount: 4000,
                charge: f.charge,
                created: AT + 1,
              },
              { created: AT + second },
            ));

        await kit.deadLetter(told);

        return { f, sent, told };
      };

      const cameBack = async (f: Gift, sent: string) => {
        const { message } = await kit.stopped(f.finance, sent);

        expect(message.cause).toBe("total_incomplete");
        expect(Date.parse(message.returnedBy?.failedAt ?? "")).toBe(at(2));
        await expect(kit.tasks(sent)).resolves.toContainEqual(
          expect.objectContaining({ status: "open" }),
        );
      };

      it.each([
        ["an unposted gift", {}],
        ["a posted gift", { post: true }],
        ["a total that lists it", { listed: true }],
      ])("counts an earlier failure that a person settles: %s", (_, options) =>
        inTx(db, async () => {
          const { f, sent, told } = await parked(2, options);
          answerOf(
            await kit.settle(
              f.finance,
              await kit.stopped(f.finance, told),
              "already_recorded",
            ),
          );
          await cameBack(f, sent);
          await expect(kit.event(told)).resolves.toMatchObject({
            status: "ignored",
            outcome: { settled_as: "already_recorded" },
          });
        }),
      );

      const availableCash = async (f: Gift) =>
        readRow(
          (
            await db.query(
              "select private.available_dispute_cents($1,$2,null,null,null)::int cents",
              [f.A.tenant, f.id],
            )
          ).rows[0],
        ).cents;

      const enableRefunds = (f: Gift) =>
        db.query(
          "insert into private.staff_refund_activation(tenant_id) values($1)",
          [f.A.tenant],
        );

      const requestRefund = (f: Gift, cents: number) =>
        asCaller(
          db,
          f.finance,
          "select public.request_gift_refund(g.id,$2,null,gen_random_uuid(),'Donor asked',true) r from public.posted_gifts g where g.donation_id=$1",
          [f.id, cents],
        );

      const expectOverLimit = (f: Gift, cents: number) =>
        expect(requestRefund(f, cents)).resolves.toMatchObject({
          ok: false,
          code: "22023",
          message: "Refund exceeds available balance",
        });

      const paidRefund = (f: Gift, id: string, amount = 4000) => ({
        object: "refund",
        id,
        status: "succeeded",
        amount,
        currency: "usd",
        payment_intent: f.pi,
        charge: f.charge,
        created: AT + 1,
        metadata: {},
      });

      async function correctTotal(f: Gift, id: string, second: number) {
        const corrected = await total(f, 4000, second, f.charge, {
          refunds: { has_more: false, data: [paidRefund(f, id)] },
        });

        expect(corrected.outcome).toBe("applied");
      }

      async function expectRefundLimit(f: Gift, cents: number) {
        await enableRefunds(f);
        await expect.soft(availableCash(f)).resolves.toBe(cents);
        await expectOverLimit(f, cents + 1);
        expect(outcomeOf(await requestRefund(f, cents)).status).toBe("queued");
      }

      async function acceptedEarlierFailure() {
        const { f, sent, told } = await parked(2, { post: true });
        answerOf(
          await kit.settle(
            f.finance,
            await kit.stopped(f.finance, told),
            "already_recorded",
          ),
        );
        await cameBack(f, sent);

        return { f, sent, told };
      }

      it("holds cash for the total reopened when a person settles an earlier failure", () =>
        inTx(db, async () => {
          const { f } = await acceptedEarlierFailure();
          await expect(open(f)).resolves.toBe(1);
          await expectRefundLimit(f, 6000);
        }));

      it("blocks a rollback that would release cash after staff accepted the earlier failure", () =>
        inTx(db, async () => {
          const { f, sent, told } = await acceptedEarlierFailure();
          await expect(availableCash(f)).resolves.toBe(6000);

          await refuseDowngrade();

          await cameBack(f, sent);
          await expect(kit.event(told)).resolves.toMatchObject({
            status: "ignored",
            outcome: { settled_as: "already_recorded" },
          });
          await expectRefundLimit(f, 6000);
        }));

      it("keeps cash held when an earlier success omits the refund's creation time", () =>
        inTx(db, async () => {
          const f = await charged({ post: true });
          const id = reference("re");
          await refund(f, id, "failed", 6, { made: 3 });
          await refund(f, id, "succeeded", 4, { made: 3 });
          const sent = await stop(await total(f, 4000, 2));
          await expect(availableCash(f)).resolves.toBe(6000);

          const earlier = await kit.refund(f, { id, charge: f.charge }, AT + 3);
          expect(earlier.outcome).toBe("applied");
          const { message } = await kit.stopped(f.finance, sent);
          expect(message.cause).toBe("total_incomplete");
          await expectRefundLimit(f, 6000);
        }));

      it("keeps cash held when an earlier success omits the other charge it belongs to", () =>
        inTx(db, async () => {
          const f = await charged({ post: true });
          const id = reference("re");
          const other = { made: 1, charge: reference("ch") };
          await refund(f, id, "failed", 6, other);
          await refund(f, id, "succeeded", 4, other);
          const sent = await stop(await total(f, 4000, 2));
          await expect(availableCash(f)).resolves.toBe(6000);

          const earlier = await kit.refund(f, { id, created: AT + 1 }, AT + 3);
          expect(earlier.outcome).toBe("applied");
          const { message } = await kit.stopped(f.finance, sent);
          expect(message.cause).toBe("total_incomplete");
          await expectRefundLimit(f, 6000);
        }));

      it.each([false, true])(
        "keeps the other charge's cash held across complementary successes (date first: %s)",
        (dateFirst) =>
          inTx(db, async () => {
            const f = await charged({ post: true });
            const id = reference("re");
            const charge = reference("ch");
            await refund(f, id, "succeeded", 1, { charge });
            const sent = await stop(await total(f, 4000, 2));
            await expect(availableCash(f)).resolves.toBe(2000);

            for (const dated of [dateFirst, !dateFirst]) {
              const paid = await kit.refund(
                f,
                dated ? { id, created: AT + 1 } : { id, charge },
                AT + 2,
              );

              expect(paid.outcome).toBe("applied");
              await expect.soft(availableCash(f)).resolves.toBe(2000);
            }

            expect((await kit.stopped(f.finance, sent)).message.cause).toBe(
              "total_incomplete",
            );
            await expectRefundLimit(f, 2000);
          }),
      );

      async function settleDuplicateOnAnotherCharge() {
        const f = await charged({ post: true });
        const id = reference("re");
        const paid = await kit.refund(f, { id, created: AT + 1 }, AT + 1);
        expect(paid.outcome).toBe("applied");
        const sent = await stop(await total(f, 4000, 2));
        const offered = await kit.stopped(f.finance, sent);

        expect(offered.message.settle).toBe("already_recorded");
        await expect(availableCash(f)).resolves.toBe(6000);

        const duplicate = await kit.send(
          f,
          "refund.updated",
          { ...paidRefund(f, id), charge: reference("ch") },
          { created: AT + 3 },
        );

        await kit.deadLetter(duplicate);
        await expect(availableCash(f)).resolves.toBe(2000);
        const seen = await kit.stopped(f.finance, duplicate);
        expect(seen.message.settle).toBe("already_recorded");
        answerOf(await kit.settle(f.finance, seen));
        await expect(kit.event(duplicate)).resolves.toMatchObject({
          status: "ignored",
          outcome: { settled_as: "already_recorded" },
        });

        return { f, id, offered };
      }

      it("keeps cash held after staff settle a duplicate naming another charge", () =>
        inTx(db, async () => {
          const { f, id } = await settleDuplicateOnAnotherCharge();
          await expect(kit.money(f)).resolves.toMatchObject({
            posted: 10_000,
            refunded: 4000,
          });
          await expect(kit.refundRows(f)).resolves.toEqual([
            { refund_id: id, state: "confirmed", amount: 4000 },
          ]);
          await expectRefundLimit(f, 2000);
        }));

      it("withdraws the earlier offer after staff settle a duplicate naming another charge", () =>
        inTx(db, async () => {
          const { f, offered } = await settleDuplicateOnAnotherCharge();
          const current = await kit.stopped(f.finance, offered.id);
          expect.soft(current.message.settle).toBeUndefined();
          await expect
            .soft(kit.settle(f.finance, offered))
            .resolves.toMatchObject({
              ok: false,
              hint: "PARKED_GENERATION_CHANGED",
            });
          await expect(kit.decisions(offered.id)).resolves.toEqual([]);
        }));

      it("keeps a larger cash hold through a lower total until a complete list corrects it", () =>
        inTx(db, async () => {
          const f = await charged({ post: true });
          const id = reference("re");
          await refund(f, id, "succeeded", 1);
          const higher = await total(f, 8000, 2);

          expect(higher.outcome).toBe("waiting_for_evidence");
          await expect(availableCash(f)).resolves.toBe(2000);
          await ended((await total(f, 4000, 3)).id, "explained");
          await expect(kit.event(higher.id)).resolves.toMatchObject({
            status: "deferred",
          });
          await expect.soft(availableCash(f)).resolves.toBe(2000);
          await refuseDowngrade();
          await expect(availableCash(f)).resolves.toBe(2000);
          await enableRefunds(f);
          await expectOverLimit(f, 2001);
          await correctTotal(f, id, 4);
          await expect(availableCash(f)).resolves.toBe(6000);
          expect(outcomeOf(await requestRefund(f, 6000)).status).toBe("queued");
        }));

      it("keeps the older hold when the only refund in a complete list names another charge", () =>
        inTx(db, async () => {
          const f = await charged({ post: true });
          const other = { ...f, charge: reference("ch") };
          const paid = paidRefund(other, reference("re"));
          expect((await kit.refund(f, paid, AT + 1)).outcome).toBe("applied");
          const earlier = await total(f, 5000, 2);
          expect(earlier.outcome).toBe("waiting_for_evidence");
          await expect(availableCash(f)).resolves.toBe(1000);

          await total(f, 4000, 3, f.charge, {
            refunds: { has_more: false, data: [paid] },
          });

          await expect(kit.money(f)).resolves.toMatchObject({ refunded: 4000 });
          await expectRefundLimit(f, 1000);
        }));

      it.each([
        ["charge", 1],
        ["creation time", 4],
      ] as const)(
        "keeps the older hold when a complete list omits a conflicting %s",
        (omitted, made) =>
          inTx(db, async () => {
            const f = await charged({ post: true });
            const { charge, created, ...paid } = paidRefund(f, reference("re"));

            const success = await refund(f, paid.id, "succeeded", made, {
              charge: omitted === "charge" ? reference("ch") : charge,
            });

            expect(success.outcome).toBe("applied");
            const earlier = await stop(await total(f, 5000, 2));
            await expect(availableCash(f)).resolves.toBe(1000);

            const listed =
              omitted === "charge" ? { ...paid, created } : { ...paid, charge };

            const later = await total(f, 4000, 3, charge, {
              refunds: { has_more: false, data: [listed] },
            });

            await expect.soft(kit.event(later.id)).resolves.toMatchObject({
              status: "deferred",
            });
            expect((await kit.stopped(f.finance, earlier)).message.cause).toBe(
              "total_incomplete",
            );
            await expect(kit.money(f)).resolves.toMatchObject({
              refunded: 4000,
            });
            await expectRefundLimit(f, 1000);
          }),
      );

      it.each([true, false])(
        "restores cash when two successes identify a refund omitted from a partial list (date first %s)",
        (dateFirst) =>
          inTx(db, async () => {
            const f = await charged({ post: true });
            const id = reference("re");
            const listed = paidRefund(f, reference("re"), 3000);

            const page = await total(f, 7000, 2, f.charge, {
              refunds: {
                has_more: true,
                data: [{ ...listed, created: AT + 2 }],
              },
            });

            expect(page.outcome).toBe("waiting_for_evidence");
            await expect(availableCash(f)).resolves.toBe(3000);

            for (const dated of [dateFirst, !dateFirst]) {
              const paid = await kit.refund(
                f,
                dated ? { id, created: AT + 1 } : { id, charge: f.charge },
                AT + 3,
              );

              expect(paid.outcome).toBe("applied");
            }

            await expect(kit.money(f)).resolves.toMatchObject({
              refunded: 7000,
            });

            const failed = await kit.refund(
              f,
              { id, status: "failed" },
              AT + 6,
            );

            expect(failed.outcome).toBe("applied");
            await expect(kit.money(f)).resolves.toMatchObject({
              refunded: 3000,
            });
            await expectRefundLimit(f, 7000);
          }),
      );

      async function claimRefundRead(f: Gift, cents: number) {
        await enableRefunds(f);

        const operation = z
          .string()
          .parse(outcomeOf(await requestRefund(f, cents)).id);

        const sent = await claim(db, operation);
        await report(db, operation, Number(sent.attempt), {
          result: "unknown",
          retry_delay_seconds: 30,
        });
        await windowEndsIn(db, operation, -1);
        await expect(claim(db, operation)).resolves.toMatchObject({
          outcome: "parked",
        });

        const read = await claim(db, operation);
        expect(read.outcome).toBe("refund_read");

        return { operation, readAttempt: Number(read.attempt) };
      }

      it.each([
        ["charge", 1, 6000, 10_000],
        ["creation time", 1, 6000, 10_000],
        ["charge", 3, 2000, 6000],
      ] as const)(
        "uses a complete read after a refund fails (success gave only the %s, creation at t%i, total at t2)",
        (field, made, beforeFailure, afterFailure) =>
          inTx(db, async () => {
            const f = await charged({ post: true });
            const { operation, readAttempt } = await claimRefundRead(f, 3000);
            const id = reference("re");
            const earlier = await total(f, 4000, 2);
            expect(earlier.outcome).toBe("waiting_for_evidence");

            const read = await report(db, operation, readAttempt, {
              result: "refund_read",
              account: f.A.account,
              payment_intent: f.pi,
              complete: true,
              refunds: [{ ...paidRefund(f, id), created: AT + made }],
            });

            expect(read.outcome).toBe("absent");

            const request = (await kit.items(f.finance)).find(
              (item) => item.id === operation,
            );

            const released = await asCaller(
              db,
              f.finance,
              "select public.resolve_parked_provider_work('operation',$1,$2,'abandon','Reviewed refund listing',true) r",
              [operation, z.number().parse(request?.generation)],
            );

            expect(outcomeOf(released).outcome).toBe("abandoned");

            const success = await kit.refund(
              f,
              field === "charge"
                ? { id, charge: f.charge }
                : { id, created: AT + made },
              AT + 5,
            );

            expect(success.outcome).toBe("applied");
            await expect(kit.money(f)).resolves.toMatchObject({
              refunded: 4000,
            });
            await expect.soft(availableCash(f)).resolves.toBe(beforeFailure);

            const failed = await kit.refund(
              f,
              { id, status: "failed" },
              AT + 6,
            );

            expect(failed.outcome).toBe("applied");
            await expect(kit.money(f)).resolves.toMatchObject({ refunded: 0 });
            await expect.soft(availableCash(f)).resolves.toBe(afterFailure);
            await expectOverLimit(f, afterFailure + 1);
            expect(outcomeOf(await requestRefund(f, afterFailure)).status).toBe(
              "queued",
            );
          }),
      );

      it("keeps cash held for an older total when a duplicate supplies the charge after upgrade", () =>
        inTx(db, async () => {
          await db.query(
            `${sqlOf(`rollback_${migration}`)}\nRESET search_path;`,
          );
          const f = await charged({ post: true });
          const { operation, readAttempt } = await claimRefundRead(f, 4000);
          const { charge, ...paid } = paidRefund(f, reference("re"));
          const metadata = { asym_operation: operation, asym_intake: f.id };
          const dated = { ...paid, created: AT + 3, metadata };

          const adopted = await report(db, operation, readAttempt, {
            result: "refund_read",
            account: f.A.account,
            payment_intent: f.pi,
            complete: true,
            refunds: [dated],
          });

          expect(adopted.outcome).toBe("confirmed");
          const original = await kit.refund(f, dated, AT + 3);
          expect(original.outcome).toBe("applied");
          const earlier = await total(f, 4000, 2);
          expect(earlier.outcome).toBe("waiting_for_evidence");

          await upgrade();
          await expect(availableCash(f)).resolves.toBe(2000);

          const duplicate = await kit.refund(
            f,
            { id: paid.id, charge, metadata },
            AT + 5,
          );

          expect(duplicate.outcome).toBe("applied");
          await expect(kit.event(earlier.id)).resolves.toMatchObject({
            status: "deferred",
          });
          await expect(kit.money(f)).resolves.toMatchObject({
            posted: 10_000,
            refunded: 4000,
          });

          const { rows } = await db.query(
            `SELECT signed_success_event_id, total_success_event_id
               FROM private.gift_refunds WHERE tenant_id=$1 AND donation_id=$2`,
            [f.A.tenant, f.id],
          );

          expect.soft(rows).toEqual([
            {
              signed_success_event_id: duplicate.id,
              total_success_event_id: original.id,
            },
          ]);
          await expect.soft(availableCash(f)).resolves.toBe(2000);
          await expectOverLimit(f, 2001);
          expect(outcomeOf(await requestRefund(f, 2000)).status).toBe("queued");
        }));

      async function failedBeforeUpgrade() {
        await db.query(`${sqlOf(`rollback_${migration}`)}\nRESET search_path;`);
        const f = await charged({ post: true });
        const id = reference("re");
        await refund(f, id, "succeeded", 1);
        await expect(kit.money(f)).resolves.toMatchObject({ refunded: 4000 });
        await refund(f, id, "failed", 6, { made: 1 });

        return { f, id };
      }

      it("holds the full total when a pre-upgrade duplicate failure has a null charge", () =>
        inTx(db, async () => {
          const { f, id } = await failedBeforeUpgrade();

          const duplicate = await kit.refund(
            f,
            { id, status: "failed", charge: null, created: AT + 1 },
            AT + 2,
          );

          expect(duplicate.outcome).toBe("applied");
          await upgrade();
          const earlier = await total(f, 7000, 3);
          expect(earlier.outcome).toBe("waiting_for_evidence");
          await expect(kit.money(f)).resolves.toMatchObject({ refunded: 0 });
          await expectRefundLimit(f, 3000);
        }));

      it("holds the older total when a complete list relies on a failure date lost before upgrade", () =>
        inTx(db, async () => {
          const { f, id } = await failedBeforeUpgrade();
          await refund(f, id, "failed", 2, { made: 1 });
          await upgrade();

          const earlier = await total(f, 7000, 3);
          expect(earlier.outcome).toBe("waiting_for_evidence");

          const later = await total(f, 4000, 4, f.charge, {
            refunds: { has_more: false, data: [paidRefund(f, id)] },
          });

          expect.soft(later.outcome).toBe("waiting_for_evidence");
          await expectRefundLimit(f, 3000);
        }));

      async function observeRefunds(
        f: Gift,
        refunds: Parameters<typeof kit.deliver>[2][],
      ) {
        const { operation, readAttempt } = await claimRefundRead(f, 1000);

        const read = await report(db, operation, readAttempt, {
          result: "refund_read",
          account: f.A.account,
          payment_intent: f.pi,
          complete: true,
          refunds,
        });

        expect(read.outcome).toBe("absent");
        await expect(availableCash(f)).resolves.toBe(2000);
      }

      it.each([true, false])(
        "keeps cash held for a provider read when has_more is false without a refund list (same charge %s)",
        (sameCharge) =>
          inTx(db, async () => {
            const f = await charged({ post: true });
            const paid = reference("re");
            await refund(f, paid, "succeeded", 1);
            await ended((await total(f, 4000, 2)).id, "explained");
            await observeRefunds(f, [
              paidRefund(f, paid),
              {
                ...paidRefund(f, reference("re"), 3000),
                charge: sameCharge ? f.charge : reference("ch"),
              },
            ]);

            const later = Math.floor(Date.now() / 1000) - AT + 10;

            const summary = await total(f, 4000, later, f.charge, {
              refunds: { has_more: false },
            });

            await ended(summary.id, "explained");
            await expect(availableCash(f)).resolves.toBe(2000);
            await correctTotal(f, paid, later + 1);
            await expect(availableCash(f)).resolves.toBe(
              sameCharge ? 5000 : 2000,
            );
          }),
      );

      it("keeps a pre-upgrade provider read without charge IDs held until the omitted refund fails", () =>
        inTx(db, async () => {
          await db.query(
            `${sqlOf(`rollback_${migration}`)}\nRESET search_path;`,
          );
          const f = await charged({ post: true });
          const { charge, ...paid } = paidRefund(f, reference("re"));
          const other = { ...paid, id: reference("re"), amount: 3000 };
          await refund(f, paid.id, "succeeded", 1);
          await observeRefunds(f, [paid, other]);
          await upgrade();
          await ended((await total(f, 4000, 2, charge)).id, "explained");
          await expect(availableCash(f)).resolves.toBe(2000);
          const later = Math.floor(Date.now() / 1000) - AT + 10;
          await correctTotal(f, paid.id, later);
          await expect.soft(availableCash(f)).resolves.toBe(2000);
          await expectOverLimit(f, 2001);

          await refund(f, other.id, "failed", later + 1, {
            amount: 3000,
            charge: reference("ch"),
            made: 1,
          });
          await expect(availableCash(f)).resolves.toBe(5000);
        }));

      it("counts an earlier failure that Giving reads on a new try", () =>
        inTx(db, async () => {
          const { f, sent, told } = await parked(2);
          answerOf(
            await kit.retry(f.finance, await kit.stopped(f.finance, told)),
          );
          await kit.read(told);

          expect((await kit.run(told)).outcome).toBe("applied");
          await cameBack(f, sent);
        }));

      it.each([true, false])(
        "puts back a settled total whose list doesn't explain it (has_more: %s)",
        (hasMore) =>
          inTx(db, async () => {
            const f = await charged();
            const id = reference("re");
            await refund(f, id, "succeeded", 1);
            await refund(f, id, "failed", 5, { made: 1 });

            const told = await kit.send(
              f,
              "charge.refunded",
              {
                object: "charge",
                id: f.charge,
                amount: 10_000,
                amount_refunded: 4000,
                refunds: {
                  has_more: hasMore,
                  data: [
                    {
                      object: "refund",
                      id,
                      status: "failed",
                      amount: 4000,
                      currency: "usd",
                      payment_intent: f.pi,
                    },
                  ],
                },
              },
              { created: AT + 2 },
            );

            await kit.deadLetter(told);
            answerOf(
              await kit.settle(
                f.finance,
                await kit.stopped(f.finance, told),
                "already_recorded",
              ),
            );
            const { message } = await kit.stopped(f.finance, told);

            expect(message.cause).toBe("total_incomplete");
            expect(message.settle).toBeUndefined();
            await expect(kit.decisions(told)).resolves.toHaveLength(1);
          }),
      );

      it.each([
        ["a later failure", 6, "failed"],
        ["an earlier payment", 2, "succeeded"],
      ] as const)(
        "changes nothing when a person settles %s",
        (_, second, says) =>
          inTx(db, async () => {
            const { f, sent, told } = await parked(second, { says });
            const before = await kit.event(sent);
            answerOf(
              await kit.settle(
                f.finance,
                await kit.stopped(f.finance, told),
                "already_recorded",
              ),
            );
            await expect(kit.event(sent)).resolves.toEqual(before);
            await expect(open(f)).resolves.toBe(0);
          }),
      );
    });

    it("also puts back a total of the very second of the failure", () =>
      inTx(db, async () => {
        const { f, id, sent } = await hidden(false);
        await refund(f, id, "failed", 3);
        const { message } = await kit.stopped(f.finance, sent);

        expect(message.returnedBy?.amount).toBe(4000);
        expect(Date.parse(message.returnedBy?.failedAt ?? "")).toBe(at(3));
      }));

    it("comes back to the list after one new try that finds nothing", () =>
      inTx(db, async () => {
        const { f, id, sent } = await hidden(false);
        await refund(f, id, "failed", 2);
        answerOf(
          await kit.retry(f.finance, await kit.stopped(f.finance, sent)),
        );

        expect((await kit.run(sent)).outcome).toBe("needs_review");
        const { message } = await kit.stopped(f.finance, sent);

        expect(message.returnedBy?.amount).toBe(4000);
      }));

    it("hides the amount of the refund that failed when the organization hides amounts", () =>
      inTx(db, async () => {
        const { f, id, sent } = await hidden(false);
        await refund(f, id, "failed", 2);
        await hideAmounts();
        const { message } = await kit.stopped(f.finance, sent);

        expect(message.returnedBy).toBeDefined();
        expect(message.returnedBy).not.toHaveProperty("amount");
        expect(Date.parse(message.returnedBy?.failedAt ?? "")).toBe(at(2));
      }));

    it("lists a total also when no message tells the day of the failure", () =>
      inTx(db, async () => {
        const { f, id, sent } = await hidden(false);
        await db.query(
          "update private.gift_refunds set state='failed',last_event_id=null where refund_id=$1",
          [id],
        );
        const { message } = await kit.stopped(f.finance, sent);

        expect(message.returnedBy).toEqual({ amount: 4000 });
      }));

    it("leaves a settled total alone that its own full list explained", () =>
      inTx(db, async () => {
        const f = await charged();
        const paid = reference("re");
        const underway = reference("re");
        await refund(f, paid, "succeeded", 1);
        await refund(f, underway, "pending", 1, { amount: 1000 });

        const member = (id: string, status: string, amount: number) => ({
          object: "refund",
          id,
          status,
          amount,
          currency: "usd",
          payment_intent: f.pi,
        });

        const sent = await stop(
          await kit.deliver(
            f,
            "charge.refunded",
            {
              object: "charge",
              id: f.charge,
              amount: 10_000,
              amount_refunded: 4000,
              refunds: {
                has_more: false,
                data: [
                  member(paid, "succeeded", 4000),
                  member(underway, "pending", 1000),
                ],
              },
            },
            { created: AT + 3 },
          ),
        );

        await refund(f, underway, "succeeded", 5, { amount: 1000 });
        answerOf(
          await kit.settle(
            f.finance,
            await kit.stopped(f.finance, sent),
            "already_recorded",
          ),
        );
        await refund(f, paid, "failed", 2);
        await expect(kit.event(sent)).resolves.toMatchObject({
          status: "ignored",
          outcome: { settled_as: "already_recorded" },
        });
      }));

    it("looks back once, and leaves alone what a person settled after a look at the provider", () =>
      inTx(db, async () => {
        const { f, id, sent } = await hidden(true);
        await refund(f, id, "failed", 2);
        const back = await kit.stopped(f.finance, sent);

        expect(back.message.settle).toBe("refunds_fit");
        answerOf(await kit.settle(f.finance, back));
        await refund(f, id, "failed", 2, { type: "charge.refund.updated" });
        const next = reference("re");
        await refund(f, next, "succeeded", 1, { amount: 1000 });
        await refund(f, next, "failed", 2, { amount: 1000 });
        await expect(kit.event(sent)).resolves.toMatchObject({
          status: "ignored",
          outcome: { settled_as: "refunds_fit" },
        });
        await expect(kit.decisions(sent)).resolves.toHaveLength(2);
      }));

    it("leaves a total alone that was told before the failure or still fits", () =>
      inTx(db, async () => {
        const f = await charged();
        const id = reference("re");
        await refund(f, id, "succeeded", 1);
        const first = await total(f, 4000, 1);
        await refund(f, reference("re"), "succeeded", 5, { amount: 1000 });
        const low = await total(f, 1000, 6);

        expect(low.outcome).toBe("waiting_for_evidence");
        await refund(f, id, "failed", 4);
        await ended(first.id, "explained");
        await ended(low.id, "explained");
      }));

    it("doesn't touch an ended total that never needed the failed refund", () =>
      inTx(db, async () => {
        const f = await charged();
        const other = reference("re");
        await refund(f, reference("re"), "succeeded", 1);
        await refund(f, other, "pending", 1, { amount: 1000 });
        const { id } = await total(f, 4000, 3);
        await ended(id, "explained");
        const before = await kit.event(id);
        await refund(f, other, "failed", 2, { amount: 1000 });
        await expect(kit.event(id)).resolves.toEqual(before);
      }));

    it("leaves a total settled that was told before the failure", () =>
      inTx(db, async () => {
        const { f, id, sent } = await hidden(true);
        await refund(f, id, "failed", 6);
        await expect(kit.event(sent)).resolves.toMatchObject({
          status: "ignored",
          outcome: { settled_as: "already_recorded" },
        });
      }));

    it("preserves the earlier decision only until the failure moves before the total", () =>
      inTx(db, async () => {
        const { f, id, sent } = await hidden(true);
        const decisions = await kit.decisions(sent);
        await refund(f, id, "failed", 6);
        await expect(kit.event(sent)).resolves.toMatchObject({
          status: "ignored",
        });

        const next = await stop(await total(f, 4000, 3));
        const { message } = await kit.stopped(f.finance, next);
        expect(message.settle).toBe("refunds_fit");

        await refund(f, id, "failed", 2);
        const back = await kit.stopped(f.finance, sent);
        expect(back.message.returnedBy?.amount).toBe(4000);
        await expect(kit.decisions(sent)).resolves.toEqual(decisions);
      }));

    it("keeps a settled total whose paid refund only was on its way by then", () =>
      inTx(db, async () => {
        const { f, sent } = await hidden(true);
        const other = reference("re");
        await refund(f, other, "succeeded", 4, { amount: 1000 });
        await refund(f, other, "failed", 5, { amount: 1000 });
        const late = reference("re");
        await refund(f, late, "pending", 2, { amount: 500 });
        await refund(f, late, "failed", 2, { amount: 500 });
        await expect(kit.event(sent)).resolves.toMatchObject({
          status: "ignored",
          outcome: { settled_as: "already_recorded" },
        });
      }));
  });

  describe("a total that only some of the known refunds fit", () => {
    type Told = readonly [amount: number, last: string, made: number];

    async function stoppedAt(cents: number, second: number, told: Told[]) {
      const f = await charged();

      for (const [amount, last, made] of told) {
        const id = reference("re");
        await refund(f, id, "pending", made, { amount });

        if (last !== "pending") {
          await refund(f, id, last, made + 1, { amount });
        }
      }

      return { f, sent: await stop(await total(f, cents, second)) };
    }

    it.each([
      [
        "one that failed beside one that was paid",
        6000,
        [
          [4000, "failed", 1],
          [2000, "succeeded", 3],
        ],
        [
          [4000, "failed"],
          [2000, "confirmed"],
        ],
      ],
      [
        "one still on its way",
        3000,
        [
          [4000, "succeeded", 1],
          [3000, "pending", 3],
        ],
        [[3000, "pending"]],
      ],
    ] as const)("is a person's own decision: %s", (_, cents, told, counted) =>
      inTx(db, async () => {
        const { f, sent } = await stoppedAt(cents, 9, [...told]);
        const seen = await kit.stopped(f.finance, sent);

        expect(seen.message).toMatchObject({
          cause: "total_incomplete",
          settle: "refunds_fit",
          countedRefunds: counted.map(([amount, state]) => ({
            amount,
            state,
          })),
        });
        await expect(
          kit.settle(f.finance, seen, "already_recorded"),
        ).resolves.toMatchObject({
          ok: false,
          hint: "PARKED_MESSAGE_HOLDS_MONEY",
        });
        answerOf(await kit.settle(f.finance, seen));
        await expect(kit.event(sent)).resolves.toMatchObject({
          status: "ignored",
          outcome: { settled_as: "refunds_fit" },
        });
      }),
    );

    it.each([
      [
        "one refund and a pair both add up to the total",
        4000,
        [
          [4000, "failed", 1],
          [1000, "failed", 2],
          [3000, "failed", 3],
        ],
      ],
      [
        "either of two refunds in different states fits",
        2000,
        [
          [2000, "failed", 3],
          [2000, "pending", 1],
        ],
      ],
      [
        "two refunds look the same even though both are needed",
        4000,
        [
          [2000, "failed", 1],
          [2000, "failed", 3],
        ],
      ],
      [
        "a later refund looks just like the only one that fits",
        4000,
        [
          [4000, "failed", 1],
          [4000, "failed", 20],
        ],
      ],
    ] as const)("refuses to choose when %s", (_, cents, told) =>
      inTx(db, async () => {
        const { f, sent } = await stoppedAt(cents, 9, [...told]);
        const seen = await kit.stopped(f.finance, sent);
        const before = await kit.event(sent);

        await expect(
          kit.settle(f.finance, seen, "refunds_fit"),
        ).resolves.toMatchObject({
          ok: false,
          hint: "PARKED_MESSAGE_HOLDS_MONEY",
        });
        expect(seen.message.settle).toBeUndefined();
        expect(seen.message).not.toHaveProperty("countedRefunds");
        expect(seen.message).not.toHaveProperty("otherRefunds");
        await expect(kit.event(sent)).resolves.toEqual(before);
        await expect(kit.decisions(sent)).resolves.toEqual([]);
      }),
    );

    it("refuses a match when another refund has no recorded amount", () =>
      inTx(db, async () => {
        const { f, sent } = await stoppedAt(4000, 9, [
          [4000, "failed", 1],
          [1000, "failed", 2],
        ]);

        const changed = await db.query(
          "update private.gift_refunds set amount=null where tenant_id=$1 and donation_id=$2 and amount=1000",
          [f.A.tenant, f.id],
        );

        expect(changed.rowCount).toBe(1);
        const seen = await kit.stopped(f.finance, sent);

        await expect(
          kit.settle(f.finance, seen, "refunds_fit"),
        ).resolves.toMatchObject({
          ok: false,
          hint: "PARKED_MESSAGE_HOLDS_MONEY",
        });
        expect(seen.message.settle).toBeUndefined();
        await expect(kit.decisions(sent)).resolves.toEqual([]);
      }));

    it("rejects a previously unique choice when a second set comes to light", () =>
      inTx(db, async () => {
        const { f, sent } = await stoppedAt(4000, 9, [
          [4000, "failed", 1],
          [1000, "failed", 2],
        ]);

        const seen = await kit.stopped(f.finance, sent);

        expect(seen.message.settle).toBe("refunds_fit");
        await refund(f, reference("re"), "pending", 3, { amount: 3000 });
        await expect(kit.settle(f.finance, seen)).resolves.toMatchObject({
          ok: false,
          hint: "PARKED_GENERATION_CHANGED",
        });
        const current = await kit.stopped(f.finance, sent);

        expect(current.message.settle).toBeUndefined();
        await expect(kit.decisions(sent)).resolves.toEqual([]);
      }));

    it("binds the decision to the actual refunds without showing their references", () =>
      inTx(db, async () => {
        const f = await charged();
        const sent = await stop(await total(f, 4000, 9));
        const first = reference("re");
        const second = reference("re");

        await db.query("savepoint before_refund");
        await refund(f, first, "pending", 1);
        const seen = await kit.stopped(f.finance, sent);

        await db.query("rollback to savepoint before_refund");
        await refund(f, second, "pending", 1);
        const current = await kit.stopped(f.finance, sent);

        expect(seen.message.settle).toBe("refunds_fit");
        expect(current.message.settle).toBe("refunds_fit");
        expect(current.message.countedRefunds).toEqual(
          seen.message.countedRefunds,
        );
        expect(JSON.stringify(seen.message)).not.toContain(first);
        expect(JSON.stringify(current.message)).not.toContain(second);
        await expect(kit.settle(f.finance, seen)).resolves.toMatchObject({
          ok: false,
          hint: "PARKED_GENERATION_CHANGED",
        });
        await expect(kit.decisions(sent)).resolves.toEqual([]);
        answerOf(await kit.settle(f.finance, current));
      }));

    it("also names the refunds of the payment that it doesn't count", () =>
      inTx(db, async () => {
        const { f, sent } = await stoppedAt(4000, 9, [
          [1000, "failed", 2],
          [4000, "failed", 4],
        ]);

        const before = await kit.stopped(f.finance, sent);
        await refund(f, reference("re"), "succeeded", 20, { amount: 3000 });
        await refund(f, reference("re"), "pending", 21, {
          amount: 500,
          charge: reference("ch"),
        });
        const { message } = await kit.stopped(f.finance, sent);

        const days = (all: { on?: string }[] | undefined) =>
          all?.map(({ on }) => Date.parse(on ?? ""));

        expect(message).toMatchObject({
          settle: "refunds_fit",
          countedRefunds: [{ amount: 4000, state: "failed" }],
          otherRefunds: [
            { amount: 1000, state: "failed" },
            { amount: 3000, state: "confirmed" },
            { amount: 500, state: "pending" },
          ],
        });
        expect(days(message.countedRefunds)).toEqual([at(4)]);
        expect(days(message.otherRefunds)).toEqual([at(2), at(20), at(21)]);
        await expect(kit.settle(f.finance, before)).resolves.toMatchObject({
          ok: false,
          hint: "PARKED_GENERATION_CHANGED",
        });
        await hideAmounts();
        const hidden = await kit.stopped(f.finance, sent);

        expect(days(hidden.message.otherRefunds)).toEqual([
          at(2),
          at(20),
          at(21),
        ]);
        expect(JSON.stringify(hidden.message)).not.toContain('"amount"');
      }));

    it("is never ended by Giving, also on a new try", () =>
      inTx(db, async () => {
        const { f, sent } = await stoppedAt(4000, 9, [[4000, "failed", 1]]);
        await kit.retry(f.finance, await kit.stopped(f.finance, sent));
        await kit.run(sent);
        const again = await kit.stopped(f.finance, sent);

        expect(again.message.settle).toBe("refunds_fit");
      }));

    it.each([
      ["no set of them fits", 6500, 9],
      ["one of them came only after it", 6000, 2],
    ])("stays with support when %s", (_, cents, second) =>
      inTx(db, async () => {
        const { f, sent } = await stoppedAt(cents, second, [
          [4000, "failed", 1],
          [2000, "failed", 5],
        ]);

        const { message } = await kit.stopped(f.finance, sent);

        expect(message.settle).toBeUndefined();
        expect(message).not.toHaveProperty("countedRefunds");
      }),
    );

    it.each([
      [12, "refunds_fit"],
      [13, undefined],
    ])("tries %i refunds of one charge: %s", (count, settle) =>
      inTx(db, async () => {
        const told = Array.from(
          { length: count },
          (_, index) => [100 + index, "failed", index * 2 + 1] as const,
        );

        const { f, sent } = await stoppedAt(303, 60, told);
        const { message } = await kit.stopped(f.finance, sent);

        expect(message.settle).toBe(settle);
      }),
    );

    it.each(["amount", "currency"])(
      "refuses both the old and the new view when the organization hides the %s",
      (field) =>
        inTx(db, async () => {
          const { f, sent } = await stoppedAt(4000, 9, [
            [4000, "failed", 1],
            [1000, "failed", 3],
          ]);

          const visible = await kit.stopped(f.finance, sent);

          expect(visible.message.settle).toBe("refunds_fit");
          await db.query(
            "update public.field_policies set visible=false where surface='mission_control' and record_type='donations' and field_key=$1",
            [field],
          );
          const hidden = await kit.stopped(f.finance, sent);

          await expect(kit.settle(f.finance, visible)).resolves.toMatchObject({
            ok: false,
            hint: "PARKED_GENERATION_CHANGED",
          });
          await expect(
            kit.settle(f.finance, hidden, "refunds_fit"),
          ).resolves.toMatchObject({
            ok: false,
            hint: "PARKED_MESSAGE_HOLDS_MONEY",
          });
          expect(hidden.message).not.toHaveProperty(field);
          expect(hidden.message.settle).toBeUndefined();
          await expect(kit.decisions(sent)).resolves.toEqual([]);
        }),
    );

    it("names the days and not the amounts when the organization hides the amount", () =>
      inTx(db, async () => {
        const { f, sent } = await stoppedAt(4000, 9, [[4000, "failed", 1]]);
        await hideAmounts();
        const { message } = await kit.stopped(f.finance, sent);

        expect(message.countedRefunds).toMatchObject([{ state: "failed" }]);
        expect(message.countedRefunds).not.toMatchObject([{ amount: 4000 }]);
        expect(message.settle).toBeUndefined();
      }));
  });

  const member = { object: "refund", status: "succeeded", currency: "usd" };

  const listWith = (
    f: Payment,
    ...others: Parameters<typeof kit.deliver>[2][]
  ) =>
    kit.deliver(
      f,
      "charge.refunded",
      {
        object: "charge",
        id: f.charge,
        amount_refunded: 5000,
        refunds: {
          has_more: false,
          data: [{ ...member, id: reference("re"), amount: 1000 }, ...others],
        },
      },
      { created: AT + 1 },
    );

  it.each([
    ["another currency", { currency: "eur" }],
    ["a different payment", { payment_intent: paymentIntent() }],
    ["another mode", { livemode: true }],
    ["a different object", { object: "charge" }],
    ["an invalid amount", { amount: 4000.5 }],
    ["an unknown status", { status: "unknown" }],
    ["an unknown request", { metadata: { asym_operation: "unknown" } }],
  ] as const)(
    "doesn't backdate a later confirmation to a list that rejected the refund for %s",
    (_, rejected) =>
      inTx(db, async () => {
        const f = await charged();
        const id = reference("re");

        const listed = await listWith(f, {
          ...member,
          id,
          amount: 4000,
          ...rejected,
        });

        expect(listed.outcome).toBe("needs_review");
        await expect(kit.money(f)).resolves.toMatchObject({ refunded: 1000 });
        await refund(f, id, "succeeded", 10);
        await expect(kit.money(f)).resolves.toMatchObject({ refunded: 5000 });

        const early = await stop(await total(f, 5000, 3));
        const { message } = await kit.stopped(f.finance, early);

        expect(message.cause).toBe("total_incomplete");
        expect(message.settle).toBeUndefined();
        await ended((await total(f, 1000, 3)).id, "explained");
        await ended((await total(f, 5000, 10)).id, "explained");
      }),
  );

  it("keeps a pending member without taking a rejected success for the same refund in that list", () =>
    inTx(db, async () => {
      const f = await charged();
      const detail = { ...member, id: reference("re"), amount: 4000 };

      const listed = await listWith(
        f,
        { ...detail, status: "pending" },
        { ...detail, metadata: { asym_operation: "unknown" } },
      );

      expect(listed.outcome).toBe("needs_review");
      await refund(f, detail.id, "succeeded", 10);
      const early = await stop(await total(f, 5000, 3));
      const { message } = await kit.stopped(f.finance, early);

      expect(message.settle).toBe("already_recorded");
    }));

  it("doesn't count a matching refund that exceeded the gift balance when the list arrived", () =>
    inTx(db, async () => {
      const f = await charged();
      const prior = reference("re");
      const id = reference("re");
      await refund(f, prior, "succeeded", 0, { amount: 6000 });
      const listed = await listWith(f, { ...member, id, amount: 4000 });

      expect(listed.outcome).toBe("needs_review");
      await expect(kit.money(f)).resolves.toMatchObject({ refunded: 7000 });
      await refund(f, prior, "failed", 2, { amount: 6000, made: 0 });
      await refund(f, id, "succeeded", 10);
      await expect(kit.money(f)).resolves.toMatchObject({ refunded: 5000 });
      expect((await total(f, 5000, 3)).outcome).toBe("waiting_for_evidence");
    }));

  it("doesn't let a member of another charge's list claim this charge", () =>
    inTx(db, async () => {
      const f = await charged();

      await listWith(
        { ...f, charge: reference("ch") },
        { ...member, id: reference("re"), amount: 4000, charge: f.charge },
      );

      expect((await total(f, 4000, 3)).outcome).toBe("waiting_for_evidence");
    }));

  it("keeps an accepted list as evidence between a pending refund and its later failure", () =>
    inTx(db, async () => {
      const f = await charged();
      const id = reference("re");
      await refund(f, id, "pending", 0);

      const listed = await listWith(f, {
        ...member,
        id,
        amount: 4000,
        payment_intent: f.pi,
        livemode: false,
        charge: f.charge,
      });

      await expect(kit.event(listed.id)).resolves.toMatchObject({
        status: "processed",
      });
      await refund(f, id, "failed", 5, { made: 0 });
      await ended((await total(f, 5000, 3)).id, "explained");
    }));

  describe("checking the time and source of the refund", () => {
    const entry = (f: Gift, id: string, status: string, amount = 4000) => ({
      ...member,
      payment_intent: f.pi,
      charge: f.charge,
      id,
      status,
      created: AT + 1,
      amount,
    });

    async function bothSuccesses(
      f: Gift,
      id: string,
      amount: number,
      missingFirst: boolean,
    ) {
      const partial = () =>
        kit.deliver(
          f,
          "refund.updated",
          {
            object: "refund",
            status: "succeeded",
            charge: f.charge,
            id,
            amount,
          },
          { created: AT + 2 },
        );

      const complete = () =>
        kit.deliver(f, "refund.created", entry(f, id, "succeeded", amount), {
          created: AT + 2,
        });

      for (const send of missingFirst
        ? [partial, complete]
        : [complete, partial]) {
        expect((await send()).outcome).toBe("applied");
      }
    }

    it.each([false, true])(
      "uses the creation time on one of two successes in the next second (missing first: %s)",
      (missingFirst) =>
        inTx(db, async () => {
          const f = await charged();
          const id = reference("re");
          await refund(f, id, "failed", 6, { made: 1 });
          const sent = await total(f, 4000, 1);
          expect(sent.outcome).toBe("waiting_for_evidence");
          await bothSuccesses(f, id, 4000, missingFirst);
          await ended(sent.id, "explained");
        }),
    );

    it.each([false, true])(
      "reopens the smaller total after two successes in the next second (missing first: %s)",
      (missingFirst) =>
        inTx(db, async () => {
          const f = await charged();
          const id = reference("re");
          await refund(f, reference("re"), "succeeded", 1, { made: 1 });
          const sent = await total(f, 4000, 1);
          await ended(sent.id, "explained");
          await refund(f, id, "failed", 6, { amount: 2000, made: 1 });
          await bothSuccesses(f, id, 2000, missingFirst);
          await expect(kit.event(sent.id)).resolves.toMatchObject({
            status: "deferred",
            outcome: { outcome: "needs_review" },
          });
          const { message } = await kit.stopped(f.finance, sent.id);
          expect(message.cause).toBe("total_incomplete");
        }),
    );

    async function settleIfOffered(f: Gift, id: string) {
      const seen = await kit.stopped(f.finance, id);

      if (seen.message.settle === "already_recorded") {
        answerOf(await kit.settle(f.finance, seen, "already_recorded"));
      }
    }

    it.each([
      ["another mode", { livemode: true }],
      ["an unknown request", { metadata: { asym_operation: "unknown" } }],
    ] as const)(
      "settling a list cannot backdate failure from a member rejected for %s",
      (_, bad) =>
        inTx(db, async () => {
          const f = await charged();
          const paid = reference("re");
          const other = reference("re");
          await refund(f, paid, "succeeded", 1, { made: 1 });
          await refund(f, other, "succeeded", 1, { amount: 1000, made: 1 });
          const sent = await total(f, 5000, 3);
          await refund(f, paid, "failed", 5, { made: 1 });
          await ended(sent.id, "explained");

          const rejected = await total(f, 1000, 2, f.charge, {
            refunds: {
              has_more: false,
              data: [
                { ...entry(f, paid, "failed"), ...bad },
                entry(f, other, "succeeded", 1000),
              ],
            },
          });

          expect(rejected.outcome).toBe("needs_review");
          await ended(sent.id, "explained");
          await settleIfOffered(f, rejected.id);

          const failure = await db.query(
            `select extract(epoch from e.event_created_at)::int - $3 as second
           from private.gift_refunds r join public.stripe_connect_events e
             on e.tenant_id=r.tenant_id and e.id=r.earliest_failure_event_id
          where r.tenant_id=$1 and r.refund_id=$2`,
            [f.A.tenant, paid, AT],
          );

          expect.soft(failure.rows).toEqual([{ second: 5 }]);
          await ended(sent.id, "explained");
        }),
    );

    it("settling a rejected success preserves the only accepted success in a partial list", () =>
      inTx(db, async () => {
        const f = await charged();
        const id = reference("re");
        await refund(f, id, "pending", 1, { made: 1 });
        await refund(f, id, "failed", 6, { made: 1 });
        const success = entry(f, id, "succeeded");

        const valid = await total(f, 4000, 3, f.charge, {
          refunds: { has_more: true, data: [success] },
        });

        expect(valid.outcome).toBe("waiting_for_evidence");
        const sent = await total(f, 4000, 4);
        await ended(sent.id, "explained");

        const rejected = await total(f, 4000, 2, f.charge, {
          refunds: { has_more: false, data: [{ ...success, livemode: true }] },
        });

        expect(rejected.outcome).toBe("needs_review");
        await ended(sent.id, "explained");
        await settleIfOffered(f, rejected.id);
        await ended(sent.id, "explained");
      }));

    it("never posts a member of a complete list when the charge contradicts the event mode", () =>
      inTx(db, async () => {
        const f = await charged({ post: true });
        const before = await kit.money(f);

        const sent = await total(f, 4000, 1, f.charge, {
          livemode: true,
          refunds: {
            has_more: false,
            data: [entry(f, reference("re"), "succeeded")],
          },
        });

        expect.soft(sent.outcome).toBe("needs_review");
        await expect(kit.money(f)).resolves.toEqual(before);
      }));

    it.each([false, true])(
      "accepts the success naming the charge in the same second (missing charge first: %s)",
      (missingFirst) =>
        inTx(db, async () => {
          const f = await charged();
          const id = reference("re");

          const send = (
            status: string,
            second: number,
            identified: boolean,
          ) => {
            const evidence = {
              ...member,
              id,
              amount: 4000,
              status,
              created: AT + 1,
            };

            return kit.deliver(
              f,
              "refund.updated",
              identified ? { ...evidence, charge: f.charge } : evidence,
              { created: AT + second },
            );
          };

          await send("failed", 6, false);
          const sent = await total(f, 4000, 1);
          await expect(kit.event(sent.id)).resolves.toMatchObject({
            status: "deferred",
          });
          await send("succeeded", 2, !missingFirst);
          await send("succeeded", 2, missingFirst);
          await ended(sent.id, "explained");
        }),
    );

    it.each([false, true])(
      "uses the only charge named by two successes without creation times in the total's second (missing charge first: %s)",
      (missingFirst) =>
        inTx(db, async () => {
          const f = await charged();
          const id = reference("re");
          await kit.refund(f, { id, status: "failed" }, AT + 6);
          const sent = await stop(await total(f, 4000, 2));

          for (const missing of [missingFirst, !missingFirst]) {
            const paid = await kit.refund(
              f,
              missing ? { id } : { id, charge: f.charge },
              AT + 2,
            );

            expect(paid.outcome).toBe("applied");
          }

          await ended(sent, "explained");
        }),
    );

    it.each([false, true])(
      "combines the charge and date from complementary successes (date first: %s)",
      (dateFirst) =>
        inTx(db, async () => {
          const f = await charged();
          const id = reference("re");
          await kit.refund(f, { id, status: "failed" }, AT + 6);
          const sent = await stop(await total(f, 4000, 1));

          for (const dated of [dateFirst, !dateFirst]) {
            const paid = await kit.refund(
              f,
              dated ? { id, created: AT + 1 } : { id, charge: f.charge },
              AT + 2,
            );

            expect(paid.outcome).toBe("applied");
          }

          await ended(sent, "explained");
        }),
    );

    it("leaves a charge whose mode contradicts the event open", () =>
      inTx(db, async () => {
        const f = await charged();
        await refund(f, reference("re"), "succeeded", 1, { made: 1 });
        const sent = await total(f, 4000, 1, f.charge, { livemode: true });
        await expect(kit.event(sent.id)).resolves.toMatchObject({
          status: "deferred",
        });
      }));

    it.each([false, true])(
      "a charge in the wrong mode cannot cover another total (earlier total first: %s)",
      (earlyFirst) =>
        inTx(db, async () => {
          const f = await charged();
          await kit.deliver(
            f,
            "refund.updated",
            { ...entry(f, reference("re"), "succeeded"), created: AT + 3 },
            { created: AT + 3 },
          );
          const early = earlyFirst ? await total(f, 2000, 1) : null;
          const later = await total(f, 4000, 4, f.charge, { livemode: true });
          const id = early?.id ?? (await total(f, 2000, 1)).id;
          await expect
            .soft(kit.event(id))
            .resolves.toMatchObject({ status: "deferred" });
          await expect(kit.event(later.id)).resolves.toMatchObject({
            status: "deferred",
          });
        }),
    );

    it.each([true, false])(
      "keeps a decision before a later failure and reopens it on an earlier failure (settled before upgrade: %s)",
      (settledBeforeUpgrade) =>
        inTx(db, async () => {
          if (settledBeforeUpgrade) {
            await db.query(
              `${sqlOf(`rollback_${migration}`)}\nRESET search_path;`,
            );
          }

          const f = await charged();
          const id = reference("re");
          await refund(f, id, "pending", 1, { made: 1 });
          await refund(f, id, "succeeded", 5, { made: 1 });
          const sent = await total(f, 4000, 3);
          await stop(sent);
          const seen = await kit.stopped(f.finance, sent.id);
          expect(seen.message.settle).toBe("already_recorded");
          answerOf(await kit.settle(f.finance, seen));

          if (settledBeforeUpgrade) {
            await upgrade();
          }

          await expect(kit.event(sent.id)).resolves.toMatchObject({
            status: "ignored",
          });
          await refund(f, id, "failed", 6, { made: 1 });
          await expect.soft(kit.event(sent.id)).resolves.toMatchObject({
            status: "ignored",
            outcome: { settled_as: "already_recorded" },
          });
          await refund(f, id, "failed", 2, { made: 1 });
          const { message } = await kit.stopped(f.finance, sent.id);
          expect(Date.parse(message.returnedBy?.failedAt ?? "")).toBe(
            (AT + 2) * 1000,
          );
          await expect(kit.decisions(sent.id)).resolves.toHaveLength(1);
        }),
    );
  });

  it("excludes a success still waiting for reduction at a legacy decision", () =>
    inTx(db, async () => {
      await db.query(`${sqlOf(`rollback_${migration}`)}\nRESET search_path;`);
      const f = await charged();
      const pending = reference("re");
      const id = reference("re");
      await refund(f, id, "pending", 1, { made: 1 });
      await refund(f, id, "succeeded", 5, { made: 1 });

      const waiting = await kit.send(
        f,
        "refund.updated",
        {
          ...member,
          id: pending,
          amount: 2000,
          charge: f.charge,
          created: AT + 1,
        },
        { created: AT + 5 },
      );

      const sent = await stop(await total(f, 4000, 3));
      const seen = await kit.stopped(f.finance, sent);
      expect(seen.message.settle).toBe("already_recorded");
      answerOf(await kit.settle(f.finance, seen));
      await upgrade();
      await refund(f, pending, "failed", 6, { amount: 2000, made: 1 });
      expect((await kit.run(waiting)).outcome).toBe("applied");
      await expect(kit.event(sent)).resolves.toMatchObject({
        status: "ignored",
        outcome: { settled_as: "already_recorded" },
      });
    }));

  describe("keeping the evidence of each signed refund", () => {
    const settled = {
      status: "ignored",
      outcome: { settled_as: "already_recorded" },
    };

    const listedTotal = (
      f: Payment,
      cents: number,
      second: number,
      refunds: Parameters<typeof kit.deliver>[2],
    ) =>
      kit.deliver(
        f,
        "charge.refunded",
        {
          object: "charge",
          id: f.charge,
          amount: 10_000,
          amount_refunded: cents,
          refunds,
        },
        { created: AT + second },
      );

    it.each([
      ["retried", { status: "processed", outcome: { outcome: "applied" } }],
      ["settled as already recorded", settled],
    ] as const)(
      "reopens the total when the late success is %s after the failure",
      (action, result) =>
        inTx(db, async () => {
          const f = await charged();
          const id = reference("re");
          await refund(f, reference("re"), "succeeded", 1);
          const sent = await total(f, 4000, 1);
          await ended(sent.id, "explained");
          await refund(f, id, "failed", 6, { amount: 2000, made: 1 });

          const told = await kit.send(
            f,
            "refund.updated",
            {
              ...member,
              id,
              charge: f.charge,
              amount: 2000,
              created: AT + 1,
            },
            { created: AT + 2 },
          );

          await kit.deadLetter(told);
          const seen = await kit.stopped(f.finance, told);
          expect(seen.message.settle).toBe("already_recorded");
          await ended(sent.id, "explained");

          if (action === "retried") {
            answerOf(await kit.retry(f.finance, seen));
            await kit.read(told);
            await kit.run(told);
          } else {
            answerOf(await kit.settle(f.finance, seen, "already_recorded"));
          }

          await expect(kit.event(told)).resolves.toMatchObject(result);
          await expect(open(f)).resolves.toBe(1);
          const { message } = await kit.stopped(f.finance, sent.id);
          expect(message.cause).toBe("total_incomplete");
          expect(message.returnedBy?.amount).toBe(2000);
          expect(Date.parse(message.returnedBy?.failedAt ?? "")).toBe(at(6));
        }),
    );

    it("keeps a success that replaced an equal failed refund in the same list", () =>
      inTx(db, async () => {
        const f = await charged();
        const first = reference("re");
        const second = reference("re");
        await refund(f, first, "succeeded", 1);
        await refund(f, second, "pending", 1);
        await expect(kit.money(f)).resolves.toMatchObject({ refunded: 4000 });

        const detail = {
          ...member,
          amount: 4000,
          created: AT + 1,
          charge: f.charge,
          payment_intent: f.pi,
        };

        const listed = await listedTotal(f, 4000, 2, {
          has_more: false,
          data: [
            { ...detail, id: first, status: "failed" },
            { ...detail, id: second },
          ],
        });

        await expect(kit.event(listed.id)).resolves.toMatchObject({
          status: "processed",
        });
        await expect(kit.money(f)).resolves.toMatchObject({ refunded: 4000 });
        const sent = await total(f, 4000, 3);
        await ended(sent.id, "explained");

        await refund(f, second, "failed", 6, { made: 1 });

        await expect(kit.money(f)).resolves.toMatchObject({ refunded: 0 });
        await ended(sent.id, "explained");
        await expect(open(f)).resolves.toBe(0);
      }));

    it("keeps an earlier total covered after a person settles a later incomplete list", () =>
      inTx(db, async () => {
        const f = await charged();
        const early = await total(f, 4000, 1);
        expect(early.outcome).toBe("waiting_for_evidence");
        const id = reference("re");
        await refund(f, reference("re"), "succeeded", 3);
        await refund(f, id, "succeeded", 3, { amount: 2000 });

        const listed = await listedTotal(f, 6000, 4, {
          has_more: true,
          data: [
            {
              ...member,
              id,
              amount: 2000,
              created: AT + 3,
              charge: f.charge,
              payment_intent: f.pi,
            },
          ],
        });

        const seen = await kit.stopped(f.finance, await stop(listed));
        expect(seen.message.settle).toBe("already_recorded");
        await ended(early.id, "covered");
        answerOf(await kit.settle(f.finance, seen, "already_recorded"));
        await ended(early.id, "covered");

        const pending = await refund(f, reference("re"), "pending", 10, {
          amount: 1000,
        });

        expect(pending.outcome).toBe("applied");
        await expect(kit.event(listed.id)).resolves.toMatchObject(settled);
        await expect(kit.money(f)).resolves.toMatchObject({ refunded: 6000 });
        await ended(early.id, "covered");
        await expect(open(f)).resolves.toBe(0);
      }));

    it("keeps a known failure out of a settled total when an unrelated refund starts", () =>
      inTx(db, async () => {
        const f = await charged();
        const failed = reference("re");
        const paid = reference("re");
        await refund(f, failed, "pending", 1, { amount: 2000 });
        await refund(f, paid, "pending", 1);
        await refund(f, failed, "succeeded", 5, { amount: 2000, made: 1 });
        await refund(f, paid, "succeeded", 5, { made: 1 });
        await expect(kit.money(f)).resolves.toMatchObject({ refunded: 6000 });
        await refund(f, failed, "failed", 6, { amount: 2000, made: 1 });
        await expect(kit.refundRows(f)).resolves.toEqual([
          { refund_id: failed, amount: 2000, state: "failed" },
          { refund_id: paid, amount: 4000, state: "confirmed" },
        ]);

        const sent = await stop(await total(f, 4000, 3));
        const seen = await kit.stopped(f.finance, sent);
        expect(seen.message.settle).toBe("already_recorded");
        answerOf(await kit.settle(f.finance, seen, "already_recorded"));
        await expect(kit.event(sent)).resolves.toMatchObject(settled);
        await expect(kit.row(f.finance, sent)).resolves.toBeUndefined();

        const pending = await refund(f, reference("re"), "pending", 10, {
          amount: 1000,
        });

        expect(pending.outcome).toBe("applied");
        await expect(kit.money(f)).resolves.toMatchObject({ refunded: 4000 });
        await expect(kit.decisions(sent)).resolves.toMatchObject([
          { generation: seen.generation, actor_user_id: f.finance.user },
        ]);
        await expect.soft(kit.event(sent)).resolves.toMatchObject(settled);
        await expect.soft(kit.row(f.finance, sent)).resolves.toBeUndefined();
        await expect(kit.tasks(sent)).resolves.not.toContainEqual(
          expect.objectContaining({ status: "open" }),
        );
      }));
  });
});
