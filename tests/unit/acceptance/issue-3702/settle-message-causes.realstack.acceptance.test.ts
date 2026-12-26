import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  asCaller,
  endClean,
  giftIntake,
  IN_MIGRATE_JOB,
  inTx,
  outcomeOf,
  pay,
  paymentIntent,
  storeEvent,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRowId } from "../issue-2681/postgres-result";
import { answerOf, reference, settleKit } from "./settle-message-harness";
import type { StoppedItem } from "./settle-message-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "what stopped a refund or dispute message, and what a person may do",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = settleKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    type Gift = Awaited<ReturnType<typeof kit.gift>>;

    type Payment = { A: Gift["A"]; pi: string };

    type Stopped = { f: Gift; id: string };

    async function correct(f: Gift, cents: number, revision = 0) {
      const posted = await db.query(
        "select id from public.posted_gifts where donation_id=$1",
        [f.id],
      );

      const answer = await asCaller(
        db,
        f.finance,
        "select public.correct_posted_gift($1,$4,$2,'amount_correction',$3,'The donor paid more than was entered',true) r",
        [
          readRowId(posted.rows[0]),
          randomUUID(),
          { amountCents: cents },
          revision,
        ],
      );

      expect(answerOf(answer).status).toBe("applied");
    }

    const expectSettlingRefused = async (f: Gift, seen: StoppedItem) => {
      for (const as of [
        "already_recorded",
        "outside_core",
        "no_money_moved",
        "superseded",
      ]) {
        await expect(kit.settle(f.finance, seen, as)).resolves.toMatchObject({
          ok: false,
          code: "55000",
          hint: "PARKED_MESSAGE_HOLDS_MONEY",
        });
      }

      await expect(kit.event(seen.id)).resolves.toMatchObject({
        status: "deferred",
      });
      await expect(kit.decisions(seen.id)).resolves.toEqual([]);
    };

    async function chargeTotal(
      f: Gift,
      total: number,
      listed: { id: string; amount: number }[] = [],
      more = false,
    ) {
      const sent = await kit.deliver(f, "charge.refunded", {
        object: "charge",
        id: reference("ch"),
        amount: 10_000,
        amount_refunded: total,
        refunds: {
          has_more: more,
          data: listed.map((entry) => ({
            object: "refund",
            currency: "usd",
            status: "succeeded",
            payment_intent: f.pi,
            ...entry,
          })),
        },
      });

      await kit.exhaust(sent, "needs_review");

      return sent.id;
    }

    const stops = {
      "a dispute above the gift": async () => {
        const f = await kit.gift({ post: true });

        return {
          f,
          id: (await kit.dispute(f, { amount: 12_000 })).id,
          cause: "above_gift",
        };
      },
      "a refund above what the gift still holds": async () => {
        const f = await kit.gift({ post: true });
        await kit.refund(f, { amount: 7000 });
        const sent = await kit.refund(f);

        await kit.exhaust(sent, "needs_review");

        return { f, id: sent.id, cause: "above_balance" };
      },
      "a dispute above what the gift still holds": async () => {
        const f = await kit.gift();
        await kit.refund(f);

        return {
          f,
          id: (await kit.dispute(f, { amount: 7000 })).id,
          cause: "above_balance",
        };
      },
      "a refund in another currency": async () => {
        const f = await kit.gift();

        return {
          f,
          id: (await kit.refund(f, { currency: "eur" })).id,
          cause: "other_currency",
        };
      },
      "a dispute in another currency": async () => {
        const f = await kit.gift();

        return {
          f,
          id: (await kit.dispute(f, { currency: "eur" })).id,
          cause: "other_currency",
        };
      },
      "a refund the gift shows with another amount": async () => {
        const f = await kit.gift();
        const id = reference("re");
        await kit.refund(f, { id });

        return {
          f,
          id: (await kit.refund(f, { id, amount: 4100 })).id,
          cause: "refund_differs",
        };
      },
      "a dispute Core holds with another amount": async () => {
        const f = await kit.gift();
        const id = reference("dp");
        await kit.dispute(f, { id });

        return {
          f,
          id: (await kit.dispute(f, { id, amount: 2600 })).id,
          cause: "dispute_differs",
        };
      },
      "a refund that names a request Core doesn't know": async () => {
        const f = await kit.gift();

        return {
          f,
          id: (
            await kit.refund(f, {
              metadata: { asym_operation: randomUUID(), asym_intake: f.id },
            })
          ).id,
          cause: "request_unknown",
        };
      },
      "a refund that Core's own answer names with another amount": async () => {
        const f = await kit.gift();
        const id = reference("re");
        await db.query(
          "insert into public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount,state,provider_reference_id,provider_outcome,finalized_at) values($1,$2,$3,3000,'finalized',$4,'{\"status\":\"succeeded\"}',now())",
          [f.A.tenant, f.id, randomUUID(), id],
        );

        return {
          f,
          id: (await kit.refund(f, { id })).id,
          cause: "answer_differs",
        };
      },
      "a message without a readable state": async () => {
        const f = await kit.gift();

        return {
          f,
          id: (await kit.refund(f, { status: "strange" })).id,
          cause: "incomplete",
        };
      },
      "a total that Core's refunds don't explain": async () => {
        const f = await kit.gift();
        const id = reference("re");
        await kit.refund(f, { id });

        return {
          f,
          id: await chargeTotal(f, 6000, [{ id, amount: 4000 }], true),
          cause: "total_incomplete",
        };
      },
      "a refund another amount of which the gift shows without its ID":
        async () => {
          const f = await kit.gift();
          await db.query(
            "update public.donations set refund_amount=3000,refunded_at=now() where id=$1",
            [f.id],
          );

          return {
            f,
            id: (await kit.refund(f)).id,
            cause: "refund_unidentified",
          };
        },
    } satisfies Record<string, () => Promise<Stopped & { cause: string }>>;

    it.each(Object.entries(stops))(
      "lists %s, never lets a person settle it, and says again why after a new try",
      (_, arrange) =>
        inTx(db, async () => {
          const { f, id, cause } = await arrange();
          const before = await kit.money(f);
          const seen = await kit.stopped(f.finance, id);

          expect(seen.message).toMatchObject({ cause, canRetry: true });
          expect(seen.message.settle).toBeUndefined();
          await expectSettlingRefused(f, seen);

          expect(answerOf(await kit.retry(f.finance, seen))).toEqual({
            outcome: "retried",
            replayed: false,
          });
          await expect(kit.row(f.finance, id)).resolves.toBeUndefined();
          await expect(kit.event(id)).resolves.toMatchObject({
            status: "deferred",
            due: true,
            outcome: { outcome: "deferred_to_wp8c" },
          });
          expect((await kit.run(id)).outcome).toBe("needs_review");

          const again = await kit.stopped(f.finance, id);

          expect(again.message.cause).toBe(cause);
          expect(again.generation).toBe(seen.generation + 1);
          await expect(kit.money(f)).resolves.toEqual(before);
        }),
    );

    it("records a dispute after the gift, entered lower than what was paid, is corrected and the message is tried again", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        await correct(f, 6000);
        const { id } = await kit.dispute(f, { amount: 8000 });
        const first = await kit.stopped(f.finance, id);

        expect(first.message).toMatchObject({
          what: "dispute",
          told: "open",
          cause: "above_balance",
          giftLowered: true,
          amount: 8000,
          giftAmount: 10_000,
          contributionId: f.id,
        });
        await expectSettlingRefused(f, first);
        await correct(f, 10_000, 1);
        await expect(kit.retry(f.finance, first)).resolves.toMatchObject({
          ok: false,
          hint: "PARKED_GENERATION_CHANGED",
        });

        const second = await kit.stopped(f.finance, id);

        expect(second.message.cause).toBe("ready");
        answerOf(await kit.retry(f.finance, second));
        expect((await kit.run(id)).outcome).toBe("applied");
        await expect(kit.disputes(f.A)).resolves.toMatchObject([
          { status: "open", cents: 8000 },
        ]);
      }));

    it("doesn't point to the gift when a dispute is above what was paid, because no correction helps", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const { id } = await kit.dispute(f, { amount: 12_000 });
        await correct(f, 12_000);
        const seen = await kit.stopped(f.finance, id);

        expect(seen.message.cause).toBe("above_gift");
        expect(seen.message).not.toHaveProperty("giftLowered");
        answerOf(await kit.retry(f.finance, seen));
        expect((await kit.run(id)).outcome).toBe("needs_review");
      }));

    it("names a refund whose chosen lines no longer hold its amount", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true, lines: [6000, 4000] });
        const id = reference("re");
        const first = await kit.refund(f, { id, status: "pending" });
        await db.query(
          "update private.gift_refunds r set named_lines=(select jsonb_build_object(l.id,4000) from public.posted_gift_lines l join public.posted_gifts g on g.id=l.posted_gift_id where g.donation_id=r.donation_id and l.amount=4000) where r.refund_id=$1",
          [id],
        );
        await db.query(
          "insert into public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key,entry_number) select l.tenant_id,l.posted_gift_id,l.id,g.legal_entity_id,'usd','correction_delta',-1000,$2,99 from public.posted_gift_lines l join public.posted_gifts g on g.id=l.posted_gift_id where g.donation_id=$1 and l.amount=4000",
          [f.id, `test:${first.id}`],
        );
        const sent = await kit.refund(f, { id });

        expect(sent.outcome).toBe("needs_review");
        const seen = await kit.stopped(f.finance, sent.id);

        expect(seen.message).toMatchObject({
          cause: "lines_changed",
          giftLowered: true,
        });
        await expectSettlingRefused(f, seen);
      }));

    it("records a refund the gift shows without its ID once a person says that it is the same", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        await db.query(
          "update public.donations set refund_amount=4000,refunded_at=now() where id=$1",
          [f.id],
        );
        const refund = reference("re");
        const { id } = await kit.refund(f, { id: refund });
        const seen = await kit.stopped(f.finance, id);

        expect(seen.message).toMatchObject({
          cause: "refund_unidentified",
          canIdentify: true,
          core: { state: "unidentified", amount: 4000 },
        });
        expect(JSON.stringify(seen)).not.toContain(refund);
        await expectSettlingRefused(f, seen);
        answerOf(await kit.identify(f.finance, seen));
        await expect(kit.money(f)).resolves.toMatchObject({
          refunded: 4000,
          ids: [refund],
        });
        expect((await kit.run(id)).outcome).toBe("awaiting_staff_posting");
        await expect(kit.refundRows(f)).resolves.toEqual([
          { refund_id: refund, state: "confirmed", amount: 4000 },
        ]);
        await expect(kit.money(f)).resolves.toMatchObject({ refunded: 4000 });
      }));

    it.each([
      ["another amount", { amount: 3000 }, []],
      ["a refund still under way", { status: "pending" }, []],
      ["an ID on the gift that nothing explains", {}, [reference("re")]],
    ] as const)(
      "doesn't take %s as the refund the gift shows",
      (_, object, ids) =>
        inTx(db, async () => {
          const f = await kit.gift();
          await db.query(
            "update public.donations set refund_amount=4000,refunded_at=now(),stripe_refund_ids=$2 where id=$1",
            [f.id, ids],
          );
          const { id } = await kit.refund(f, { ...object });
          const seen = await kit.stopped(f.finance, id);

          expect(seen.message.canIdentify).toBe(false);
          await expect(kit.identify(f.finance, seen)).resolves.toMatchObject({
            ok: false,
            hint: "PARKED_REFUND_NOT_SHOWN",
          });
          await expect(kit.money(f)).resolves.toMatchObject({ ids: [...ids] });
        }),
    );

    it.each(["refund", "dispute"] as const)(
      "settles a %s of a payment that never belonged to Core, and the case about it",
      (kind) =>
        inTx(db, async () => {
          const { A, finance } = await kit.organization();
          const id = await kit.unmatched({ A, pi: paymentIntent() }, kind);
          const seen = await kit.stopped(finance, id);

          expect(seen.message).toMatchObject({
            what: kind,
            cause: "no_gift",
            settle: "outside_core",
            canRetry: false,
          });
          await expect(kit.retry(finance, seen)).resolves.toMatchObject({
            ok: false,
            hint: "PARKED_WAITS_FOR_PAYMENT",
          });
          expect(answerOf(await kit.settle(finance, seen))).toEqual({
            outcome: "abandoned",
            settledAs: "outside_core",
            replayed: false,
          });
          await expect(kit.caseRows(A)).resolves.toEqual([
            {
              kind: "unmatched_payment",
              resolution: "dismissed",
              resolution_reason:
                "A person settled the message of this payment as one from outside Core",
              resolved_by: finance.user,
            },
          ]);
          await expect(kit.openTasks(A)).resolves.toEqual([]);
          await expect(kit.items(finance)).resolves.toEqual([]);
          await expect(kit.event(id)).resolves.toMatchObject({
            status: "ignored",
            outcome: {
              outcome: "settled_without_change",
              settled_as: "outside_core",
            },
          });
        }),
    );

    const known = {
      "a monthly payment whose message still waits": async (f) => {
        await storeEvent(db, f.A, {
          type: "invoice.paid",
          payload: (base) => ({
            ...base,
            data: { object: { object: "invoice", payment_intent: f.pi } },
          }),
        });
      },
      "a payment that carries Core's own mark": async (f) => {
        await storeEvent(db, f.A, {
          pi: f.pi,
          metadata: { asym_operation: randomUUID() },
        });
      },
      "a payment a gift of Core names in another account": async (f) => {
        const intake = await giftIntake(db, f.A);
        await db.query(
          "update public.donations set stripe_payment_intent_id=$2 where id=$1",
          [intake.donationId, f.pi],
        );
        await db.query("set local session_replication_role=replica");
        await db.query(
          "update public.donations set provider_account_ref='acct_other' where id=$1",
          [intake.donationId],
        );
        await db.query("set local session_replication_role=origin");
      },
    } satisfies Record<string, (f: Payment) => Promise<void>>;

    it.each(Object.entries(known))(
      "doesn't take %s for a payment from outside Core",
      (_, arrange) =>
        inTx(db, async () => {
          const { A, finance } = await kit.organization();
          const f = { A, pi: paymentIntent() };
          const id = await kit.unmatched(f);
          const free = await kit.stopped(finance, id);

          expect(free.message.settle).toBe("outside_core");
          await arrange(f);
          const seen = await kit.stopped(finance, id);

          expect(seen.message.settle).toBeUndefined();
          await expect(
            kit.settle(finance, seen, "outside_core"),
          ).resolves.toMatchObject({
            ok: false,
            hint: "PARKED_MESSAGE_HOLDS_MONEY",
          });
        }),
    );

    it("doesn't take the payment of a gift in the older format for one from outside Core", () =>
      inTx(db, async () => {
        const { A, finance } = await kit.organization();
        const f = await kit.olderGift(A);
        const id = await kit.unmatched(f);
        const seen = await kit.stopped(finance, id);

        expect(seen.message).toMatchObject({
          cause: "earlier_gift",
          contributionId: f.id,
        });
        expect(seen.message.settle).toBeUndefined();
        await expect(
          kit.settle(finance, seen, "outside_core"),
        ).resolves.toMatchObject({
          ok: false,
          hint: "PARKED_MESSAGE_HOLDS_MONEY",
        });
      }));

    it("leaves a message alone that waits for the payment of its gift, and Giving takes it up by itself", () =>
      inTx(db, async () => {
        const f = await kit.gift({ paid: false });
        const sent = await kit.refund(f);

        expect(sent.outcome).toBe("waiting_for_evidence");
        await expect(kit.row(f.finance, sent.id)).resolves.toBeUndefined();
        await kit.lastAttempt(sent.id);
        expect((await kit.run(sent.id)).outcome).toBe("awaiting_stage");

        const seen = await kit.stopped(f.finance, sent.id);

        expect(seen.message).toMatchObject({
          cause: "payment_not_recorded",
          canRetry: false,
        });
        await expectSettlingRefused(f, seen);
        await expect(kit.retry(f.finance, seen)).resolves.toMatchObject({
          ok: false,
          hint: "PARKED_WAITS_FOR_PAYMENT",
        });
        await pay(db, f.intake, f.pi);
        await expect(kit.row(f.finance, sent.id)).resolves.toBeUndefined();
        await expect(kit.due([sent.id])).resolves.toEqual([sent.id]);
        expect((await kit.run(sent.id)).outcome).toBe("awaiting_staff_posting");
        await expect(kit.money(f)).resolves.toMatchObject({ refunded: 4000 });
      }));

    it("settles a total that Core's confirmed refunds explain", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = await chargeTotal(f, 4000);
        const before = await kit.stopped(f.finance, id);

        expect(before.message).toMatchObject({
          what: "refund_total",
          cause: "total_incomplete",
        });
        await expectSettlingRefused(f, before);
        await kit.refund(f, {}, 1);
        await expect(kit.settle(f.finance, before)).resolves.toMatchObject({
          ok: false,
          hint: "PARKED_GENERATION_CHANGED",
        });

        const after = await kit.stopped(f.finance, id);
        const money = await kit.money(f);

        expect(after.message.settle).toBe("already_recorded");
        answerOf(await kit.settle(f.finance, after));
        await expect(kit.money(f)).resolves.toEqual(money);
      }));

    it("doesn't settle a total with a refund that was made after it", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = await chargeTotal(f, 4000);
        await kit.refund(f, {}, Math.floor(Date.now() / 1000) + 3600);
        const seen = await kit.stopped(f.finance, id);

        expect(seen.message.cause).toBe("total_incomplete");
        await expectSettlingRefused(f, seen);
      }));

    it.each([
      ["a refund that failed", "refund", { status: "failed" }],
      ["a refund that was canceled", "refund", { status: "canceled" }],
      ["a dispute that was won", "dispute", { status: "won" }],
      ["an inquiry that was closed", "dispute", { status: "warning_closed" }],
    ] as const)(
      "settles %s when Core holds nothing to undo",
      (_, kind, object) =>
        inTx(db, async () => {
          const f = await kit.gift({ post: true });
          const before = await kit.money(f);

          const { id } = await kit[kind](f, { ...object, currency: "eur" });
          const seen = await kit.stopped(f.finance, id);

          expect(seen.message).toMatchObject({
            cause: "other_currency",
            settle: "no_money_moved",
          });
          answerOf(await kit.settle(f.finance, seen));
          await expect(kit.money(f)).resolves.toEqual(before);
          await expect(kit.openTasks(f.A)).resolves.toEqual([]);
        }),
    );

    it.each([
      ["refund", { status: "failed" }, { status: "succeeded" }],
      ["dispute", { status: "won" }, { status: "needs_response" }],
    ] as const)(
      "doesn't settle a %s without money while another message about it says that money left",
      (kind, ended, left) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const id = reference(kind === "refund" ? "re" : "dp");
          const other = { id, currency: "eur" };
          await kit[kind](f, { ...other, ...left });
          const last = await kit[kind](f, { ...other, ...ended });
          const seen = await kit.stopped(f.finance, last.id);

          expect(seen.message.settle).toBeUndefined();
          await expect(
            kit.settle(f.finance, seen, "no_money_moved"),
          ).resolves.toMatchObject({
            ok: false,
            hint: "PARKED_MESSAGE_HOLDS_MONEY",
          });
        }),
    );

    it("doesn't settle a failed refund that a gift shows as paid back", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference("re");
        await db.query(
          "update public.donations set refund_amount=4000,refunded_at=now(),stripe_refund_ids=array[$2::text] where id=$1",
          [f.id, id],
        );

        const sent = await kit.refund(f, {
          id,
          status: "failed",
          currency: "eur",
        });

        const seen = await kit.stopped(f.finance, sent.id);

        expect(seen.message.settle).toBeUndefined();
        await expect(
          kit.settle(f.finance, seen, "no_money_moved"),
        ).resolves.toMatchObject({
          ok: false,
          hint: "PARKED_MESSAGE_HOLDS_MONEY",
        });
      }));

    it.each(["refund", "dispute"] as const)(
      "settles an incomplete %s message only when Core holds a later valid one",
      (kind) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const id = reference(kind === "refund" ? "re" : "dp");
          const now = Math.floor(Date.now() / 1000);
          await kit[kind](f, { id }, now);
          const broken = { id, status: "strange" };
          const later = await kit[kind](f, broken, now + 60);
          const earlier = await kit[kind](f, broken, now - 60);
          const kept = await kit.stopped(f.finance, later.id);
          const passed = await kit.stopped(f.finance, earlier.id);

          expect(kept.message).toMatchObject({ cause: "incomplete" });
          await expectSettlingRefused(f, kept);
          expect(passed.message).toMatchObject({
            cause: "incomplete",
            settle: "superseded",
          });
          answerOf(await kit.settle(f.finance, passed));
          await expect(kit.event(earlier.id)).resolves.toMatchObject({
            status: "ignored",
          });
        }),
    );

    it("doesn't settle an incomplete message with another amount than Core holds", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference("re");
        const now = Math.floor(Date.now() / 1000);
        await kit.refund(f, { id }, now);

        const sent = await kit.refund(
          f,
          { id, status: "strange", amount: 4100 },
          now - 60,
        );

        const seen = await kit.stopped(f.finance, sent.id);

        expect(seen.message.settle).toBeUndefined();
        await expectSettlingRefused(f, seen);
      }));

    it("settles a message Giving couldn't read when Core holds its refund, and not when it doesn't", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference("re");
        await kit.refund(f, { id });
        const type = "refund.updated";
        const object = { object: "refund", status: "succeeded", amount: 4000 };
        const held = await kit.send(f, type, { ...object, id });

        const lost = await kit.send(f, type, {
          ...object,
          id: reference("re"),
        });

        await kit.deadLetter(held);
        await kit.deadLetter(lost);
        const missing = await kit.stopped(f.finance, lost);

        expect(missing.message).toMatchObject({ cause: "not_read" });
        await expect(
          kit.settle(f.finance, missing, "already_recorded"),
        ).resolves.toMatchObject({
          ok: false,
          hint: "PARKED_MESSAGE_HOLDS_MONEY",
        });
        answerOf(
          await kit.settle(f.finance, await kit.stopped(f.finance, held)),
        );
        await expect(kit.event(held)).resolves.toMatchObject({
          status: "ignored",
          dead_letter_at: null,
        });
        answerOf(await kit.retry(f.finance, missing));
        await expect(kit.event(lost)).resolves.toMatchObject({
          status: "failed",
          due: true,
        });
      }));

    it("doesn't settle a refund that succeeded after Core holds it as failed", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference("re");
        const now = Math.floor(Date.now() / 1000);
        await kit.refund(f, { id, status: "failed" }, now - 60);

        const sent = await kit.send(
          f,
          "refund.updated",
          { object: "refund", id, status: "succeeded", amount: 4000 },
          { created: now },
        );

        await kit.deadLetter(sent);
        const seen = await kit.stopped(f.finance, sent);

        expect(seen.message.settle).toBeUndefined();
        await expect(
          kit.settle(f.finance, seen, "already_recorded"),
        ).resolves.toMatchObject({
          ok: false,
          hint: "PARKED_MESSAGE_HOLDS_MONEY",
        });
      }));

    it.each([
      ["needs_response", "lost", "can't be settled", undefined],
      ["lost", "needs_response", "settles as recorded", "already_recorded"],
      ["needs_response", "won", "can't be settled", undefined],
    ] as const)(
      "with a dispute held as %s, a later %s message %s",
      (first, told, _, settle) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const id = reference("dp");
          const now = Math.floor(Date.now() / 1000);
          await kit.dispute(f, { id, status: first }, now - 60);

          const sent = await kit.send(
            f,
            "charge.dispute.updated",
            { object: "dispute", id, status: told, amount: 2500 },
            { created: now },
          );

          await kit.deadLetter(sent);
          const seen = await kit.stopped(f.finance, sent);

          expect(seen.message.settle).toBe(settle);

          const answer = await kit.settle(
            f.finance,
            seen,
            settle ?? "already_recorded",
          );

          expect(answer.ok).toBe(settle !== undefined);
        }),
    );

    it("doesn't settle a failure while Core holds the refund as paid back", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference("re");
        await kit.refund(f, { id });

        const sent = await kit.send(f, "refund.updated", {
          object: "refund",
          id,
          status: "failed",
          amount: 4000,
        });

        await kit.deadLetter(sent);
        const seen = await kit.stopped(f.finance, sent);

        expect(seen.message.settle).toBeUndefined();
      }));

    it.each(["lost", "won"] as const)(
      "doesn't settle an earlier %s message while Core holds the dispute as open",
      (status) =>
        inTx(db, async () => {
          const f = await kit.gift();
          const id = reference("dp");
          const now = Math.floor(Date.now() / 1000);
          await kit.dispute(f, { id }, now);

          const sent = await kit.send(
            f,
            "charge.dispute.updated",
            { object: "dispute", id, status, amount: 2500 },
            { created: now - 60 },
          );

          await kit.deadLetter(sent);
          const seen = await kit.stopped(f.finance, sent);

          expect(seen.message.settle).toBeUndefined();
        }),
    );

    it("doesn't settle an incomplete earlier loss while Core holds the dispute as open", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference("dp");
        const now = Math.floor(Date.now() / 1000);
        await kit.dispute(f, { id }, now);

        const sent = await kit.dispute(
          f,
          { id, status: "lost", object: "strange" },
          now - 60,
        );

        const other = await kit.dispute(
          f,
          { id, status: "strange", amount: 2600 },
          now - 60,
        );

        for (const broken of [sent, other]) {
          expect(broken.outcome).toBe("needs_review");
          const seen = await kit.stopped(f.finance, broken.id);

          expect(seen.message.cause).toBe("incomplete");
          expect(seen.message.settle).toBeUndefined();
        }
      }));

    it("doesn't settle a total from a list the provider cut short", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference("re");
        await kit.refund(f, { id }, 1);
        await kit.refund(f, { amount: 1000 }, 1);
        const sent = await chargeTotal(f, 4000, [{ id, amount: 4000 }], true);

        const seen = await kit.stopped(f.finance, sent);

        expect(seen.message.settle).toBeUndefined();
        await expectSettlingRefused(f, seen);
      }));

    it("doesn't settle a message Giving couldn't read as one from outside Core, because nobody waited for its payment", () =>
      inTx(db, async () => {
        const { A, finance } = await kit.organization();

        const sent = await kit.send(
          { A, pi: paymentIntent() },
          "refund.updated",
          {
            object: "refund",
            id: reference("re"),
            status: "succeeded",
            amount: 4000,
          },
        );

        await kit.deadLetter(sent);
        const seen = await kit.stopped(finance, sent);

        expect(seen.message).toMatchObject({
          cause: "no_gift",
          canRetry: true,
        });
        expect(seen.message.settle).toBeUndefined();
      }));

    it.each(["asym_operation", "asym_intake"])(
      "doesn't settle a refund that carries Core's own mark %s as one from outside Core",
      (mark) =>
        inTx(db, async () => {
          const { A, finance } = await kit.organization();

          const id = await kit.unmatched({ A, pi: paymentIntent() }, "refund", {
            metadata: { [mark]: randomUUID() },
          });

          const seen = await kit.stopped(finance, id);

          expect(seen.message.cause).toBe("no_gift");
          expect(seen.message.settle).toBeUndefined();
        }),
    );

    it("doesn't settle a won dispute whose message says that the money was taken", () =>
      inTx(db, async () => {
        const f = await kit.gift();

        const sent = await kit.deliver(f, "charge.dispute.funds_withdrawn", {
          object: "dispute",
          id: reference("dp"),
          status: "won",
          amount: 2500,
          currency: "eur",
        });

        const seen = await kit.stopped(f.finance, sent.id);

        expect(seen.message.settle).toBeUndefined();
        await expectSettlingRefused(f, seen);
      }));

    it("doesn't settle a failed refund that carries Core's own mark", () =>
      inTx(db, async () => {
        const f = await kit.gift();

        const sent = await kit.refund(f, {
          status: "failed",
          currency: "eur",
          metadata: { asym_operation: randomUUID() },
        });

        const seen = await kit.stopped(f.finance, sent.id);

        expect(seen.message.settle).toBeUndefined();
        await expectSettlingRefused(f, seen);
      }));

    it("doesn't settle a failed refund while Core is still making one on the gift", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        await db.query(
          "insert into public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount,state) values($1,$2,$3,4000,'claimed')",
          [f.A.tenant, f.id, randomUUID()],
        );
        const sent = await kit.refund(f, { status: "failed", currency: "eur" });

        const seen = await kit.stopped(f.finance, sent.id);

        expect(seen.message.settle).toBeUndefined();
        await expectSettlingRefused(f, seen);
      }));

    it("doesn't settle a failed refund that Core holds as on its way, and records the failure on a new try", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const id = reference("re");
        await kit.refund(f, { id, status: "pending" });

        const sent = await kit.send(f, "refund.updated", {
          object: "refund",
          id,
          status: "failed",
          amount: 4000,
        });

        await kit.deadLetter(sent);
        const seen = await kit.stopped(f.finance, sent);

        expect(seen.message.core).toMatchObject({ state: "pending" });
        expect(seen.message.settle).toBeUndefined();
      }));

    it("doesn't settle a failed refund that may be the one Core reserved money for", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        await db.query(
          "insert into private.staff_refund_activation(tenant_id) values($1)",
          [f.A.tenant],
        );

        const requested = await asCaller(
          db,
          f.finance,
          "select public.request_gift_refund(g.id,4000,null,$2,'Donor asked',true) r from public.posted_gifts g where g.donation_id=$1",
          [f.id, randomUUID()],
        );

        expect(requested.ok, requested.message).toBe(true);
        const sent = await kit.refund(f, { status: "failed", currency: "eur" });

        const seen = await kit.stopped(f.finance, sent.id);

        expect(seen.message.settle).toBeUndefined();
        await expectSettlingRefused(f, seen);
      }));

    async function earlierRefund() {
      const { A, finance } = await kit.organization();
      const id = reference("re");
      const f = await kit.olderGift(A, { refunded: 4000, refundId: id });
      await db.query(
        "insert into public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount,state,provider_reference_id,provider_outcome,finalized_at) values($1,$2,$3,4000,'finalized',$4,'{\"status\":\"succeeded\"}',now())",
        [A.tenant, f.id, randomUUID(), id],
      );
      await db.query("select private.import_legacy_refund_effects()");

      return { A, finance, f, id };
    }

    it.each([
      ["the same refund", {}, "already_recorded"],
      ["another amount", { amount: 3999 }, undefined],
      ["a failure", { status: "failed" }, undefined],
    ] as const)(
      "with an earlier refund whose account is known, %s settles as it should",
      (_, object, settle) =>
        inTx(db, async () => {
          const { A, finance, f, id } = await earlierRefund();
          await db.query(
            "update private.legacy_refund_effects set account=$2,livemode=false,payment_intent=$3 where donation_id=$1",
            [f.id, A.account, f.pi],
          );

          const sent = await kit.send(f, "refund.updated", {
            object: "refund",
            id,
            status: "succeeded",
            amount: 4000,
            ...object,
          });

          await kit.deadLetter(sent);
          const seen = await kit.stopped(finance, sent);

          expect(seen.message.settle).toBe(settle);
        }),
    );

    it("names a message from the provider's test mode and treats it by the same rules", () =>
      inTx(db, async () => {
        const f = await kit.gift();
        const { id } = await kit.refund(f, { currency: "eur" });

        expect((await kit.stopped(f.finance, id)).message.testMode).toBe(true);
        await db.query(
          "update public.payment_account_bindings set status='disconnected',disconnected_at=clock_timestamp() where tenant_id=$1 and provider_account_ref=$2",
          [f.A.tenant, f.A.account],
        );
        const seen = await kit.stopped(f.finance, id);

        answerOf(await kit.retry(f.finance, seen));
        expect((await kit.run(id)).outcome).toBe("needs_review");
      }));

    it("keeps outcomes of the older format apart from what a person confirms", () =>
      inTx(db, async () => {
        const { finance, f, id } = await earlierRefund();
        const sent = await kit.refund(f, { id });
        const seen = await kit.stopped(finance, sent.id);

        expect(seen.message).toMatchObject({
          cause: "earlier_refund",
          core: { state: "earlier", amount: 4000 },
        });
        await expect(
          kit.settle(finance, seen, "already_recorded"),
        ).resolves.toMatchObject({
          ok: false,
          hint: "PARKED_MESSAGE_HOLDS_MONEY",
        });
        expect(outcomeOf(await kit.retry(finance, seen)).outcome).toBe(
          "retried",
        );
      }));
  },
);
