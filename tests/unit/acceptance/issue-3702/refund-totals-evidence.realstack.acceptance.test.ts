import { describe, expect, it, test } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  paymentIntent,
} from "../issue-2681/wp8a-rest2a-harness";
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
  } = refundTotalKit();

  type Gift = Awaited<ReturnType<typeof charged>>;

  type Payment = Pick<Gift, "A" | "pi" | "charge">;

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
