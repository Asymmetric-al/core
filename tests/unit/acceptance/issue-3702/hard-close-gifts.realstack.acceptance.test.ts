import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import {
  dayIn,
  giftOn,
  noonOf,
  postedAfterTheApproval,
  refundBooks,
  refunded,
  releaseRefunds,
} from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  act,
  month,
  softClose,
  tenantAdmin,
} from "./accounting-periods-harness";
import {
  closed,
  fillSlots,
  findingOf,
  notClear,
  readClose,
  tryToClose,
  unfinished,
} from "./hard-close-harness";
import { changeOfGift, givingKit, rowsIn } from "./openings-harness";
import { released } from "./posted-gifts-harness";

const THIRD = month(-3);

const SECOND = month(-2);

const APPLIED = { outcome: "applied" };

const open = (found: number, amount: number | null, items: unknown[]) => ({
  state: "open",
  found,
  amount,
  items,
});

const CLEAR = { state: "clear" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what Giving holds keeps a month from closing for good",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    it("4: counts a gift of the month or earlier until it is in the books, by date and amount alone", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await giftOn(db, org, dayIn(-3, 12));
        await softClose(db, org, THIRD);
        const finding = await findingOf(db, org, THIRD, "gifts");
        expect(finding).toStrictEqual({
          code: "gifts",
          ...open(1, 10_000, [
            {
              kind: "gift",
              id: gift.gift,
              date: dayIn(-3, 12),
              amount: 10_000,
              currency: "usd",
              state: "gift_posted",
            },
          ]),
        });
        await expect(tryToClose(db, org, THIRD)).resolves.toStrictEqual(
          unfinished("gifts"),
        );
        await released(db, org, {}, THIRD);
        await closed(db, org, THIRD);
      }));

    it("4: finds a gift that was posted after its month had closed in the next month, until its own month is reopened and books it", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        await softClose(db, org, THIRD);
        await closed(db, org, THIRD);
        const late = await giftOn(db, org, dayIn(-3, 20));
        await softClose(db, org, SECOND);
        await expect(
          findingOf(db, org, SECOND, "gifts"),
        ).resolves.toMatchObject(open(1, 10_000, [{ id: late.gift }]));
        await expect(tryToClose(db, org, SECOND)).resolves.toStrictEqual(
          unfinished("gifts"),
        );
        await expect(
          act(db, org, "reopen_to_open", THIRD, await tenantAdmin(db, org)),
        ).resolves.toMatchObject(APPLIED);
        await released(db, org, {}, THIRD);
        await softClose(db, org, THIRD);
        await closed(db, org, THIRD);
        await closed(db, org, SECOND);
      }));

    it("4: counts a gift from before the opening that came after the approval, and leaves out one that Giving had before", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const before = await giftOn(db, org, dayIn(-4, 20));
        await postedAfterTheApproval(db, org, before.gift);
        await softClose(db, org, THIRD);
        await expect(findingOf(db, org, THIRD, "gifts")).resolves.toMatchObject(
          open(1, 10_000, [{ id: before.gift }]),
        );
        await postedAfterTheApproval(
          db,
          org,
          before.gift,
          "- interval '1 millisecond'",
        );
        await expect(findingOf(db, org, THIRD, "gifts")).resolves.toMatchObject(
          CLEAR,
        );
      }));

    it("4: shows gifts in intake beside the list and never as a reason", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        await givingKit(db).given(org, noonOf(dayIn(-3, 12)));
        await softClose(db, org, THIRD);
        await expect(readClose(db, org, THIRD)).resolves.toMatchObject({
          gifts_in_intake: 1,
        });
        await closed(db, org, THIRD);
      }));

    it("4: lists the first 20 gifts, oldest first, and counts them all", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gifts = [];

        for (let day = 21; day >= 1; day -= 1) {
          const { gift } = await giftOn(db, org, dayIn(-3, day));
          gifts.unshift(gift);
        }

        const { items, ...rest } = await findingOf(db, org, THIRD, "gifts");
        expect(rest).toMatchObject({ found: 21, amount: 210_000 });
        expect(rowsIn(items).map(({ id }) => id)).toStrictEqual(
          gifts.slice(0, 20),
        );
      }));

    it("4 and 5: never count test payments in production, and count them where Asym is only tried out", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await giftOn(db, org, dayIn(-3, 5));
        await released(db, org, {}, THIRD);
        await refunded(db, org, gift, 4000, dayIn(-3, 10));
        const unbooked = await giftOn(db, org, dayIn(-3, 12));
        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await db.query("SET CONSTRAINTS ALL DEFERRED");

        const itemsOf = async (code: string) =>
          rowsIn((await findingOf(db, org, THIRD, code)).items).map(
            ({ id }) => id,
          );

        const inWorld = async (kind: string, live: boolean) => {
          await role(db, null);
          await db.query("SET LOCAL session_replication_role = replica");

          const { rowCount } = await db.query(
            `UPDATE public.payment_account_bindings AS b SET livemode = $2
               FROM public.posted_gifts AS g
              WHERE g.id = $1 AND b.id = g.payment_account_binding_id`,
            [unbooked.gift, live],
          );

          expect(rowCount).toBe(1);
          await db.query("SET LOCAL session_replication_role = origin");
          await db.query(
            `CREATE OR REPLACE FUNCTION private.environment_kind()
             RETURNS TEXT LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
             AS $$ SELECT '${kind}'::TEXT $$`,
          );

          return [await itemsOf("gifts"), await itemsOf("gift_changes")];
        };

        const both = [[unbooked.gift], [gift.gift]];
        await expect(inWorld("shared", false)).resolves.toStrictEqual(both);
        await expect(inWorld("production", true)).resolves.toStrictEqual(both);
        await expect(inWorld("production", false)).resolves.toStrictEqual([
          [],
          [],
        ]);
      }));

    it("5: waits for the release of a refund, and for a dispute, a correction and a void", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await giftOn(db, org, dayIn(-3, 5));
        await released(db, org, {}, THIRD);
        await refunded(db, org, gift, 4000, dayIn(-3, 10));
        await expect(
          findingOf(db, org, THIRD, "gift_changes"),
        ).resolves.toMatchObject(
          open(1, null, [{ id: gift.gift, what: "refund" }]),
        );
        await releaseRefunds(db, org);
        await softClose(db, org, THIRD);
        await db.query("SAVEPOINT refunds_booked");
        await closed(db, org, THIRD);

        for (const [kind, what] of [
          ["dispute_reversal", "dispute"],
          ["correction_delta", "correction"],
          ["void", "void"],
        ] as const) {
          await db.query("ROLLBACK TO SAVEPOINT refunds_booked");
          await changeOfGift(db, gift.gift, kind, -6000, noonOf(dayIn(-3, 15)));
          await expect(
            findingOf(db, org, THIRD, "gift_changes"),
          ).resolves.toMatchObject(open(1, null, [{ id: gift.gift, what }]));
          await expect(tryToClose(db, org, THIRD)).resolves.toStrictEqual(
            unfinished("gift_changes"),
          );
        }
      }));

    it("6: waits for a message of the provider that Giving has not worked off", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await giftOn(db, org, dayIn(-3, 5));
        await released(db, org, {}, THIRD);

        const told = {
          status: "succeeded",
          cents: 4000,
          at: noonOf(dayIn(-3, 10)),
          created: noonOf(dayIn(-3, 10)),
        };

        const { id, event } = await givingKit(db).refund(org, gift.stage, {
          ...told,
          worked: false,
        });

        await expect(
          findingOf(db, org, THIRD, "provider_messages"),
        ).resolves.toMatchObject(
          open(1, null, [{ date: dayIn(-3, 10), what: "refund" }]),
        );
        await softClose(db, org, THIRD);
        await expect(tryToClose(db, org, THIRD)).resolves.toStrictEqual(
          unfinished("provider_messages"),
        );
        await givingKit(db).workedOff("refund", event);
        await expect(notClear(db, org, THIRD)).resolves.toStrictEqual([
          "gift_changes",
        ]);
        expect(id).toBeTruthy();
        await releaseRefunds(db, org, {});
        await closed(db, org, THIRD);
      }));
  },
);
