import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  asCaller,
  blockedBy,
  endClean,
  enterAs,
  giftIntake,
  giftOf,
  IN_MIGRATE_JOB,
  outcomeOf,
  paymentIntent,
  pidOf,
  role,
  staff,
  storeEvent,
} from "../issue-2681/wp8a-rest2a-harness";
import { readStagedGift } from "../issue-2681/postgres-result";
import { answerOf, reference, settleKit } from "./settle-message-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "a decision about a message beside Giving's own work, on two connections",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const second = new Client({ connectionString: ADMIN_URL });
    const kit = settleKit(db);
    const beside = settleKit(second);

    beforeAll(async () => {
      await db.connect();
      await second.connect();
    });

    afterAll(async () => {
      await second.end();
      await endClean(db);
    });

    async function committed<T>(client: Client, act: () => Promise<T>) {
      await client.query("begin");

      try {
        const result = await act();
        await client.query("commit");

        return result;
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    }

    async function race<L, R>(left: () => Promise<L>, right: () => Promise<R>) {
      await db.query("begin");
      const pid = await pidOf(second);
      const pending: Promise<R>[] = [];

      try {
        const first = await left();
        const waiting = committed(second, right);
        waiting.catch(() => undefined);
        pending.push(waiting);
        const blocked = await blockedBy(db, pid);
        await db.query("commit");

        return { first, second: await waiting, blocked };
      } finally {
        await db.query("rollback");
        await Promise.allSettled(pending);
      }
    }

    const refused = () =>
      committed(db, async () => {
        const f = await kit.gift();

        const { id } = await kit.refund(f, {
          status: "failed",
          currency: "eur",
        });

        return { f, id, seen: await kit.stopped(f.finance, id) };
      });

    it("lets one of two people decide and tells the other", async () => {
      const { f, id, seen } = await refused();
      const other = await committed(db, () => staff(db, f.A, "admin"));

      const result = await race(
        () => kit.settle(f.finance, seen),
        () => kit.retry(other, seen, second),
      );

      expect(result.blocked).toBe(true);
      expect(answerOf(result.first).outcome).toBe("abandoned");
      expect(result.second).toMatchObject({
        ok: false,
        hint: "PARKED_ALREADY_DECIDED",
      });
      await expect(kit.decisions(id)).resolves.toHaveLength(1);
    });

    it("settles once when the same request arrives twice at the same time", async () => {
      const { f, id, seen } = await refused();

      const result = await race(
        () => kit.settle(f.finance, seen),
        () => kit.settle(f.finance, seen, undefined, second),
      );

      expect(result.blocked).toBe(true);
      expect(answerOf(result.second)).toEqual({
        outcome: "abandoned",
        replayed: true,
      });
      await expect(kit.decisions(id)).resolves.toHaveLength(1);
    });

    it("refuses to settle what the background job took up first", async () => {
      const { f, id, seen } = await refused();
      await committed(db, () => kit.retry(f.finance, seen));

      const result = await race(
        () => kit.run(id),
        () =>
          kit.command(
            f.finance,
            id,
            seen.generation + 1,
            "abandon",
            { seen: seen.message.seen, as: "no_money_moved" },
            { c: second },
          ),
      );

      expect(result.blocked).toBe(true);
      expect(result.first.outcome).toBe("needs_review");
      expect(result.second).toMatchObject({
        ok: false,
        hint: "PARKED_GENERATION_CHANGED",
      });
    });

    it("leaves the background job nothing after a message is settled", async () => {
      const { f, id, seen } = await refused();

      const result = await race(
        () => kit.settle(f.finance, seen),
        () => beside.run(id),
      );

      expect(result.blocked).toBe(true);
      expect(answerOf(result.first).outcome).toBe("abandoned");
      expect(result.second.outcome).toBe("not_claimed");
      await expect(kit.event(id)).resolves.toMatchObject({
        status: "ignored",
      });
    });

    it("doesn't settle a won dispute when Giving records a loss of the same dispute first", async () => {
      const setup = await committed(db, async () => {
        const f = await kit.gift();
        const id = reference("dp");

        const won = await kit.dispute(f, {
          id,
          status: "won",
          currency: "eur",
        });

        const seen = await kit.stopped(f.finance, won.id);

        const lost = await kit.send(f, "charge.dispute.updated", {
          object: "dispute",
          id,
          status: "needs_response",
          amount: 2500,
        });

        return { f, seen, lost };
      });

      expect(setup.seen.message.settle).toBe("no_money_moved");

      const result = await race(
        () => kit.run(setup.lost),
        () => kit.settle(setup.f.finance, setup.seen, undefined, second),
      );

      expect(result.blocked).toBe(true);
      expect(result.first.outcome).toBe("applied");
      expect(result.second).toMatchObject({
        ok: false,
        hint: "PARKED_GENERATION_CHANGED",
      });
      await expect(kit.disputes(setup.f.A)).resolves.toMatchObject([
        { status: "open", cents: 2500, reserved: 2500 },
      ]);
    });

    it("records a late message about the same dispute after the first is settled", async () => {
      const setup = await committed(db, async () => {
        const f = await kit.gift();
        const id = reference("dp");
        await kit.dispute(f, { id }, 1_700_000_100);

        const broken = await kit.dispute(
          f,
          { id, status: "strange" },
          1_700_000_000,
        );

        const lost = await kit.send(
          f,
          "charge.dispute.updated",
          { object: "dispute", id, status: "lost", amount: 2500 },
          { created: 1_700_000_200 },
        );

        return { f, seen: await kit.stopped(f.finance, broken.id), lost };
      });

      const result = await race(
        () => kit.settle(setup.f.finance, setup.seen),
        () => beside.run(setup.lost),
      );

      expect(answerOf(result.first).settledAs).toBe("superseded");
      expect(result.blocked).toBe(true);
      expect(result.second.outcome).not.toBe("needs_review");
      await expect(kit.disputes(setup.f.A)).resolves.toMatchObject([
        { status: "lost", cents: 2500 },
      ]);
    });

    it("posts a gift only after the message that held it back is settled", async () => {
      const { f, seen } = await refused();

      const stage = await committed(db, async () => {
        answerOf(
          await asCaller(
            db,
            f.admin,
            "select jsonb_build_object('set',public.set_auto_posting_enabled($1,true,'Post eligible gifts')) r",
            [f.A.tenant],
          ),
        );

        return readStagedGift(await giftOf(db, f.id)).id;
      });

      const result = await race(
        () => kit.settle(f.finance, seen),
        () => beside.post(stage),
      );

      expect(result.blocked).toBe(true);
      expect(answerOf(result.first).outcome).toBe("abandoned");
      expect(result.second.outcome).toBe("posted");
      await expect(kit.money(f)).resolves.toMatchObject({
        posted: 10_000,
        refunded: 0,
      });
    });

    it("settles after a posting that found the message in its way, and lets the next one through", async () => {
      const { f, seen } = await refused();

      const stage = await committed(db, async () => {
        outcomeOf(
          await asCaller(
            db,
            f.admin,
            "select public.set_auto_posting_enabled($1,true,'Post eligible gifts') r",
            [f.A.tenant],
          ),
        );

        return readStagedGift(await giftOf(db, f.id)).id;
      });

      const result = await race(
        () => kit.post(stage),
        () => kit.settle(f.finance, seen, undefined, second),
      );

      expect(result.blocked).toBe(true);
      expect(result.first.outcome).toBe("waiting");
      expect(answerOf(result.second).outcome).toBe("abandoned");
      const next = await committed(second, () => beside.post(stage));

      expect(next.outcome).toBe("posted");
    });

    it("takes a refund as the one the gift shows once, while two messages claim it", async () => {
      const setup = await committed(db, async () => {
        const f = await kit.gift();
        await db.query(
          "update public.donations set refund_amount=4000,refunded_at=now() where id=$1",
          [f.id],
        );
        const left = await kit.refund(f);
        const right = await kit.refund(f);

        return {
          f,
          left: await kit.stopped(f.finance, left.id),
          right: await kit.stopped(f.finance, right.id),
        };
      });

      expect(setup.left.message.canIdentify).toBe(true);
      expect(setup.right.message.canIdentify).toBe(true);

      const result = await race(
        () => kit.identify(setup.f.finance, setup.left),
        () => kit.identify(setup.f.finance, setup.right, second),
      );

      expect(result.blocked).toBe(true);
      expect(answerOf(result.first).outcome).toBe("retried");
      expect(result.second.ok).toBe(false);
      const money = await kit.money(setup.f);

      expect(money).toMatchObject({ refunded: 4000 });
      expect(money.ids).toHaveLength(1);
    });

    describe("a payment taken outside Core that turns out to be a gift", () => {
      const outside = (paid: boolean) =>
        committed(db, async () => {
          const { A, finance } = await kit.organization();

          const intake = await giftIntake(db, A, {
            lines: [{ amount: 10_000 }],
          });

          const f = { A, pi: paymentIntent(), id: intake.donationId };
          const id = await kit.unmatched(f);
          const payment = await storeEvent(db, A, { pi: f.pi, amount: 10_000 });

          if (paid) {
            await kit.takePayment(payment.id);
          }

          return {
            f,
            finance,
            id,
            payment: payment.id,
            seen: await kit.stopped(finance, id),
          };
        });

      type Outside = Awaited<ReturnType<typeof outside>>;

      const take = async (
        { f, payment }: Outside,
        client: Client,
        by: typeof kit,
      ) => {
        await enterAs(client, "tenant_guard", f.A.tenant);
        await client.query(
          "update public.donations set stripe_payment_intent_id=$2 where id=$1",
          [f.id, f.pi],
        );
        await role(client, null);

        return await by.takePayment(payment);
      };

      const adopt = ({ f, finance, payment }: Outside, c: Client) =>
        kit.adopt(finance, f.A, payment, 10_000, c);

      const ways = {
        "its message arrives": { paid: false, gift: take },
        "a person adopts it": {
          paid: true,
          gift: (made: Outside, client: Client) => adopt(made, client),
        },
      };

      it.each(Object.entries(ways))(
        "gives the message back when %s while a person settles it",
        async (_, { paid, gift }) => {
          const made = await outside(paid);

          expect(made.seen.message.settle).toBe("outside_core");

          const result = await race(
            () => kit.settle(made.finance, made.seen),
            () => gift(made, second, beside),
          );

          expect(answerOf(result.first).outcome).toBe("abandoned");
          expect(result.blocked).toBe(true);
          await expect(kit.event(made.id)).resolves.toMatchObject({
            status: "deferred",
          });
          await expect(kit.due([made.id])).resolves.toEqual([made.id]);
        },
      );

      it.each(Object.entries(ways))(
        "refuses to settle the message when %s first",
        async (_, { paid, gift }) => {
          const made = await outside(paid);

          const result = await race(
            () => gift(made, db, kit),
            () => kit.settle(made.finance, made.seen, undefined, second),
          );

          expect(result.blocked).toBe(true);
          expect(result.second).toMatchObject({
            ok: false,
            hint: "PARKED_GENERATION_CHANGED",
          });
          await expect(kit.due([made.id])).resolves.toEqual([made.id]);
        },
      );
    });
  },
);
