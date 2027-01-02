import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import {
  bookedFor,
  dayIn,
  giftOn,
  refunded,
  releaseRefunds,
} from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { month, softClose } from "./accounting-periods-harness";
import { NO_WORDS, decide, termsKit } from "./donor-terms-harness";
import {
  closed,
  fillSlots,
  findingOf,
  notClear,
  tryToClose,
  unfinished,
} from "./hard-close-harness";
import { decided } from "./missionary-gifts-harness";
import { givingKit } from "./openings-harness";
import {
  answered,
  chargedOtherwise,
  kindsOf,
  lineKey,
  linesOf,
  onlyLine,
  placed,
  placedBooks,
  takenInByStaff,
} from "./placed-gifts-harness";
import { linesFor, released } from "./posted-gifts-harness";

const THIRD = month(-3);

const DAY = dayIn(-3, 12);

const FREE = "without_donor_restrictions";

const CLOSES = { notClear: [], outcome: "applied" };

const NOTHING_BACK = { deductibility_policy: "fully_deductible" };

const A_MEAL = {
  deductibility_policy: "has_goods_services",
  goods_services_fmv: 500,
  quid_pro_quo: "A banquet meal",
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a gift that staff placed reaches the books and its month closes",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    async function keptOpen(org: Books, gift: string, state: string) {
      await expect(findingOf(db, org, THIRD, "gifts")).resolves.toMatchObject({
        state: "open",
        found: 1,
        items: [{ id: gift, state }],
      });
      await expect(tryToClose(db, org, THIRD)).resolves.toStrictEqual(
        unfinished("gifts"),
      );
    }

    async function closesOnceReleased(org: Books) {
      await released(db, org, {}, THIRD);

      return {
        notClear: await notClear(db, org, THIRD),
        outcome: (await closed(db, org, THIRD)).outcome,
      };
    }

    it("closes the month of a gift of 100.00 that staff split into 60.00 and 40.00 before they approved it", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);

        const { gift } = await placed(
          db,
          org,
          DAY,
          [{ amount: 10_000 }],
          [{ amount: 6000 }, { amount: 4000, fund: relief }],
        );

        await softClose(db, org, THIRD);
        await expect(
          decide(db, org, { fund: org.fund, key: NO_WORDS }),
        ).resolves.toMatchObject({
          data: { outcome: "refused", reason: "terms_not_found" },
        });
        await keptOpen(org, gift, "gift_with_undecided_terms");
        const [general, moved] = await linesOf(db, gift);
        await answered(db, org, org.fund, [lineKey(`${general?.id}`)]);
        await keptOpen(org, gift, "gift_with_undecided_terms");
        await answered(db, org, relief, [lineKey(`${moved?.id}`)]);
        await expect(closesOnceReleased(org)).resolves.toStrictEqual(CLOSES);
        await expect(linesFor(db, gift)).resolves.toStrictEqual([
          ["processor_clearing", org.fund, "debit", 6000, "not_applicable"],
          ["processor_clearing", relief, "debit", 4000, "not_applicable"],
          ["contribution_income", org.fund, "credit", 6000, FREE],
          ["contribution_income", relief, "credit", 4000, FREE],
        ]);
      }));

    it("closes the month of a gift that staff moved whole to another Fund", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);

        const { gift } = await placed(
          db,
          org,
          DAY,
          [{ amount: 10_000 }],
          [{ amount: 10_000, fund: relief }],
        );

        await softClose(db, org, THIRD);
        await expect(
          decide(db, org, { fund: org.fund, key: NO_WORDS }),
        ).resolves.toMatchObject({
          data: { outcome: "refused", reason: "terms_not_found" },
        });
        await keptOpen(org, gift, "gift_with_undecided_terms");
        await answered(db, org, relief, [lineKey(await onlyLine(db, gift))]);
        await expect(closesOnceReleased(org)).resolves.toStrictEqual(CLOSES);
      }));

    it("closes the month of a payment of 25.00 that came without a checkout and that staff took in", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const gift = await takenInByStaff(db, org, DAY, relief);
        await softClose(db, org, THIRD);
        await keptOpen(org, gift, "gift_with_undecided_terms");
        await answered(db, org, relief, [lineKey(await onlyLine(db, gift))]);
        await expect(closesOnceReleased(org)).resolves.toStrictEqual(CLOSES);
      }));

    it("closes the month of a monthly gift of 25.00 that was charged as 27.00 and that staff took in", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);

        const gift = await chargedOtherwise(
          db,
          org,
          DAY,
          [{ fund: relief, cents: 2500 }],
          [2700],
        );

        await softClose(db, org, THIRD);
        await keptOpen(org, gift, "gift_with_undecided_terms");
        await answered(db, org, relief, [lineKey(await onlyLine(db, gift))]);
        await expect(closesOnceReleased(org)).resolves.toStrictEqual(CLOSES);
      }));

    it("closes the month of a gift that isn’t tax-deductible, also when all of it is refunded", () =>
      inTx(db, async () => {
        const { org } = await placedBooks(db);
        const kit = termsKit(db);
        await kit.answerFund(org, { deductibility_policy: "non_deductible" });
        const gift = await giftOn(db, org, DAY);
        await softClose(db, org, THIRD);
        await expect(findingOf(db, org, THIRD, "gifts")).resolves.toMatchObject(
          { items: [{ id: gift.gift, state: "gift_with_undecided_terms" }] },
        );
        await decided(db, org, org.fund, NO_WORDS);
        await released(db, org, {}, THIRD);
        await refunded(db, org, gift, 10_000, dayIn(-3, 20));
        await expect(notClear(db, org, THIRD)).resolves.toStrictEqual([
          "gift_changes",
        ]);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toMatchObject([
          { event: "refund", date: dayIn(-3, 20) },
        ]);
        await closed(db, org, THIRD);
      }));

    it("closes the month of a card payment to a Fund for gifts in kind after staff answer the tax question of its line", () =>
      inTx(db, async () => {
        const { org } = await placedBooks(db);
        const goods = await addFund(db, org, "Used computers");
        const kit = termsKit(db);
        await kit.answerFund(
          { ...org, fund: goods },
          {
            deductibility_policy: "in_kind",
            in_kind_description: "Used computers",
          },
        );

        const { gift } = await givingKit(db).posted(org, `${DAY}T12:00:00Z`, [
          { amount: 10_000, fund: goods },
        ]);

        await decided(db, org, goods, NO_WORDS);
        await softClose(db, org, THIRD);
        await keptOpen(org, gift, "contribution_not_confirmed");
        const receipt = await kit.receipts(gift);
        await kit.answerLine(org, gift, 1, NOTHING_BACK);
        await expect(kit.receipts(gift)).resolves.toStrictEqual(receipt);
        await expect(closesOnceReleased(org)).resolves.toStrictEqual(CLOSES);
      }));

    it("closes the month of a card payment that staff split partly into a Fund for gifts in kind, once one answer covers all the donor gave", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const goods = await addFund(db, org, "Used computers");
        const kit = termsKit(db);
        await kit.answerFund(
          { ...org, fund: goods },
          {
            deductibility_policy: "in_kind",
            in_kind_description: "Used computers",
          },
        );

        const { gift } = await placed(
          db,
          org,
          DAY,
          [{ amount: 7000 }, { amount: 3000, fund: relief }],
          [{ amount: 6000 }, { amount: 4000, fund: goods }],
        );

        for (const { id, fund } of await linesOf(db, gift)) {
          await answered(db, org, `${fund}`, [lineKey(id)]);
        }

        await softClose(db, org, THIRD);
        await keptOpen(org, gift, "contribution_not_confirmed");
        const receipt = await kit.receipts(gift);
        await kit.answerLine(org, gift, 1, NOTHING_BACK);
        await keptOpen(org, gift, "contribution_not_confirmed");
        await kit.answerLine(org, gift, 2, {
          deductibility_policy: "non_deductible",
        });
        await keptOpen(org, gift, "contribution_not_confirmed");
        await kit.answerLine(org, gift, 2, NOTHING_BACK);
        await expect(kit.receipts(gift)).resolves.toStrictEqual(receipt);
        await expect(closesOnceReleased(org)).resolves.toStrictEqual(CLOSES);
      }));

    it("keeps a gift that staff split waiting when the donor got something for it", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);

        const { gift } = await placed(
          db,
          org,
          DAY,
          [{ amount: 10_000 }],
          [{ amount: 6000 }, { amount: 4000, fund: relief }],
        );

        await termsKit(db).answerLine(org, gift, 1, {
          deductibility_policy: "has_goods_services",
          goods_services_fmv: 500,
          quid_pro_quo: "A book",
        });
        await softClose(db, org, THIRD);
        await keptOpen(org, gift, "exchange_payment");
        await expect(kindsOf(db, org, THIRD)).resolves.toStrictEqual([
          [gift, "waits", "exchange_payment"],
        ]);
      }));

    async function partWithMeal(first: JsonObject, later: JsonObject) {
      const { org, relief } = await placedBooks(db);
      const kit = termsKit(db);
      await kit.answerFund({ ...org, fund: relief }, first);

      const { gift } = await placed(
        db,
        org,
        DAY,
        [{ amount: 10_000 }],
        [{ amount: 6000 }, { amount: 4000, fund: relief }],
      );

      await kit.answerFund({ ...org, fund: relief }, later);

      for (const { id, fund } of await linesOf(db, gift)) {
        await answered(db, org, `${fund}`, [lineKey(id)]);
      }

      await softClose(db, org, THIRD);
      await keptOpen(org, gift, "exchange_payment");

      return { org, gift, kit };
    }

    it("keeps a gift waiting whose receipt says that the donor got a meal for one part, whatever staff answer about the donor’s own line", () =>
      inTx(db, async () => {
        const { org, gift, kit } = await partWithMeal(A_MEAL, NOTHING_BACK);

        for (const answer of [
          NOTHING_BACK,
          { deductibility_policy: "non_deductible" },
        ]) {
          await kit.answerLine(org, gift, 1, answer);
          await keptOpen(org, gift, "exchange_payment");
        }

        await expect(kindsOf(db, org, THIRD)).resolves.toStrictEqual([
          [gift, "waits", "exchange_payment"],
        ]);
      }));

    it("closes the month of a gift whose Fund comes with a meal only since, once staff say what this donor got", () =>
      inTx(db, async () => {
        const { org, gift, kit } = await partWithMeal(NOTHING_BACK, A_MEAL);
        await kit.answerLine(org, gift, 1, NOTHING_BACK);
        await expect(closesOnceReleased(org)).resolves.toStrictEqual(CLOSES);
      }));

    it("closes the month of a gift that staff split once they confirm that the donor got no meal for the very part that says so", () =>
      inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const school = await addFund(db, org, "School");
        const kit = termsKit(db);
        await kit.answerFund({ ...org, fund: relief }, A_MEAL);

        const { gift } = await placed(
          db,
          org,
          DAY,
          [{ amount: 6000 }, { amount: 4000, fund: relief }],
          [
            { amount: 3000 },
            { amount: 3000, fund: school },
            { amount: 4000, fund: relief },
          ],
        );

        for (const { id, fund } of await linesOf(db, gift)) {
          await answered(db, org, `${fund}`, [lineKey(id)]);
        }

        await softClose(db, org, THIRD);
        await kit.answerLine(org, gift, 1, NOTHING_BACK);
        await keptOpen(org, gift, "exchange_payment");
        await kit.answerLine(org, gift, 2, NOTHING_BACK);
        await expect(closesOnceReleased(org)).resolves.toStrictEqual(CLOSES);
      }));
  },
);
