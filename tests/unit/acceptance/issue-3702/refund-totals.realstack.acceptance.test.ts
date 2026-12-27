import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  asCaller,
  endClean,
  giftIntake,
  giftOf,
  IN_MIGRATE_JOB,
  inTx,
  outcomeOf,
  paymentIntent,
  storeEvent,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRow, readStagedGift } from "../issue-2681/postgres-result";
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
  ) =>
    await kit.deliver(
      f,
      "charge.refunded",
      { object: "charge", id: charge, amount: 10_000, amount_refunded: cents },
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

      it("puts back a settled total that itself tells the earlier failure in an incomplete list", () =>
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
                has_more: true,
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
        }));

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
      [
        "the set that leaves the fewest out",
        4000,
        [
          [4000, "failed", 1],
          [1000, "failed", 2],
          [3000, "failed", 3],
        ],
        [
          [1000, "failed"],
          [3000, "failed"],
        ],
      ],
      [
        "the earlier of two equal ones",
        2000,
        [
          [2000, "failed", 3],
          [2000, "pending", 1],
        ],
        [[2000, "pending"]],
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
          (_, index) => [100, "failed", index * 2 + 1] as const,
        );

        const { f, sent } = await stoppedAt(300, 60, told);
        const { message } = await kit.stopped(f.finance, sent);

        expect(message.settle).toBe(settle);
      }),
    );

    it("names the days and not the amounts when the organization hides the amount", () =>
      inTx(db, async () => {
        const { f, sent } = await stoppedAt(4000, 9, [[4000, "failed", 1]]);
        await hideAmounts();
        const { message } = await kit.stopped(f.finance, sent);

        expect(message.countedRefunds).toMatchObject([{ state: "failed" }]);
        expect(message.countedRefunds).not.toMatchObject([{ amount: 4000 }]);
      }));
  });
});
