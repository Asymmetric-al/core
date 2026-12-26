import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { claim } from "../issue-2681/wp8a-p2r1a-harness";
import {
  ADMIN_URL,
  asCaller,
  endClean,
  enqueue,
  enterAs,
  giftIntake,
  giftOf,
  IN_MIGRATE_JOB,
  inTx,
  outcomeOf,
  paymentIntent,
  role,
  storeEvent,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
} from "../issue-2681/postgres-result";
import { answerOf, reference, settleKit } from "./settle-message-harness";
import type { MessageGift, Staff } from "./settle-message-harness";

const FIRST = 1_700_000_100;

const TOTAL = 1_700_000_200;

const LAST = 1_700_000_300;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("the edges of settling a stopped message", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const kit = settleKit(db);

  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  const showPaidBack = (f: MessageGift, cents: number) =>
    db.query(
      "update public.donations set refund_amount=$2,refunded_at=now() where id=$1",
      [f.id, cents],
    );

  const post = async (id: string) =>
    await kit.post(readStagedGift(await giftOf(db, id)).id);

  const allowPosting = async (who: Staff, side: Side) =>
    outcomeOf(
      await asCaller(
        db,
        who,
        "select public.set_auto_posting_enabled($1,true,'Post eligible gifts') r",
        [side.tenant],
      ),
    );

  async function total(
    f: MessageGift,
    amount: number,
    refunds?: JsonObject,
    created = TOTAL,
  ) {
    const sent = await kit.deliver(
      f,
      "charge.refunded",
      {
        object: "charge",
        id: reference("ch"),
        amount: 10_000,
        amount_refunded: amount,
        ...(refunds && { refunds }),
      },
      { created },
    );

    if (sent.outcome !== "needs_review") {
      await kit.exhaust(sent, "needs_review");
    }

    return sent.id;
  }

  const refundCash = async (f: MessageGift) =>
    readRow(
      (
        await db.query(
          "select exposed::int, needs_review from private.unposted_refund_cash($1,$2,null,null)",
          [f.A.tenant, f.id],
        )
      ).rows[0],
    );

  describe("a gift that shows money paid back without the provider's reference", () => {
    const unexplained = {
      state: "unidentified",
      amount: 4000,
      currency: "usd",
      sameGift: true,
    };

    async function expectKept(who: Staff, id: string) {
      const seen = await kit.stopped(who, id);

      expect(seen.message.settle).toBeUndefined();
      expect(seen.message.core).toEqual(unexplained);
      await expect(
        kit.settle(who, seen, "no_money_moved"),
      ).resolves.toMatchObject({
        ok: false,
        code: "55000",
        hint: "PARKED_MESSAGE_HOLDS_MONEY",
      });
      await expect(kit.event(id)).resolves.toMatchObject({
        status: "deferred",
      });
    }

    it("keeps a failed refund on the list for a gift in the older format", () =>
      inTx(db, async () => {
        const { A, finance } = await kit.organization();
        const f = await kit.olderGift(A, { refunded: 4000 });
        const id = await kit.unmatched(f, "refund", { status: "failed" });

        await expectKept(finance, id);
        await expect(kit.decisions(id)).resolves.toEqual([]);
      }));

    it("keeps a failed refund in another currency on the list", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        await showPaidBack(f, 4000);

        const { id } = await kit.refund(f, {
          status: "failed",
          currency: "eur",
        });

        await expectKept(f.finance, id);
        await expect(kit.decisions(id)).resolves.toEqual([]);
      }));

    it("still settles a won dispute, because that money was never a dispute's", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        await showPaidBack(f, 4000);

        const { id } = await kit.dispute(f, {
          status: "won",
          amount: 12_000,
        });

        const seen = await kit.stopped(f.finance, id);

        expect(seen.message.settle).toBe("no_money_moved");
        answerOf(await kit.settle(f.finance, seen));
      }));
  });

  describe("a refund that failed after its total had stopped", () => {
    it("lets a person settle the total, and the gift posts whole", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference("re");
        await kit.refund(f, { id }, FIRST);
        const stopped = await total(f, 4000);
        await kit.refund(f, { id, status: "failed" }, LAST);

        await expect(kit.refundRows(f)).resolves.toMatchObject([
          { state: "failed" },
        ]);
        await allowPosting(f.admin, f.A);
        await expect(post(f.id)).resolves.toMatchObject({
          outcome: "waiting",
        });
        const seen = await kit.stopped(f.finance, stopped);

        expect(seen.message).toMatchObject({
          cause: "already_recorded",
          settle: "already_recorded",
          core: { state: "failed", amount: 0, currency: "usd" },
        });
        answerOf(await kit.settle(f.finance, seen));
        await expect(post(f.id)).resolves.toMatchObject({ outcome: "posted" });
        await expect(kit.money(f)).resolves.toMatchObject({
          posted: 10_000,
          refunded: 0,
          status: "completed",
        });
      }));

    it.each([
      [
        "was only on its way by then",
        [
          ["pending", FIRST],
          ["failed", LAST],
        ],
      ],
      [
        "was called paid only after it",
        [
          ["pending", FIRST],
          ["succeeded", LAST],
          ["failed", LAST + 100],
        ],
      ],
      [
        "had failed before it",
        [
          ["succeeded", FIRST],
          ["failed", FIRST + 50],
        ],
      ],
    ] as const)(
      "asks for a look at the provider when the refund %s",
      (_, told) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const id = reference("re");
          const stopped = await total(f, 4000);

          for (const [status, created] of told) {
            await kit.refund(f, { id, status, created: FIRST }, created);
          }

          await expect(kit.refundRows(f)).resolves.toMatchObject([
            { state: "failed" },
          ]);
          const seen = await kit.stopped(f.finance, stopped);

          expect(seen.message).toMatchObject({
            cause: "total_incomplete",
            settle: "refunds_fit",
            countedRefunds: [{ amount: 4000, state: "failed" }],
          });
          await expect(
            kit.settle(f.finance, seen, "already_recorded"),
          ).resolves.toMatchObject({
            ok: false,
            hint: "PARKED_MESSAGE_HOLDS_MONEY",
          });
        }),
    );
  });

  describe("a total that also lists a refund that failed", () => {
    const listed = (f: MessageGift, id: string, status: string) => ({
      object: "refund",
      id,
      status,
      amount: 6000,
      currency: "usd",
      payment_intent: f.pi,
    });

    it.each(["failed", "canceled"])(
      "records the refund that was paid on a new try beside one that %s",
      (ended) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const held = reference("dp");
          await kit.dispute(f, { id: held, amount: 6000 }, FIRST);
          const paid = reference("re");

          const stopped = await total(f, 6000, {
            has_more: false,
            data: [
              listed(f, paid, "succeeded"),
              listed(f, reference("re"), ended),
            ],
          });

          await expect(kit.stopped(f.finance, stopped)).resolves.toMatchObject({
            message: { cause: "above_balance" },
          });
          await kit.dispute(f, { id: held, amount: 6000, status: "won" }, LAST);
          answerOf(
            await kit.retry(f.finance, await kit.stopped(f.finance, stopped)),
          );
          await kit.run(stopped);
          await expect(kit.refundRows(f)).resolves.toContainEqual({
            refund_id: paid,
            state: "confirmed",
            amount: 6000,
          });
          await expect(kit.money(f)).resolves.toMatchObject({
            refunded: 6000,
          });
        }),
    );

    it("reserves nothing for a failed refund, and still asks for a review", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        await kit.dispute(f, { amount: 6000 }, FIRST);
        await total(f, 6000, {
          has_more: false,
          data: [listed(f, reference("re"), "failed")],
        });

        await expect(refundCash(f)).resolves.toEqual({
          exposed: 0,
          needs_review: true,
        });
      }));
  });

  describe("a payment case that ended otherwise than by settling", () => {
    async function paid(A: Side) {
      const pi = paymentIntent();
      const { id } = await storeEvent(db, A, { pi, amount: 10_000 });

      return { pi, id };
    }

    const ways = {
      adopted: async (A, finance) => {
        const { id } = await paid(A);
        await kit.takePayment(id);
        await kit.adopt(finance, A, id, 10_000);
      },
      matched: async (A) => {
        const { pi, id } = await paid(A);
        await kit.unmatched({ A, pi });
        const intake = await giftIntake(db, A, { lines: [{ amount: 10_000 }] });

        await enterAs(db, "tenant_guard", A.tenant);
        await db.query(
          "update public.donations set stripe_payment_intent_id=$2 where id=$1",
          [intake.donationId, pi],
        );
        await role(db, null);
        await kit.takePayment(id);

        const waiting = await db.query(
          "select id from public.stripe_connect_events where tenant_id=$1 and processing_status='deferred'",
          [A.tenant],
        );

        await kit.run(readRowId(waiting.rows[0]));
      },
      dismissed: async (A, finance) => {
        const { pi, id } = await paid(A);
        await enterAs(db, "tenant_guard", A.tenant);

        const { rows } = await db.query(
          "insert into public.payment_event_cases(tenant_id,kind,event_id,payment_object_id) values($1,'payment_contradiction',$2,$3) returning id",
          [A.tenant, id, pi],
        );

        await role(db, null);
        answerOf(
          await asCaller(
            db,
            finance,
            "select public.resolve_parked_provider_work('event_case',$1,0,'abandon','Not a gift',true) r",
            [readRowId(rows[0])],
          ),
        );
      },
    } satisfies Record<string, (A: Side, finance: Staff) => Promise<void>>;

    it.each(Object.entries(ways))("never opens again once %s", (end, finish) =>
      inTx(db, async () => {
        const { A, finance } = await kit.organization();
        await finish(A, finance);
        await expect(kit.caseRows(A)).resolves.toMatchObject([
          { resolution: end },
        ]);
        await enterAs(db, "tenant_guard", A.tenant);
        await expect(
          db.query(
            "update public.payment_event_cases set resolution=null,resolution_reason=null,resolved_by=null,resolved_assignment_id=null,resolved_at=null,resolution_details=null where tenant_id=$1",
            [A.tenant],
          ),
        ).rejects.toMatchObject({
          code: "23514",
          message: "payment_event_case_resolved",
        });
      }),
    );
  });

  it("refuses the page a person saw before the gift showed another amount paid back", () =>
    inTx(db, async () => {
      const f = await kit.gift();
      const { id } = await kit.dispute(f, { status: "won", amount: 12_000 });
      const seen = await kit.stopped(f.finance, id);

      expect(seen.message.settle).toBe("no_money_moved");
      await showPaidBack(f, 4000);
      await expect(kit.settle(f.finance, seen)).resolves.toMatchObject({
        ok: false,
        hint: "PARKED_GENERATION_CHANGED",
      });
    }));

  it("leaves out every amount when the organization hides the amount of a gift", () =>
    inTx(db, async () => {
      const f = await kit.gift();
      const { id } = await kit.refund(f, {}, FIRST);
      expect(id).toBeTruthy();
      const stopped = await total(f, 4000);
      const { message: open } = await kit.stopped(f.finance, stopped);

      expect(open).toMatchObject({
        amount: 4000,
        giftAmount: 10_000,
        core: { amount: 4000 },
      });
      await db.query(
        "update public.field_policies set visible=false where surface='mission_control' and record_type='donations' and field_key='amount'",
      );
      const { message: hidden } = await kit.stopped(f.finance, stopped);

      expect(hidden).toMatchObject({
        giftCurrency: "usd",
        core: { state: "confirmed", currency: "usd" },
      });
      expect(hidden).not.toHaveProperty("amount");
      expect(hidden).not.toHaveProperty("giftAmount");
      expect(hidden.core).not.toHaveProperty("amount");
    }));

  it("reads only the messages of its own gift to list a dispute beside many of other payments", () =>
    inTx(db, async () => {
      const f = await kit.gift();
      const { id } = await kit.dispute(f, { currency: "eur" });
      const others = 20_000;
      await db.query(
        `insert into public.stripe_connect_events(id,tenant_id,stripe_event_id,event_type,livemode,provider_account_id,event_created_at,payload_sha256,raw_payload,received_at,processing_status,processed_at)
         select gen_random_uuid(),$1,'evt_other'||n,'payment_intent.succeeded',false,$2,clock_timestamp(),repeat('0',64),
           jsonb_build_object('account',$2::text,'livemode',false,'data',jsonb_build_object('object',jsonb_build_object('object','payment_intent','id','pi_other'||n))),
           clock_timestamp(),'processed',clock_timestamp()
         from generate_series(1,$3::int) n`,
        [f.A.tenant, f.A.account, others],
      );
      await db.query("analyze public.stripe_connect_events");
      await db.query("set local enable_seqscan=off");

      const read = async () =>
        readInteger(
          readRow(
            (
              await db.query(
                `select sum(pg_stat_get_xact_tuples_returned(id)+pg_stat_get_xact_tuples_fetched(id))::int n
                   from (select 'public.stripe_connect_events'::regclass::oid id
                     union all select indexrelid from pg_index where indrelid='public.stripe_connect_events'::regclass) asked`,
              )
            ).rows[0],
          ).n,
        );

      const before = await read();
      await expect(kit.row(f.finance, id)).resolves.toBeDefined();
      expect((await read()) - before).toBeLessThan(others / 4);
    }));

  it("gives nobody a value by which a hidden amount can be found by trying", () =>
    inTx(db, async () => {
      const f = await kit.gift();
      const { id } = await kit.refund(f, { currency: "eur" });
      await db.query(
        "update public.field_policies set visible=false where surface='mission_control' and record_type='donations' and field_key='amount'",
      );
      const { generation, message } = await kit.stopped(f.finance, id);
      expect(message).not.toHaveProperty("amount");
      expect(message).not.toHaveProperty("giftAmount");

      const { rows } = await db.query(
        `select encode(sha256(convert_to((($1::jsonb-'seen')||jsonb_build_object('amount',4000,'giftAmount',10000,
             'event',$2::uuid,'attempt',$3::int,'status','deferred','donation',$4::uuid,'refunded',refunded))::text,'UTF8')),'hex') tried
           from (values (null::int),(0)) guesses(refunded)`,
        [JSON.stringify(message), id, generation, f.id],
      );

      expect(readRows(rows).map(({ tried }) => tried)).not.toContain(
        message.seen,
      );
    }));

  it("isn't settled as taken outside Core while a parked payment request has no known end", () =>
    inTx(db, async () => {
      const { A, finance } = await kit.organization();
      const id = await kit.unmatched({ A, pi: paymentIntent() });
      const intake = await giftIntake(db, A);
      const asked = await enqueue(db, A, intake.donationId);
      const operation = readRowId(asked.rows[0]);
      await claim(db, operation);
      await db.query("set local session_replication_role=replica");

      const { rowCount } = await db.query(
        "update public.donation_saga_outbox set status='parked',lease_expires_at=null,outcome_unknown=true,park_reason='outcome_unknown',parked_at=now() where id=$1",
        [operation],
      );

      await db.query("set local session_replication_role=origin");
      expect(readInteger(rowCount)).toBe(1);
      const seen = await kit.stopped(finance, id);

      expect(seen.message).toMatchObject({
        cause: "no_gift",
        requestOpen: true,
      });
      expect(seen.message.settle).toBeUndefined();
      await expect(
        kit.settle(finance, seen, "outside_core"),
      ).resolves.toMatchObject({
        ok: false,
        hint: "PARKED_MESSAGE_HOLDS_MONEY",
      });
    }));

  it.each([
    ["refund", { status: "failed", currency: "eur" }, "succeeded"],
    ["dispute", { status: "won", amount: 12_000 }, "needs_response"],
  ] as const)(
    "keeps the settled end of a %s over a message of the same second",
    (kind, end, status) =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference(kind === "refund" ? "re" : "dp");
        const last = await kit[kind](f, { ...end, id }, LAST);
        answerOf(
          await kit.settle(f.finance, await kit.stopped(f.finance, last.id)),
        );
        const same = await kit[kind](f, { id, status, amount: 2500 }, LAST);

        await expect(kit.event(same.id)).resolves.toMatchObject({
          status: "ignored",
          outcome: { reconciled_by: last.id },
        });
        await expect(kit.refundRows(f)).resolves.toEqual([]);
        await expect(kit.disputes(f.A)).resolves.toEqual([]);
      }),
  );
});
