import { describe, expect, it, test } from "vitest";
import { z } from "zod";
import {
  ADMIN_URL,
  giftIntake,
  IN_MIGRATE_JOB,
  inTx,
  paymentIntent,
  storeEvent,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRow } from "../issue-2681/postgres-result";
import { answerOf, reference } from "./settle-message-harness";

import { AT, refundTotalKit } from "./refund-total-harness";

const OTHER_MESSAGES = 20_000;
const MOST_ROWS = OTHER_MESSAGES / 4;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("a refund total without a list of refunds", () => {
  const {
    db,
    kit,
    charged,
    refund,
    at,
    total,
    stop,
    ended,
    allowPosting,
    postGift,
    open,
  } = refundTotalKit();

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
              made: 1,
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

  it.each([true, false])(
    "keeps a total open across contradictory creation times (later message first: %s)",
    (laterFirst) =>
      inTx(db, async () => {
        const f = await charged();
        const id = reference("re");
        const times = laterFirst ? [5, 1] : [1, 5];

        for (const second of times) {
          await refund(f, id, "succeeded", second, {
            made: second === 5 ? 4 : 1,
          });
        }

        expect((await total(f, 4000, 2)).outcome).toBe("waiting_for_evidence");
      }),
  );

  it.each([true, false])(
    "remembers conflicting charges after an uncharged success (other charge first: %s)",
    (otherFirst) =>
      inTx(db, async () => {
        const f = await charged();
        const id = reference("re");
        const other = reference("ch");
        await kit.refund(f, { id, created: AT + 1 }, AT + 1);

        for (const second of otherFirst ? [3, 2] : [2, 3]) {
          await refund(f, id, "succeeded", second, {
            charge: second === 3 ? other : f.charge,
            made: 1,
          });
        }

        expect((await total(f, 4000, 4)).outcome).toBe("waiting_for_evidence");
      }),
  );

  it("reopens an explained total when a later success contradicts the creation time", () =>
    inTx(db, async () => {
      const f = await charged();
      const id = reference("re");
      await refund(f, id, "succeeded", 1);
      const sent = await total(f, 4000, 2);
      await ended(sent.id, "explained");
      await refund(f, id, "succeeded", 5, { made: 4 });
      expect((await kit.event(sent.id)).status).toBe("deferred");
    }));

  it("keeps a charge conflict visible after further successes without growing the evidence indefinitely", () =>
    inTx(db, async () => {
      const f = await charged();
      const id = reference("re");
      await kit.refund(f, { id }, AT + 1);
      await refund(f, id, "succeeded", 2, { made: 1 });
      const sent = await total(f, 4000, 3);
      await ended(sent.id, "explained");

      await refund(f, id, "succeeded", 4, { made: 1, charge: reference("ch") });
      expect((await kit.event(sent.id)).status).toBe("deferred");

      for (let second = 5; second <= 10; second++) {
        await refund(f, id, "succeeded", second, { made: 1 });
      }

      expect((await kit.event(sent.id)).status).toBe("deferred");
      await expect(kit.money(f)).resolves.toMatchObject({ refunded: 4000 });

      const result = await db.query(
        `select cardinality(success_witness_ids) as n from private.gift_refunds
         where tenant_id=$1 and donation_id=$2 and refund_id=$3`,
        [f.A.tenant, f.id, id],
      );

      expect(readRow(result.rows[0]).n).toBeLessThanOrEqual(4);
    }));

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
});
