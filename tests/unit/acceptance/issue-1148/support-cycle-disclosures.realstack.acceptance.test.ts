import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { effectsKit } from "../issue-1041/accounting-effects-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import { setZone } from "../issue-1184/expense-program-harness";
import {
  approvedExpense,
  handedOver,
  longOpenOrg,
  paying,
  recorded,
} from "../issue-1212/claim-payment-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "../issue-3702/accounting-periods-harness";
import { givingKit } from "../issue-3702/openings-harness";
import {
  behindTheGuards,
  chargeOf,
  correctedAt,
  dayIn,
  disputeMoved,
  giftOn,
  movedTo,
  noonOf,
  processorFor,
  refundFailed,
  refundOf,
  refunded,
} from "./support-cycle-gifts";
import {
  cyclesFor,
  flush,
  give,
  link,
  monthStart,
  settleAgain,
  settlementOf,
  startEntity,
  supportAccount,
} from "./support-cycle-harness";

const NOTHING = { count: 0, amountMinor: "0" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1145 tells the truth beside the figures",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const from = month(-2);

    const world = async () => {
      const org = await effectsKit(db).books({
        ready: false,
        confirmed: false,
      });

      const ana = await supportAccount(db, org, "Ana and Bo", {
        openedOn: from,
      });

      await link(db, org, ana.assignment, "fund", org.fund);

      return { org, cycles: cyclesFor(db, org) };
    };

    const givenInParts = async () => {
      const { org, cycles } = await world();

      const water = await supportAccount(db, org, "Clean water", {
        first: false,
        openedOn: from,
      });

      const wells = await addFund(db, org, "Wells");
      const pumps = await addFund(db, org, "Pumps");
      await startEntity(db, org, { from, zone: "UTC" });

      const gift = await giftOn(db, org, dayIn(-2, 5), [
        { amount: 6000, fund: org.fund },
        { amount: 3000, fund: wells },
        { amount: 1000, fund: pumps },
      ]);

      const counting = async (fund: string) => {
        await flush(db);
        await link(db, org, water.assignment, "fund", fund);
        await settleAgain(db, org.tenant, gift.gift);
      };

      return { org, cycles, gift, wells, pumps, counting };
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const loss = async () => {
      const org = await effectsKit(db).books({
        ready: false,
        confirmed: false,
      });

      const ana = await supportAccount(db, org, "Ana", {
        openedOn: "2026-11-01",
      });

      await link(db, org, ana.assignment, "fund", org.fund);
      await startEntity(db, org, { from: "2026-11-01" });

      const gift = await giftOn(db, org, "2026-11-05", [
        { amount: 10_000, fund: org.fund },
      ]);

      const giving = givingKit(db);
      const created = noonOf("2026-11-14");

      const { id } = await giving.dispute(org, gift.stage, {
        status: "lost",
        cents: 6000,
        created,
        at: created,
      });

      await flush(db);

      const more = async () => {
        await behindTheGuards(
          db,
          ["private.gift_dispute_steps"],
          `INSERT INTO private.gift_dispute_steps
            (tenant_id,gift_dispute_id,step,kind,amount_cents,gift_cents,line_shares,event_id,happened_at,recorded_at,returned_by)
           SELECT tenant_id,id,2,'lost_more',8000,8000,'{}',last_event_id,'2026-12-10 12:00Z',now(),'re_test'
             FROM public.gift_disputes WHERE tenant_id=$1 AND dispute_id=$2`,
          [org.tenant, id],
        );
        await db.query(
          `SELECT private.book_gift_effect(tenant_id,id,donation_id,$2,2000,NULL,'dispute',FALSE)
           FROM public.posted_gifts WHERE id=$1`,
          [gift.gift, `${id}/2`],
        );
        await flush(db);
      };

      return { org, gift, more, cycles: cyclesFor(db, org) };
    };

    it("holds December alone when a second dispute loss cannot be counted", () =>
      inTx(db, async () => {
        const { org, cycles, more } = await loss();
        await db.query(
          "CREATE FUNCTION pg_temp.refuse_loss() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refuse_loss'; END $$",
        );
        await db.query(
          "CREATE TRIGGER refuse_loss BEFORE INSERT ON private.field_account_occurrences FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse_loss()",
        );
        await more();

        const gaps = await db.query(
          "SELECT first_day::text FROM private.field_account_gift_gaps($1,$2,'usd','2026-11-01 05:00Z','America/New_York')",
          [org.tenant, org.entity],
        );

        expect(gaps.rows).toEqual([{ first_day: "2026-12-10" }]);
        await expect(cycles.review()).resolves.toMatchObject({
          state: "ready_for_close",
          review: { accountSide: { closing: "4000" } },
        });
        await cycles.closeNext();
        await expect(cycles.review()).resolves.toMatchObject({
          holds: [{ code: "gift_error" }],
        });
      }));

    it("compares each dispute loss with its own provider day", () =>
      inTx(db, async () => {
        const { cycles, more, gift } = await loss();
        await more();
        await behindTheGuards(
          db,
          ["private.gift_dispute_steps"],
          "UPDATE private.gift_dispute_steps SET happened_at=happened_at + interval '1 day' WHERE tenant_id=(SELECT tenant_id FROM public.posted_gifts WHERE id=$1) AND kind='lost_more'",
          [gift.gift],
        );
        await expect(cycles.review()).resolves.toMatchObject({
          review: { advisories: [] },
        });
        await cycles.closeNext();
        await expect(cycles.review()).resolves.toMatchObject({
          review: { advisories: [{ code: "provider_day_differs", count: 1 }] },
        });
      }));

    it("keeps a charge available exactly at the cycle end pending", () =>
      inTx(db, async () => {
        const { org, gift, cycles } = await loss();
        await processorFor(db, org).counts({
          ...chargeOf(gift, "2026-11-05", 10_000, 320),
          available_on: Date.parse("2026-12-01T05:00:00Z") / 1000,
        });
        await expect(cycles.review()).resolves.toMatchObject({
          review: { settlement: { pending: 1, available: 0 } },
        });
      }));

    it("finds the processor's record of a refund, of its failure and of a dispute for each part of the gift", () =>
      inTx(db, async () => {
        const { org, cycles, gift, wells, pumps, counting } =
          await givenInParts();

        const refund = await refunded(db, org, gift, 2000, dayIn(-2, 8));
        await refundFailed(db, org, gift, 2000, dayIn(-2, 10), refund);

        const told = (status: string, day: number) => ({
          status,
          cents: 10_000,
          at: noonOf(dayIn(-2, day)),
          created: noonOf(dayIn(-2, 14)),
        });

        const giving = givingKit(db);
        const { id } = await giving.dispute(org, gift.stage, told("lost", 14));
        await giving.dispute(org, gift.stage, { ...told("won", 20), id });
        await counting(wells);

        const [paid, back, failed, lost, won] = [
          chargeOf(gift, dayIn(-2, 5), 10_000, 320),
          refundOf(gift, refund, dayIn(-2, 8), 2000),
          refundOf(gift, refund, dayIn(-2, 10), 2000, true),
          disputeMoved(gift, id, dayIn(-2, 14), 10_000),
          disputeMoved(gift, id, dayIn(-2, 20), 10_000, { back: true }),
        ] as const;

        await processorFor(db, org).counts(paid, back, failed, lost, won);

        await expect(cycles.review()).resolves.toMatchObject({
          state: "ready_for_close",
          review: {
            items: 10,
            accountSide: { closing: "9000" },
            settlement: { available: 10, notSeen: 0, notRead: 0, noSource: 0 },
          },
        });
        await cycles.closeNext();
        await counting(pumps);
        await expect(cycles.review()).resolves.toMatchObject({
          review: { items: 5, lateItems: 5, settlement: { available: 5 } },
        });
        await cycles.closeNext();

        const records = [
          ["gift", 5, paid],
          ["gift_reversal", 8, back],
          ["gift_reinstated", 10, failed],
          ["gift_reversal", 14, lost],
          ["gift_reinstated", 20, won],
        ] as const;

        const rows = (number: number, times: number) =>
          records.flatMap(([kind, day, record]) =>
            Array.from({ length: times }, () => ({
              number,
              kind,
              day: dayIn(-2, day),
              settlement: "available",
              component_id: record.id,
              revision: 1,
            })),
          );

        await expect(settlementOf(db, org.tenant)).resolves.toEqual([
          ...rows(1, 2),
          ...rows(2, 1),
        ]);
      }));

    it("counts a refund whose day the provider changed once in each cycle that has a part of it", () =>
      inTx(db, async () => {
        const { org, cycles, gift, wells, pumps, counting } =
          await givenInParts();

        const giving = givingKit(db);
        const created = `${dayIn(-2, 20)}T23:45:00Z`;

        const refund = {
          id: `re_${randomUUID().replaceAll("-", "")}`,
          cents: 2000,
          created,
        };

        await giving.refund(org, gift.stage, {
          ...refund,
          status: "succeeded",
          at: `${dayIn(-2, 21)}T00:10:00Z`,
        });
        await counting(wells);
        await giving.refund(org, gift.stage, {
          ...refund,
          status: "pending",
          at: created,
        });

        const differs = [{ code: "provider_day_differs", count: 1 }];

        await expect(cycles.review()).resolves.toMatchObject({
          state: "ready_for_close",
          review: { items: 4, advisories: differs },
        });
        await cycles.closeNext();
        await counting(pumps);
        await expect(cycles.review()).resolves.toMatchObject({
          state: "ready_for_close",
          review: { items: 2, lateItems: 2, advisories: differs },
        });
        await cycles.closeNext();
        await expect(cycles.review()).resolves.toMatchObject({
          review: { items: 0, advisories: [] },
        });
      }));

    it("tells records that were not read to the end of the period from money that has none", () =>
      inTx(db, async () => {
        const { org, cycles } = await world();
        await startEntity(db, org, { from });
        await giftOn(db, org, dayIn(-2, 5), [{ amount: 900, fund: org.fund }]);
        await give(db, org, org.fund, 300, dayIn(-2, 6));

        const { endsAt } = await cycles.review();

        const readUntil = async (short: string) => {
          await role(db, null);
          await db.query(
            "UPDATE private.settlement_accounts SET complete_until = $2::timestamptz - $3::interval WHERE tenant_id = $1",
            [org.tenant, endsAt, short],
          );
        };

        const notRead = {
          state: "ready_for_close",
          review: {
            settlement: { notRead: 1, notSeen: 0, noSource: 1 },
            advisories: [],
          },
        };

        await expect(cycles.review()).resolves.toMatchObject(notRead);
        await processorFor(db, org).counts();
        await readUntil("1 microsecond");
        await expect(cycles.review()).resolves.toMatchObject(notRead);
        await readUntil("0");
        await expect(cycles.review()).resolves.toMatchObject({
          state: "ready_for_close",
          review: {
            settlement: { notRead: 0, notSeen: 1, noSource: 1 },
            advisories: [{ code: "settlement_not_seen", count: 1 }],
          },
        });
      }));

    it("keeps what somebody was paid too much apart from what others are still owed", () =>
      inTx(db, async () => {
        const org = await longOpenOrg(db);
        await supportAccount(db, org, "Ana and Bo", { first: false });
        await startEntity(db, org, { from: monthStart(0) });

        const owed = async (amountMinor: number) =>
          (await approvedExpense(db, org, { amountMinor })).amountId;

        await owed(1000);
        const partly = await owed(900);
        const overpaid = await owed(500);
        const settled = await owed(700);
        await handedOver(db, org, [partly, overpaid, settled]);

        for (const payment of [
          paying(org, { [partly]: 400 }),
          paying(org, { [overpaid]: 2200 }, { overpaidMinor: 1700 }),
          paying(org, { [settled]: 700 }),
        ]) {
          await recorded(db, org.finance, payment);
        }

        await expect(cyclesFor(db, org).review()).resolves.toMatchObject({
          review: {
            accountSide: { closing: "0" },
            openReimbursements: { count: 2, amountMinor: "1500" },
            overpaidReimbursements: { count: 1, amountMinor: "1700" },
          },
        });
      }));

    it("names a gift that counts for nobody as it stands now, and none that the figures hold", () =>
      inTx(db, async () => {
        const { org, cycles } = await world();
        const nobody = await addFund(db, org, "For nobody yet");
        const neither = await addFund(db, org, "For nobody either");
        const inside = dayIn(-2, 20);
        const after = dayIn(-1, 3);
        const gifts: string[] = [];

        const given = async (amount: number, fund: string) => {
          const gift = await giftOn(db, org, dayIn(-2, 5), [{ amount, fund }]);
          gifts.push(gift.gift);

          return gift;
        };

        const moved = async (
          amount: number,
          [first, then]: readonly [string, string],
          on: string,
        ) => {
          const { gift } = await given(amount, first);
          const move = await movedTo(db, org, gift, then);
          await correctedAt(db, move, noonOf(on));
        };

        await given(100, nobody);
        await moved(200, [nobody, org.fund], inside);
        await moved(400, [org.fund, nobody], inside);
        await moved(800, [org.fund, nobody], after);
        await moved(1600, [nobody, neither], inside);
        await refunded(db, org, await given(3200, nobody), 200, inside);
        await refunded(db, org, await given(6400, nobody), 6400, inside);
        await moved(12_800, [nobody, org.fund], after);
        await startEntity(db, org, { from });

        for (const gift of gifts) {
          await settleAgain(db, org.tenant, gift);
        }

        await expect(cycles.review()).resolves.toMatchObject({
          state: "ready_for_close",
          laterItems: 2,
          review: {
            accountSide: {
              increase: "1400",
              decrease: "-400",
              closing: "1000",
            },
            unlinked: {
              funds: { count: 4, amountMinor: String(100 + 400 + 1600 + 3000) },
              missionaries: NOTHING,
            },
          },
        });
        await cycles.closeNext();
        await expect(cycles.review()).resolves.toMatchObject({
          laterItems: 0,
          review: {
            accountSide: { increase: "12800", decrease: "-800" },
            unlinked: { funds: NOTHING, missionaries: NOTHING },
          },
        });
      }));

    it("names what is left of a gift for a missionary who counts for nobody", () =>
      inTx(db, async () => {
        const { org, cycles } = await world();
        const missionary = await addMissionary(db, org, "Unlinked");
        await startEntity(db, org, { from });

        const shared = await giftOn(db, org, dayIn(-2, 5), [
          { amount: 6000, fund: org.fund },
          { amount: 4000, missionary },
        ]);

        const whole = await giftOn(db, org, dayIn(-2, 6), [
          { amount: 700, missionary },
        ]);

        await refunded(db, org, shared, 5000, dayIn(-2, 8));

        const named = {
          funds: NOTHING,
          missionaries: { count: 2, amountMinor: "2700" },
        };

        await expect(cycles.review()).resolves.toMatchObject({
          review: {
            accountSide: { increase: "6000", decrease: "-3000" },
            unlinked: named,
            advisories: [{ code: "missionary_without_account", count: 2 }],
          },
        });
        await refunded(db, org, whole, 700, dayIn(-2, 9));
        await expect(cycles.review()).resolves.toMatchObject({
          review: {
            unlinked: { missionaries: { count: 1, amountMinor: "2000" } },
            advisories: [{ code: "missionary_without_account", count: 1 }],
          },
        });
      }));

    it("keeps in a closed cycle what counted for nobody then, whatever becomes of it", () =>
      inTx(db, async () => {
        const { org, cycles, gift, wells, counting } = await givenInParts();

        const closedWith = async () => {
          const read = await cycles.read();

          return read.outcome === "found"
            ? read.answer.closed.map(({ review }) => review.unlinked.funds)
            : [];
        };

        await cycles.closeNext();
        const then = [{ count: 1, amountMinor: "4000" }];
        await expect(closedWith()).resolves.toEqual(then);
        await refunded(db, org, gift, 5000, dayIn(-2, 8));
        await counting(wells);

        await expect(cycles.review()).resolves.toMatchObject({
          review: {
            accountSide: {
              opening: "6000",
              increase: "3000",
              decrease: "-4500",
            },
            unlinked: { funds: NOTHING },
          },
        });
        await expect(closedWith()).resolves.toEqual(then);
      }));

    it("puts a gift that counts for nobody on the day that the accounts would", () =>
      inTx(db, async () => {
        const { org, cycles } = await world();
        const nobody = await addFund(db, org, "For nobody yet");
        await setZone(db, org.entity, "UTC");
        await startEntity(db, org, { from, zone: "America/New_York" });

        for (const [day, amount] of [
          [from, 100],
          [dayIn(-2, 2), 200],
          [dayIn(-1, 1), 400],
          [dayIn(-1, 2), 800],
        ] as const) {
          await givingKit(db).posted(org, `${day}T02:00:00Z`, [
            { amount, fund: nobody },
          ]);
        }

        await expect(cycles.review()).resolves.toMatchObject({
          review: { unlinked: { funds: { count: 2, amountMinor: "600" } } },
        });
        await cycles.closeNext();
        await expect(cycles.review()).resolves.toMatchObject({
          review: { unlinked: { funds: { count: 1, amountMinor: "800" } } },
        });
      }));
  },
);
