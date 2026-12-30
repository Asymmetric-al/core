import { describe, expect, it, test } from "vitest";
import { z } from "zod";
import {
  ADMIN_URL,
  asCaller,
  claim,
  IN_MIGRATE_JOB,
  inTx,
  outcomeOf,
  report,
  windowEndsIn,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRow } from "../issue-2681/postgres-result";
import { sqlOf } from "./posted-gifts-harness";
import { answerOf, reference } from "./settle-message-harness";

import { AT, refundTotalKit } from "./refund-total-harness";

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
    open,
    migration,
    upgrade,
    refuseDowngrade,
  } = refundTotalKit();

  type Gift = Awaited<ReturnType<typeof charged>>;

  describe("when a failure is told late", () => {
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
  });
});
