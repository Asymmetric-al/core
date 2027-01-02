import * as fc from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { closeFund } from "../issue-1055/fund-mapping-harness";
import { dayIn } from "../issue-1091/refunds-harness";
import { balancesOf } from "../issue-1099/fees-harness";
import { readInteger, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES, LINES } from "./accounting-entries-harness";
import { month, softClose } from "./accounting-periods-harness";
import {
  SPONSORED,
  booksWithARestrictedGeneral,
  costNamed,
  givenAPurpose,
} from "./fee-fund-harness";
import { FEE_FUND, PAYER, feeStory } from "./fee-fund-story";
import type { FeeStory } from "./fee-fund-story";
import {
  closed,
  closedForGood,
  fillSlots,
  findingOf,
  tryToClose,
  unfinished,
} from "./hard-close-harness";
import { chargeOf, releaseAll, standing } from "./payouts-harness";
import { dueIn, releasedFrom } from "./restrictions-harness";

const LAST = month(-1);

const EARLIER = [month(-3), month(-2)];

const DUE = "due_releases";

const FEES = ["processor_fee", "dispute_fee"];

const PAYERS = [PAYER, "Operations", FEE_FUND];

const asked = fc.record({
  own: fc.integer({ min: 0, max: 50_000 }),
  africa: fc.integer({ min: 100, max: 50_000 }),
  asia: fc.integer({ min: 0, max: 50_000 }),
  added: fc.integer({ min: 0, max: 3000 }),
  fee: fc.integer({ min: 1, max: 3000 }),
  payer: fc.constantFrom(...PAYERS),
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: Finance uses the fund of the fees that donors pay",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db, ["close_payouts"]);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    async function feesByFund({ org }: FeeStory) {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT f.name, sum(COALESCE(l.debit_amount, -l.credit_amount))::int AS cents
           FROM ${LINES} AS l
           JOIN ${ENTRIES} AS e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
           JOIN public.funds AS f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
          WHERE l.tenant_id = $1 AND l.account_role = ANY ($2)
          GROUP BY f.name ORDER BY f.name`,
        [org.tenant, FEES],
      );

      return Object.fromEntries(
        readRows(rows).map(({ name, cents }) => [
          readText(name),
          readInteger(cents),
        ]),
      );
    }

    const given = async ({ paidByCard }: FeeStory) =>
      await paidByCard({ Africa: 10_000 }, { added: 330, fee: 257 });

    it("follows a gift of 100.00 with 3.30 added and a fee of 2.57 through half and the rest of a refund", () =>
      inTx(db, async () => {
        const story = await feeStory(db);
        const made = await given(story);
        await expect(story.held()).resolves.toStrictEqual({
          Africa: 10_000,
          [FEE_FUND]: 330,
          [PAYER]: -257,
        });
        await story.givesBack(made, 5165);
        await expect(story.held()).resolves.toStrictEqual({
          Africa: 5000,
          [FEE_FUND]: 165,
          [PAYER]: -257,
        });
        await story.givesBack(made, 5165, dayIn(-1, 13));
        await expect(story.held()).resolves.toStrictEqual({ [PAYER]: -257 });
      }));

    it("brings a gift of 60.00 and 40.00 whole to the bank, and takes its fee of 3.00 out of the fund that is named", () =>
      inTx(db, async () => {
        const story = await feeStory(db);
        const { org } = story;
        await story.paidByCard({ Asia: 6000, Africa: 4000 }, { fee: 300 });
        await story.toTheBank();

        await expect(standing(db, org, "bank")).resolves.toStrictEqual({
          Asia: 6000,
          Africa: 4000,
          [PAYER]: -300,
        });
        await expect(standing(db, org, "processor_fee")).resolves.toStrictEqual(
          { [PAYER]: 300 },
        );
        await expect(
          standing(db, org, "contribution_income"),
        ).resolves.toStrictEqual({
          Asia: -6000,
          Africa: -4000,
        });
        await expect(balancesOf(db, org)).resolves.toStrictEqual({
          bank: 9700,
          contribution_income: -10_000,
          payout_in_transit: 0,
          processor_clearing: 0,
          processor_fee: 300,
        });
      }));

    it("takes a lost dispute out of the gift's own funds, and its fee of 15.00 out of the fund that pays", () =>
      inTx(db, async () => {
        const story = await feeStory(db);
        const made = await given(story);
        await story.disputeOpens(made, 1500);
        await story.disputeIsLost(made);
        await expect(story.held()).resolves.toStrictEqual({ [PAYER]: -1757 });
        await expect(feesByFund(story)).resolves.toStrictEqual({
          [PAYER]: 1757,
        });
      }));

    it("lets Finance empty the fund, book a cost in it, make it good and close the month", () =>
      inTx(db, async () => {
        const story = await feeStory(db);
        await given(story);
        await story.toTheBank();
        await story.transfers(FEE_FUND, PAYER, 330);
        await expect(story.held()).resolves.toStrictEqual({
          Africa: 10_000,
          [PAYER]: 73,
        });
        await story.costs(FEE_FUND, 1200);
        await expect(story.held()).resolves.toStrictEqual({
          Africa: 10_000,
          [FEE_FUND]: -1200,
          [PAYER]: 73,
        });
        await story.transfers("Africa", FEE_FUND, 1200, dayIn(-1, 22));
        await expect(story.held()).resolves.toStrictEqual({
          Africa: 8800,
          [PAYER]: 73,
        });
        await closedForGood(db, story.org, ...EARLIER, LAST);
      }));

    it("goes below zero when a gift is refunded after the money has gone, and closes the month", () =>
      inTx(db, async () => {
        const story = await feeStory(db);
        const made = await given(story);
        await story.toTheBank();
        await story.transfers(FEE_FUND, "Operations", 330);
        await story.givesBack(made, 10_330, dayIn(-1, 22));
        await expect(story.held()).resolves.toStrictEqual({
          [FEE_FUND]: -330,
          Operations: 330,
          [PAYER]: -257,
        });
        await closedForGood(db, story.org, ...EARLIER, LAST);
      }));

    it.each([
      ["less than donors added", 257, { [FEE_FUND]: 73 }],
      ["exactly what donors added", 330, {}],
      ["more than donors added", 392, { [FEE_FUND]: -62 }],
    ])(
      "pays the processor from what donors added, for a fee of %s",
      (_, fee, left) =>
        inTx(db, async () => {
          const story = await feeStory(db);
          await story.pays(FEE_FUND);
          await story.paidByCard({ Africa: 10_000 }, { added: 330, fee });
          await expect(story.held()).resolves.toStrictEqual({
            Africa: 10_000,
            ...left,
          });
          await expect(feesByFund(story)).resolves.toStrictEqual({
            [FEE_FUND]: fee,
          });
          await closedForGood(db, story.org, ...EARLIER, LAST);
        }),
    );

    it("leaves the fee where it was booked when another fund is named before the refund", () =>
      inTx(db, async () => {
        const story = await feeStory(db);
        const made = await given(story);
        await story.pays("Operations");
        await story.givesBack(made, 10_330);
        await story.ownFee(36);
        await expect(story.held()).resolves.toStrictEqual({
          [PAYER]: -257,
          Operations: -36,
        });
      }));

    it.each(["is closed", "gets a donor purpose"])(
      "leaves a charge with the fund that paid it, also when it becomes higher after that fund %s",
      (what) =>
        inTx(db, async () => {
          const story = await feeStory(db);
          await story.pays("Office");
          const { charge } = await given(story);
          await story.pays("Operations");
          const office = await story.fundOf("Office");

          await expect(
            what === "is closed"
              ? closeFund(db, story.org.admin, office)
              : givenAPurpose(db, story.org.admin, office),
          ).resolves.toMatchObject({ ok: true });
          await story.feeBecomes(charge, 357);
          await expect(story.held()).resolves.toStrictEqual({
            Africa: 10_000,
            [FEE_FUND]: 330,
            Office: -357,
          });
        }),
    );

    it("leaves the dispute fee where it was booked when another fund is named before the money comes back", () =>
      inTx(db, async () => {
        const story = await feeStory(db);
        const made = await given(story);
        await story.disputeOpens(made, 1500);
        await story.disputeIsLost(made);
        await story.pays("Operations");
        await story.disputeIsWon(made);
        await expect(story.held()).resolves.toStrictEqual({
          Africa: 10_000,
          [FEE_FUND]: 330,
          [PAYER]: -1757,
        });
      }));

    it("closes a month with fees, a refund and a dispute in a General that also holds a restricted gift", () =>
      inTx(db, async () => {
        const { org, sponsored } = await booksWithARestrictedGeneral(db);
        const story = await feeStory(db, org);
        await given(story);
        await story.givesBack(await given(story), 10_330);
        const disputed = await given(story);
        await story.disputeOpens(disputed, 1500);
        await story.disputeIsLost(disputed);
        await expect(dueIn(db, org)).resolves.toStrictEqual([]);
        await closedForGood(db, org, ...EARLIER);

        const on = dayIn(-1, 21);
        const rent = await story.costs(PAYER, 1200, on);
        await expect(dueIn(db, org)).resolves.toStrictEqual([
          { key: sponsored.key, entry: rent, cents: 1200, since: on },
        ]);
        await expect(findingOf(db, org, LAST, DUE)).resolves.toMatchObject({
          state: "open",
          found: 1,
          amount: 1200,
        });
        await softClose(db, org, LAST);
        await expect(tryToClose(db, org, LAST)).resolves.toStrictEqual(
          unfinished(DUE),
        );
        await releasedFrom(
          db,
          org,
          sponsored,
          [await costNamed(db, org, org.fund, 1200)],
          { entry_date: dayIn(-1, 22), entry_kind: "adjusting" },
        );
        await closed(db, org, LAST);
        await expect(story.held()).resolves.toMatchObject({
          Africa: 10_000,
          [FEE_FUND]: 330,
          [PAYER]: 1_000_000 - 3 * 257 - 1500,
          "General, restricted": SPONSORED - 1200,
        });
      }));

    it("books every fee in the fund that is named, and none of them in the funds of the gifts", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(asked, { minLength: 3, maxLength: 5 }),
          async (gifts) => {
            await inTx(db, async () => {
              const story = await feeStory(db);
              const paid: Record<string, number> = {};
              let named: string = PAYER;

              for (const [place, one] of gifts.entries()) {
                const on = dayIn(-1, place + 5);
                const own = one.payer === FEE_FUND ? 0 : one.own;

                const parts = Object.fromEntries(
                  [
                    ["Africa", one.africa] as const,
                    ["Asia", one.asia] as const,
                    [one.payer, own] as const,
                  ].filter(([, cents]) => cents > 0),
                );

                const made = await story.gift(parts, one.added, { on });

                await releaseAll(db, story.org);
                const before = await story.held();

                if (one.payer !== named) {
                  await story.pays(one.payer);
                  named = one.payer;
                }

                await expect(story.held()).resolves.toStrictEqual(before);
                await story.books(
                  chargeOf(
                    made,
                    on,
                    one.africa + one.asia + own + one.added,
                    one.fee,
                  ),
                );
                paid[named] = (paid[named] ?? 0) + one.fee;
                const after = await story.held();
                expect({
                  ...after,
                  [named]: (after[named] ?? 0) + one.fee,
                }).toStrictEqual({ ...before, [named]: before[named] ?? 0 });
                await expect(feesByFund(story)).resolves.toStrictEqual(paid);
              }
            });
          },
        ),
        { numRuns: 5, seed: 3702, endOnFailure: true },
      );
    }, 120_000);
  },
);
