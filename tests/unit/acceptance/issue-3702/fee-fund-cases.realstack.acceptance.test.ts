import assert from "node:assert/strict";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { dayIn } from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { month, softClose } from "./accounting-periods-harness";
import { FEE_FUND, PAYER, RESTRICTED_FUND, feeStory } from "./fee-fund-story";
import type { FeeStory } from "./fee-fund-story";
import {
  chargeOf,
  linkedChecking,
  money,
  paidOn,
  processorFor,
  releaseAll,
} from "./payouts-harness";

type Case = [
  what: string,
  story: (story: FeeStory, db: Client) => Promise<void>,
  held: Record<string, number>,
];

const DONORS = 50;

const CASES: Case[] = [
  [
    "100.00 with nothing added",
    async ({ paidByCard }) => {
      await paidByCard({ Africa: 10_000 }, { fee: 320 });
    },
    { Africa: 10_000, [PAYER]: -320 },
  ],
  [
    "too much added, at the nonprofit rate",
    async ({ paidByCard }) => {
      await paidByCard({ Africa: 10_000 }, { added: 330, fee: 257 });
    },
    { Africa: 10_000, [FEE_FUND]: 330, [PAYER]: -257 },
  ],
  [
    "too little added, for American Express",
    async ({ paidByCard }) => {
      await paidByCard({ Africa: 10_000 }, { added: 330, fee: 392 });
    },
    { Africa: 10_000, [FEE_FUND]: 330, [PAYER]: -392 },
  ],
  [
    "too little added, for a card from abroad",
    async ({ paidByCard }) => {
      await paidByCard({ Africa: 10_000 }, { added: 330, fee: 485 });
    },
    { Africa: 10_000, [FEE_FUND]: 330, [PAYER]: -485 },
  ],
  [
    "one gift to two funds",
    async ({ paidByCard }) => {
      await paidByCard({ Africa: 6000, Asia: 4000 }, { added: 300, fee: 320 });
    },
    { Africa: 6000, Asia: 4000, [FEE_FUND]: 300, [PAYER]: -320 },
  ],
  [
    "one gift to three funds",
    async ({ paidByCard }) => {
      await paidByCard(
        { Africa: 1000, Asia: 3000, Relief: 3000 },
        { added: 230, fee: 233 },
      );
    },
    {
      Africa: 1000,
      Asia: 3000,
      Relief: 3000,
      [FEE_FUND]: 230,
      [PAYER]: -233,
    },
  ],
  [
    "the same gift after a refund of 0.29",
    async ({ paidByCard, givesBack }) => {
      const made = await paidByCard(
        { Africa: 1000, Asia: 3000, Relief: 3000 },
        { added: 230, fee: 233 },
      );

      await givesBack(made, 29);
    },
    {
      Africa: 996,
      Asia: 2988,
      Relief: 2988,
      [FEE_FUND]: 229,
      [PAYER]: -233,
    },
  ],
  [
    "a small gift, whose fee is 9% of it",
    async ({ paidByCard }) => {
      await paidByCard({ Africa: 500 }, { fee: 45 });
    },
    { Africa: 500, [PAYER]: -45 },
  ],
  [
    "a small gift to three funds",
    async ({ paidByCard }) => {
      await paidByCard({ Africa: 200, Asia: 200, Relief: 100 }, { fee: 45 });
    },
    { Africa: 200, Asia: 200, Relief: 100, [PAYER]: -45 },
  ],
  [
    "a full refund, for which the processor keeps its fee",
    async ({ paidByCard, givesBack }) => {
      const made = await paidByCard(
        { Africa: 10_000 },
        { added: 330, fee: 330 },
      );

      await givesBack(made, 10_330);
    },
    { [PAYER]: -330 },
  ],
  [
    "half of it refunded",
    async ({ paidByCard, givesBack }) => {
      const made = await paidByCard(
        { Africa: 10_000 },
        { added: 330, fee: 330 },
      );

      await givesBack(made, 5165);
    },
    { Africa: 5000, [FEE_FUND]: 165, [PAYER]: -330 },
  ],
  [
    "a dispute that is lost, with a dispute fee",
    async ({ paidByCard, disputeOpens, disputeIsLost }) => {
      const made = await paidByCard(
        { Africa: 10_000 },
        { added: 330, fee: 330 },
      );

      await disputeOpens(made, 1500);
      await disputeIsLost(made);
    },
    { [PAYER]: -1830 },
  ],
  [
    "a dispute that is won, whose fee stays gone",
    async ({ paidByCard, disputeOpens, disputeIsWon }) => {
      const made = await paidByCard(
        { Africa: 10_000 },
        { added: 330, fee: 330 },
      );

      await disputeOpens(made, 1500);
      await disputeIsWon(made);
    },
    { Africa: 10_000, [FEE_FUND]: 330, [PAYER]: -1830 },
  ],
  [
    "a payout that names no gifts",
    async ({ paidByCard, processor, held, org }, db) => {
      await paidByCard({ Africa: 10_000 }, { added: 330, fee: 257 });
      const before = await held();
      await processor.pays(
        paidOn(dayIn(-1, 14), dayIn(-1, 16), 6000, {
          automatic: false,
          reconciliation_status: "not_applicable",
        }),
        [],
      );
      await linkedChecking(db, org);
      await releaseAll(db, org);
      const bank = (await money(db, org)).at(-1);
      expect(
        Object.values(bank ?? {}).reduce((sum, cents) => sum + cents, 0),
      ).toBe(6000);
      await expect(held()).resolves.toStrictEqual(before);
    },
    { Africa: 10_000, [FEE_FUND]: 330, [PAYER]: -257 },
  ],
  [
    "money that is passed on to a partner",
    async ({ paidByCard }) => {
      await paidByCard({ Partner: 30_000 }, { fee: 930 });
    },
    { Partner: 30_000, [PAYER]: -930 },
  ],
  [
    "a fund that holds nothing but restricted money",
    async ({ paidByCard }) => {
      await paidByCard({ [RESTRICTED_FUND]: 10_000 }, { added: 330, fee: 392 });
    },
    { "Building, restricted": 10_000, [FEE_FUND]: 330, [PAYER]: -392 },
  ],
  [
    "a gift of which one fund would be let off its share",
    async ({ paidByCard }) => {
      await paidByCard({ Africa: 6000, Asia: 4000 }, { fee: 320 });
    },
    { Africa: 6000, Asia: 4000, [PAYER]: -320 },
  ],
  [
    "somebody who tries to close the fund that pays",
    async ({ gift, books, org }, db) => {
      const made = await gift({ Africa: 10_000 });

      const refused = await asCaller(
        db,
        org.admin,
        "SELECT public.close_organization_fund($1, $2, 'No longer needed') AS r",
        [org.tenant, org.fund],
      );

      expect(refused).toMatchObject({
        ok: false,
        code: "23514",
        message:
          "General pays your processing fees. Choose another fund for them first.",
        hint: "fund_pays_processing_fees",
      });
      await books(chargeOf(made, dayIn(-1, 8), 10_000, 320));
    },
    { Africa: 10_000, [PAYER]: -320 },
  ],
  [
    "a monthly gift with a fee for the subscription",
    async ({ paidByCard, ownFee }) => {
      await paidByCard({ Africa: 5000 }, { added: 180, fee: 180 });
      await ownFee(36);
    },
    { Africa: 5000, [FEE_FUND]: 180, [PAYER]: -216 },
  ],
  [
    "the same monthly gift after the donor stops adding",
    async ({ paidByCard, ownFee }) => {
      await paidByCard({ Africa: 5000 }, { fee: 175 });
      await ownFee(35);
    },
    { Africa: 5000, [PAYER]: -210 },
  ],
  [
    "a fee that the processor changes later",
    async ({ paidByCard, feeBecomes, held }) => {
      const { charge } = await paidByCard(
        { Africa: 10_000 },
        { added: 330, fee: 320 },
      );

      await expect(held()).resolves.toMatchObject({ [PAYER]: -320 });
      await feeBecomes(charge, 360);
    },
    { Africa: 10_000, [FEE_FUND]: 330, [PAYER]: -360 },
  ],
  [
    "one fee for a hundred gifts",
    async ({ paidByCard, ownFee }) => {
      await paidByCard({ Africa: 100 * 10_000 }, { fee: 0 });
      await ownFee(32_000);
    },
    { Africa: 1_000_000, [PAYER]: -32_000 },
  ],
  [
    "two accounts at the processor, with one answer for both",
    async ({ paidByCard, atAnotherAccount, gift, org }, db) => {
      await paidByCard({ Africa: 10_000 }, { fee: 320 });
      const second = await atAnotherAccount();
      const on = dayIn(-1, 9);
      const made = await gift({ Africa: 10_000 }, 0, { on, to: second });
      await processorFor(db, second).counts(chargeOf(made, on, 10_000, 320));
      await releaseAll(db, org);
    },
    { Africa: 20_000, [PAYER]: -640 },
  ],
  [
    "another fund named between a gift and its fee",
    async ({ gift, books, pays, org }, db) => {
      const made = await gift({ Africa: 10_000 }, 330);
      await releaseAll(db, org);
      await pays("Operations");
      await books(chargeOf(made, dayIn(-1, 8), 10_330, 330));
    },
    { Africa: 10_000, [FEE_FUND]: 330, Operations: -330 },
  ],
  [
    "a refund after the month of the gift is closed",
    async ({ paidByCard, givesBack, org }, db) => {
      const made = await paidByCard(
        { Africa: 10_000 },
        { added: 330, fee: 330, on: dayIn(-2, 8) },
      );

      await softClose(db, org, month(-3), month(-2));
      await givesBack(made, 10_330);
    },
    { [PAYER]: -330 },
  ],
  [
    "a gift that Finance moves to another fund",
    async ({ paidByCard, toTheBank, transfers }) => {
      await paidByCard({ Relief: 20_000 }, { fee: 610 });
      await toTheBank();
      await transfers("Relief", "Asia", 20_000);
    },
    { Asia: 20_000, [PAYER]: -610 },
  ],
  [
    "an administration charge of 10%",
    async ({ paidByCard, toTheBank, transfers }) => {
      await paidByCard({ Africa: 10_000 }, { fee: 320 });
      await toTheBank();
      await transfers("Africa", "Administration", 1000);
    },
    { Administration: 1000, Africa: 9000, [PAYER]: -320 },
  ],
  [
    "a year of fifty donors who give 100.00 a month and add 3.30",
    async ({ gift, books }) => {
      const charges = [];

      for (let place = 0; place < 12; place += 1) {
        const on = dayIn(-1, place + 1);

        const made = await gift({ Africa: DONORS * 10_000 }, DONORS * 330, {
          on,
        });

        charges.push(chargeOf(made, on, DONORS * 10_330, DONORS * 257));
      }

      await books(...charges);
    },
    { Africa: 6_000_000, [FEE_FUND]: 198_000, [PAYER]: -154_200 },
  ],
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a gift stays whole, its added fee has its own fund, and one fund pays the payment processor",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    it("has every case of the review", () => {
      assert.equal(CASES.length, 28);
    });

    it.each(CASES)("%s", async (_, play, held) => {
      await inTx(db, async () => {
        const story = await feeStory(db);
        await play(story, db);
        await expect(story.held()).resolves.toStrictEqual(held);
      });
    });
  },
);
