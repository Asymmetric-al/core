import { Client } from "pg";
import { describe, expect, it, test } from "vitest";
import { committing } from "../issue-2674/database-rules-harness";
import { removeTwoTenants } from "../issue-2681/wp8a-p2r1a-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  pidOf,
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
    hideAmounts,
    total,
    stop,
    ended,
    allowPosting,
    open,
    migration,
    upgrade,
    refuseDowngrade,
  } = refundTotalKit();

  type Gift = Awaited<ReturnType<typeof charged>>;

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
});
