import { describe, expect, it, test } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { answerOf, reference } from "./settle-message-harness";

import { refundTotalKit } from "./refund-total-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("a refund total without a list of refunds", () => {
  const { db, kit, charged, refund, at, hideAmounts, total, stop } =
    refundTotalKit();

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
});
