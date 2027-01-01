import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  asCaller,
  endClean,
  IN_MIGRATE_JOB,
  inTx,
  outcomeOf,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import { disputeKit } from "./dispute-steps-harness";
import { changeOfGift } from "./openings-harness";
import { reference } from "./settle-message-harness";
import type { MessageGift } from "./settle-message-harness";

const day = (number: number) => 1_760_000_000 + number * 86_400;

const STILL_TO_COME = "2999-01-01";

const LATE = "A lost dispute took";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "money that comes back after a dispute took more than the gift had",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = disputeKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    type Gift = Awaited<ReturnType<typeof kit.gift>>;

    const rows = async (sql: string, args: unknown[]) =>
      readRows((await db.query(sql, args)).rows);

    async function lostAfterRefund(
      f: Gift,
      { refunded = 3500, disputed = 10_000, status = "succeeded" } = {},
    ) {
      const refund = { id: reference("re"), amount: refunded };
      const dispute = reference("dp");
      await kit.refund(f, { ...refund, status }, day(1));
      await kit.tell(f, dispute, "lost", disputed, day(2));

      return { refund, dispute };
    }

    const fails = async (
      f: Gift,
      refund: { id: string; amount: number },
      at = day(5),
    ) => {
      const failed = await kit.refund(f, { ...refund, status: "failed" }, at);
      await kit.checked();

      return failed;
    };

    async function shown(f: MessageGift, before = STILL_TO_COME) {
      const gift = await kit.postedGift(f);
      await db.query("select set_config('app.current_tenant_id',$1,true)", [
        f.A.tenant,
      ]);

      const [answer] = await rows(
        `select (select s.decision::text from private.current_receipt_source($1,$2) s) receipt,
                (select sum(l.effective_amount_cents)::int from private.posted_gift_current_lines l
                  where l.tenant_id=$1 and l.posted_gift_id=$2) funds,
                (select sum(b.amount)::int from private.accounting_gifts_left($1,$3,$5::date,array[$2::uuid]) b) books,
                private.accounting_dispute_cash($1,$3,$5::date,$4)::int cash`,
        [f.A.tenant, gift, f.A.entity, f.id, before],
      );

      return answer;
    }

    const NOTHING = { receipt: "withdrawn", funds: 0, books: 0, cash: 0 };

    const days = (f: MessageGift) =>
      rows(
        `select e.entry_kind kind, e.amount_delta_cents::int cents,
                extract(epoch from private.gift_change_happened_at(e))::int at
           from public.posted_gift_entries e
           join public.posted_gifts g on g.tenant_id=e.tenant_id and g.id=e.posted_gift_id
          where g.tenant_id=$1 and g.donation_id=$2 order by e.entry_number`,
        [f.A.tenant, f.id],
      );

    const text = async (event: string) =>
      (await kit.tasks(event)).map((task) => task.description).join(" ");

    it("goes to the bank first when a refund fails, on the day it failed", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const { refund, dispute } = await lostAfterRefund(f);

        await expect(shown(f)).resolves.toEqual(NOTHING);
        await expect(fails(f, refund)).resolves.toMatchObject({
          outcome: "applied",
        });

        await expect(kit.left(f)).resolves.toEqual([0]);
        await expect(shown(f)).resolves.toEqual(NOTHING);
        await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
          status: "lost",
          amount: 10_000,
          gift: 10_000,
          reserved: 0,
        });
        await expect(kit.steps(f, dispute)).resolves.toMatchObject([
          { kind: "lost", gift: 6500, lines: [6500] },
          { kind: "lost_more", gift: 10_000, lines: [10_000] },
        ]);
        await expect(days(f)).resolves.toEqual([
          { kind: "refund_reversal", cents: -3500, at: day(1) },
          { kind: "dispute_reversal", cents: -6500, at: day(2) },
          { kind: "refund_reinstatement", cents: 3500, at: day(5) },
          { kind: "dispute_reversal", cents: -3500, at: day(5) },
        ]);
        expect((await kit.receipts(f)).at(-1)).toMatchObject({ total: 0 });
      }));

    it("leaves the gift what the dispute didn't claim", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });

        const { refund, dispute } = await lostAfterRefund(f, {
          disputed: 8000,
        });

        await fails(f, refund);

        await expect(kit.left(f)).resolves.toEqual([2000]);
        await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
          gift: 8000,
        });
        await expect(shown(f)).resolves.toEqual({
          receipt: "current",
          funds: 2000,
          books: 2000,
          cash: 2000,
        });
        expect((await kit.receipts(f)).at(-1)).toMatchObject({ total: 2000 });
      }));

    it("takes it when the loss found nothing on the gift", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });

        const { refund, dispute } = await lostAfterRefund(f, {
          refunded: 10_000,
        });

        await expect(kit.entries(f, dispute)).resolves.toEqual([]);
        await fails(f, refund);

        await expect(shown(f)).resolves.toEqual(NOTHING);
        await expect(kit.steps(f, dispute)).resolves.toMatchObject([
          { kind: "lost", gift: 0, lines: [] },
          { kind: "lost_more", gift: 10_000, lines: [10_000] },
        ]);

        await kit.tell(f, dispute, "won", 10_000, day(9));

        await expect(kit.left(f)).resolves.toEqual([10_000]);
      }));

    it("gives back all of it, line by line, when the dispute is won in the end", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true, lines: [6000, 4000] });
        const { refund, dispute } = await lostAfterRefund(f);
        await fails(f, refund);

        await expect(kit.left(f)).resolves.toEqual([0, 0]);

        await kit.tell(f, dispute, "won", 10_000, day(9));

        await expect(kit.left(f)).resolves.toEqual([6000, 4000]);
        await expect(kit.steps(f, dispute)).resolves.toMatchObject([
          { kind: "lost", lines: [3900, 2600] },
          { kind: "lost_more", lines: [6000, 4000] },
          { kind: "won_after_loss", gift: 10_000, lines: [6000, 4000] },
        ]);
        await expect(shown(f)).resolves.toEqual({
          receipt: "current",
          funds: 10_000,
          books: 10_000,
          cash: 10_000,
        });
        expect((await days(f)).slice(-4)).toEqual(
          Array.from({ length: 4 }, () => ({
            kind: "dispute_reinstatement",
            cents: expect.any(Number) as unknown,
            at: day(9),
          })),
        );
      }));

    it("takes each refund that fails, one after the other", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const first = { id: reference("re"), amount: 2000 };
        await kit.refund(f, first, day(1));
        const { refund, dispute } = await lostAfterRefund(f);
        await fails(f, first, day(4));
        await fails(f, refund, day(6));

        await expect(kit.steps(f, dispute)).resolves.toMatchObject([
          { kind: "lost", gift: 4500 },
          { kind: "lost_more", gift: 6500, lines: [6500] },
          { kind: "lost_more", gift: 10_000, lines: [10_000] },
        ]);
        await expect(kit.left(f)).resolves.toEqual([0]);
      }));

    it("takes the money of a refund that was still on its way when it fails", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });

        const { refund, dispute } = await lostAfterRefund(f, {
          status: "pending",
        });

        await expect(kit.left(f)).resolves.toEqual([3500]);
        await fails(f, refund);

        await expect(kit.left(f)).resolves.toEqual([0]);
        await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
          gift: 10_000,
        });
        expect((await days(f)).at(-1)).toMatchObject({
          cents: -3500,
          at: day(5),
        });
      }));

    it("is taken once when the provider says it again", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const { refund, dispute } = await lostAfterRefund(f);
        await fails(f, refund);
        await fails(f, refund, day(6));

        await expect(kit.steps(f, dispute)).resolves.toHaveLength(2);
        await expect(kit.left(f)).resolves.toEqual([0]);
      }));

    it("leaves a loss within the gift alone", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });

        const { refund, dispute } = await lostAfterRefund(f, {
          disputed: 6500,
        });

        await fails(f, refund);

        await expect(kit.left(f)).resolves.toEqual([3500]);
        await expect(kit.steps(f, dispute)).resolves.toHaveLength(1);
      }));

    it("goes to the loss of the dispute itself when the refund fails before it", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const refund = { id: reference("re"), amount: 3500 };
        const dispute = reference("dp");
        await kit.refund(f, refund, day(1));
        await kit.tell(f, dispute, "needs_response", 10_000, day(2));
        await fails(f, refund);
        await kit.tell(f, dispute, "lost", 10_000, day(9));

        await expect(kit.steps(f, dispute)).resolves.toMatchObject([
          { kind: "opened", gift: 6500 },
          { kind: "lost", gift: 10_000 },
        ]);
        await expect(shown(f)).resolves.toEqual(NOTHING);
      }));

    it.each(["won", "prevented"])(
      "goes to a lost dispute when another one ends as %s",
      (status) =>
        inTx(db, async () => {
          const f = await kit.gift({ post: true });
          const other = reference("dp");
          const dispute = reference("dp");
          await kit.tell(f, other, "needs_response", 4000, day(1));
          await kit.tell(f, dispute, "lost", 10_000, day(2));

          await expect(kit.left(f)).resolves.toEqual([4000]);
          await kit.tell(f, other, status, 4000, day(6));

          await expect(kit.left(f)).resolves.toEqual([0]);
          await expect(kit.steps(f, dispute)).resolves.toMatchObject([
            { kind: "lost", gift: 6000 },
            { kind: "lost_more", gift: 10_000 },
          ]);
          expect((await days(f)).at(-1)).toMatchObject({ at: day(6) });
        }),
    );

    it.each(["lost", "won"])(
      "keeps its day when the other dispute opens again and is %s",
      (end) =>
        inTx(db, async () => {
          const f = await kit.gift({ post: true });
          const other = reference("dp");
          await kit.tell(f, other, "needs_response", 4000, day(1));
          await kit.tell(f, reference("dp"), "lost", 10_000, day(2));
          await kit.tell(f, other, "prevented", 4000, day(6));
          const late = { kind: "dispute_reversal", cents: -4000, at: day(6) };
          await expect(days(f)).resolves.toContainEqual(late);

          await kit.tell(f, other, "needs_response", 4000, day(40));
          await expect(days(f)).resolves.toContainEqual(late);

          await kit.tell(f, other, end, 4000, day(70));
          await expect(days(f)).resolves.toContainEqual(late);
          await expect(kit.left(f)).resolves.toEqual([0]);
        }),
    );

    it("corrects its own day when an earlier report of the same end arrives later", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const other = reference("dp");
        await kit.tell(f, other, "needs_response", 4000, day(1));
        await kit.tell(f, reference("dp"), "lost", 10_000, day(2));
        await kit.tell(f, other, "prevented", 4000, day(6));
        await kit.tell(f, other, "prevented", 4000, day(5));

        expect((await days(f)).at(-1)).toMatchObject({ at: day(5) });
      }));

    it("goes to the dispute that was reported first, then to the next", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const refund = { id: reference("re"), amount: 9000 };
        const [first, second] = [reference("dp"), reference("dp")];
        await kit.refund(f, refund, day(1));
        await kit.tell(f, first, "lost", 6000, day(2));
        await kit.tell(f, second, "lost", 7000, day(3));
        await fails(f, refund);

        await expect(kit.disputeRow(f, first)).resolves.toMatchObject({
          gift: 6000,
        });
        await expect(kit.disputeRow(f, second)).resolves.toMatchObject({
          gift: 4000,
        });
        await expect(kit.left(f)).resolves.toEqual([0]);
      }));

    it("leaves alone what another refund still holds", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const other = { id: reference("re"), amount: 3000 };
        await kit.refund(f, { ...other, status: "pending" }, day(1));
        const { refund, dispute } = await lostAfterRefund(f);
        await fails(f, refund);

        await expect(kit.left(f)).resolves.toEqual([3000]);
        await expect(kit.refund(f, other, day(8))).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(kit.left(f)).resolves.toEqual([0]);
        await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
          gift: 7000,
        });
      }));

    it("keeps a gift that isn't posted closed, and posts nothing of it", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const { refund, dispute } = await lostAfterRefund(f);

        await expect(kit.stage(f)).resolves.toMatchObject({ status: "voided" });
        await fails(f, refund);

        await expect(kit.stage(f)).resolves.toMatchObject({ status: "voided" });
        await expect(kit.steps(f, dispute)).resolves.toMatchObject([
          { kind: "lost", gift: 6500, lines: null },
          { kind: "lost_more", gift: 10_000, lines: null },
        ]);

        await kit.tell(f, dispute, "won", 10_000, day(9));

        await expect(kit.stage(f)).resolves.toMatchObject({
          status: "needs_review",
        });
        await expect(kit.available(f)).resolves.toBe(10_000);
      }));

    it.each(["failed", "withdrawn"])(
      "goes to the bank when staff's refund of a gift that isn't posted is %s",
      (end) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const key = randomUUID();
          const dispute = reference("dp");
          await kit.service(
            db,
            "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,3500,$3) a",
            [f.A.tenant, f.id, key],
          );
          await kit.tell(f, dispute, "lost", 10_000, day(2));

          await expect(kit.stage(f)).resolves.not.toMatchObject({
            status: "voided",
          });
          await db.query(
            end === "failed"
              ? `select f.applied from public.contribution_refund_attempts a
                   cross join lateral public.finalize_contribution_refund_attempt_locked(
                     a.tenant_id,a.idempotency_key,a.updated_at,'{"status":"failed"}'::jsonb) f
                  where a.tenant_id=$1 and a.idempotency_key=$2`
              : `select public.release_contribution_refund_claim_locked(tenant_id,idempotency_key,updated_at)
                   from public.contribution_refund_attempts where tenant_id=$1 and idempotency_key=$2`,
            [f.A.tenant, key],
          );
          await kit.checked();

          await expect(kit.stage(f)).resolves.toMatchObject({
            status: "voided",
          });
          await expect(kit.steps(f, dispute)).resolves.toMatchObject([
            { kind: "lost", gift: 6500 },
            { kind: "lost_more", gift: 10_000 },
          ]);
        }),
    );

    async function reservePostedRefund(f: Gift) {
      await db.query(
        "insert into private.staff_refund_activation(tenant_id) values($1)",
        [f.A.tenant],
      );
      outcomeOf(
        await asCaller(
          db,
          f.admin,
          "select public.set_contribution_approval_policy('no_approval_required','{}','{}','Reviewed',true) r",
        ),
      );
      outcomeOf(
        await asCaller(
          db,
          f.admin,
          "select public.request_gift_refund($1,3500,null,$2,'Asked by the donor',true) r",
          [await kit.postedGift(f), randomUUID()],
        ),
      );

      const [request] = await rows(
        "select operation_id id from private.posted_refund_reservations where tenant_id=$1 and donation_id=$2",
        [f.A.tenant, f.id],
      );

      return readText(request?.id);
    }

    const release = {
      failed: `update public.contribution_refund_attempts
                 set state='finalized', provider_outcome='{"status":"failed"}', finalized_at=now()
               where tenant_id=$1 and donation_id=$2 and state='claimed'`,
      withdrawn: `delete from public.contribution_refund_attempts
                  where tenant_id=$1 and donation_id=$2 and state='claimed'`,
      refused: `update private.posted_refund_reservations set state='released'
                where tenant_id=$1 and donation_id=$2 and state='held'`,
    };

    async function heldRefund(posted: boolean) {
      await db.query("begin");

      try {
        const f = await kit.gift({ post: posted });
        const dispute = reference("dp");

        await (posted
          ? reservePostedRefund(f)
          : kit.service(
              db,
              "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,3500,$3) a",
              [f.A.tenant, f.id, randomUUID()],
            ));
        await kit.tell(f, dispute, "lost", 10_000, day(2));
        await db.query("commit");

        return { f, dispute };
      } catch (error) {
        await db.query("rollback");

        throw error;
      }
    }

    async function expectPostedReversal(f: Gift) {
      await expect(shown(f)).resolves.toEqual(NOTHING);
      expect((await kit.receipts(f)).at(-1)).toMatchObject({ total: 0 });
    }

    const expectVoided = (f: Gift) =>
      expect(kit.stage(f)).resolves.toMatchObject({
        status: "voided",
      });

    it.each([
      ["failed", expectVoided],
      ["withdrawn", expectVoided],
      ["refused", expectPostedReversal],
    ] as const)(
      "serializes a %s refund with the gift, then takes the released money once",
      async (transition, checkGift) => {
        const { f, dispute } = await heldRefund(transition === "refused");
        const args = [f.A.tenant, f.id];
        const holder = new Client({ connectionString: ADMIN_URL });
        await holder.connect();

        try {
          await inTx(holder, async () => {
            const locked = await holder.query(
              "select id from public.donations where tenant_id=$1 and id=$2 for no key update",
              args,
            );

            const disputeLock = await holder.query(
              "select id from public.gift_disputes where tenant_id=$1 and donation_id=$2 for update",
              args,
            );

            expect(locked.rowCount).toBe(1);
            expect(disputeLock.rowCount).toBe(1);
            await inTx(db, async () => {
              await db.query("set local statement_timeout = '3s'");

              const attempt = db.query(release[transition], args);

              await expect(attempt).rejects.toHaveProperty("code", "55P03");
              await expect(attempt).rejects.toHaveProperty(
                "where",
                expect.stringContaining("return_refused_messages"),
              );
            });
            await expect(kit.steps(f, dispute)).resolves.toMatchObject([
              { kind: "lost", gift: 6500 },
            ]);
          });
        } finally {
          await holder.end();
        }

        await inTx(db, async () => {
          const retry = () => db.query(release[transition], args);
          expect((await retry()).rowCount).toBe(1);
          expect((await retry()).rowCount).toBe(0);
          await kit.checked();
          await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
            gift: 10_000,
          });
          await expect(kit.steps(f, dispute)).resolves.toMatchObject([
            { kind: "lost", gift: 6500 },
            { kind: "lost_more", gift: 10_000 },
          ]);
          await checkGift(f);
        });
      },
    );

    it("goes to the bank when the provider refuses staff's refund of a posted gift", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const dispute = reference("dp");
        const operation = await reservePostedRefund(f);
        await kit.tell(f, dispute, "lost", 10_000, day(2));
        await expect(kit.left(f)).resolves.toEqual([3500]);

        const claim = await kit.service(
          db,
          "select public.claim_provider_operation($1,900) r",
          [operation],
        );

        await expect(
          kit.service(
            db,
            "select public.record_provider_operation_result($1,$2,$3) r",
            [
              operation,
              claim.attempt,
              { result: "refused", error_code: "charge_already_refunded" },
            ],
          ),
        ).resolves.toMatchObject({ outcome: "refused" });
        await kit.checked();

        const [cutoffs] = await rows(
          `select (updated_at at time zone 'America/New_York')::date::text as morning,
                  ((updated_at at time zone 'America/New_York')::date + 1)::text as tomorrow
             from public.donation_saga_outbox
            where tenant_id=$1 and id=$2 and status='refused'`,
          [f.A.tenant, operation],
        );

        await expect(shown(f, readText(cutoffs?.morning))).resolves.toEqual({
          ...NOTHING,
          books: 3500,
          cash: 3500,
        });
        await expect(shown(f, readText(cutoffs?.tomorrow))).resolves.toEqual(
          NOTHING,
        );
        await expect(shown(f)).resolves.toEqual(NOTHING);
        await expect(kit.disputeRow(f, dispute)).resolves.toMatchObject({
          gift: 10_000,
        });
      }));

    it("tells staff where the money went, and nothing of an excess that is gone", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const refund = { id: reference("re"), amount: 3500 };
        await kit.refund(f, refund, day(1));

        const lost = await kit.dispute(
          f,
          { id: reference("dp"), status: "lost", amount: 10_000 },
          day(2),
        );

        await expect(text(lost.id)).resolves.toContain(
          "65.00 of it from this gift",
        );
        const failed = await fails(f, refund);

        await expect(text(failed.id)).resolves.toContain(`${LATE} 35.00 of it`);
        await expect(text(lost.id)).resolves.not.toContain(
          "of it from this gift",
        );
        await expect(
          rows(
            `select a.summary from public.mission_control_attention_items a
               join public.mission_control_task_links l on l.tenant_id=a.tenant_id and l.task_id=a.task_id
              where l.record_type='stripe_connect_event' and l.record_id=$1 and a.status='open'`,
            [failed.id],
          ),
        ).resolves.toEqual([
          {
            summary: expect.stringContaining(
              "A lost dispute took this money, or part of it, from the gift.",
            ) as unknown,
          },
        ]);
      }));

    it("corrects the task of a failed refund whose money the dispute takes later", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const refund = { id: reference("re"), amount: 3500 };
        const other = reference("dp");
        await kit.refund(f, refund, day(1));
        await kit.tell(f, other, "needs_response", 6500, day(1));
        await kit.tell(f, reference("dp"), "lost", 10_000, day(2));
        const failed = await fails(f, refund);
        await expect(text(failed.id)).resolves.toContain(
          "A lost dispute took 35.00 of it",
        );
        await expect(text(failed.id)).resolves.toContain(
          "The provider still has 65.00 more than the gift gave.",
        );

        await kit.tell(f, other, "prevented", 6500, day(7));

        await expect(kit.left(f)).resolves.toEqual([0]);
        await expect(text(failed.id)).resolves.not.toContain(
          "The provider still has",
        );
      }));

    it("still tells staff what the provider has above the gift", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        await kit.refund(f, { amount: 1000 }, day(1));
        const { refund } = await lostAfterRefund(f);
        const failed = await fails(f, refund);

        await expect(text(failed.id)).resolves.toContain(
          "A lost dispute took 35.00 of it, because the payment provider had taken more than the gift had left. The provider still has 10.00 more than the gift gave.",
        );
      }));

    describe("a correction by staff", () => {
      const aboveItsPayment = async () => {
        const f = await kit.gift({ post: true });
        await changeOfGift(
          db,
          await kit.postedGift(f),
          "correction_delta",
          5000,
          "2025-10-09T12:00:00Z",
        );

        return f;
      };

      it.each([12_000, 10_000, 1])(
        "may lower a gift that is above its payment (to %i)",
        (cents) =>
          inTx(db, async () => {
            const f = await aboveItsPayment();
            outcomeOf(await kit.correct(f, cents));

            await expect(kit.left(f)).resolves.toEqual([cents]);
          }),
      );

      it("may not raise a gift above its payment", () =>
        inTx(db, async () => {
          const f = await aboveItsPayment();

          await expect(kit.correct(f, 15_001)).resolves.toMatchObject({
            ok: false,
            message: "Online gift payment limit",
          });
          outcomeOf(await kit.correct(f, 8000));
          await expect(kit.correct(f, 10_001)).resolves.toMatchObject({
            ok: false,
            message: "Online gift payment limit",
          });
          outcomeOf(await kit.correct(f, 10_000));
        }));
    });

    it("lets no caller but the database do any of this", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });

        await expect(
          asCaller(
            db,
            f.finance,
            "select private.take_lost_excess($1,$2,'x',null,null) r",
            [f.A.tenant, f.id],
          ),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
      }));
  },
);
