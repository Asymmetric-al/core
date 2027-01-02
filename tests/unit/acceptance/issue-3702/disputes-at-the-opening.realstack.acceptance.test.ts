import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { releaseRefunds, stateOf } from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import {
  RECEIVABLE,
  balancesOf,
  disputeTold,
  owedByTheProvider,
  stepsBooked,
} from "./dispute-books-harness";
import type { DisputeStatus } from "./dispute-books-harness";
import {
  AFTER,
  BEFORE,
  STILL_BEFORE,
  bookFaults,
  disputeHeld,
  releasedInTheFirstOpenMonth,
  stepHeardAfterTheApproval,
} from "./disputes-at-the-opening-harness";
import type { Heard } from "./disputes-at-the-opening-harness";
import { BANK, NET_ASSETS, carried } from "./openings-harness";

const FREE = "without_donor_restrictions";

const NONE = "not_applicable";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a dispute that the opening balances hold",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const giftBalances = async (org: Books) =>
      (await balancesOf(db, org)).filter(
        ([account]) => account !== "bank" && !String(account).startsWith("net"),
      );

    describe("ends in these books", () => {
      it("takes the liability first and then revenue, and clears what the provider owed", () =>
        inTx(db, async () => {
          const { org, gift, id } = await disputeHeld(db, { liability: 5000 });
          await expect(stateOf(db, org)).resolves.toStrictEqual([]);
          await disputeTold(db, org, gift, {
            status: "lost",
            cents: 10_000,
            on: AFTER,
            id,
          });
          await expect(stateOf(db, org)).resolves.toStrictEqual([
            ["dispute_lost", "in", null, AFTER],
          ]);
          await releaseRefunds(db, org);
          await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([
            {
              event: "dispute_lost",
              date: AFTER,
              lines: [
                ["agent_gift_liability", org.fund, -5000, NONE],
                ["contribution_income", org.fund, -5000, FREE],
                [RECEIVABLE, org.fund, 10_000, NONE],
              ],
            },
          ]);
          await expect(giftBalances(org)).resolves.toStrictEqual([
            ["contribution_income", org.fund, -5000, FREE],
          ]);
          await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
        }));

      it.each<[string, DisputeStatus, string]>([
        ["won", "won", "dispute_won"],
        ["called off", "prevented", "dispute_called_off"],
      ])("puts the money back at the provider when it is %s", (_, how, event) =>
        inTx(db, async () => {
          const { org, gift, id } = await disputeHeld(db);
          await disputeTold(db, org, gift, {
            status: how,
            cents: 10_000,
            on: AFTER,
            id,
          });
          await releaseRefunds(db, org);
          await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([
            {
              event,
              date: AFTER,
              lines: [
                [RECEIVABLE, org.fund, 10_000, NONE],
                ["processor_clearing", org.fund, -10_000, NONE],
              ],
            },
          ]);
          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
          await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
        }),
      );

      it("opens with one that was decided since, because the provider held the money that day", () =>
        inTx(db, async () => {
          const { org, gift } = await disputeHeld(db, {
            before: [
              ["needs_response", 10_000, BEFORE],
              ["lost", 10_000, AFTER],
            ],
          });

          await releaseRefunds(db, org);
          await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([
            {
              event: "dispute_lost",
              date: AFTER,
              lines: [
                ["contribution_income", org.fund, -10_000, FREE],
                [RECEIVABLE, org.fund, 10_000, NONE],
              ],
            },
          ]);
          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
        }));

      it("clears it in the first open month when Core heard only later that it was lost before", () =>
        inTx(db, async () => {
          const { org, gift, id } = await disputeHeld(db);
          await disputeTold(db, org, gift, {
            status: "lost",
            cents: 10_000,
            on: STILL_BEFORE,
            id,
          });
          await stepHeardAfterTheApproval(db, org, id);
          await expect(stateOf(db, org)).resolves.toStrictEqual([
            ["dispute_lost", "choose", "later_fiscal_year", null],
          ]);
          await releasedInTheFirstOpenMonth(db, org);
          await expect(stepsBooked(db, gift.gift)).resolves.toMatchObject([
            { event: "dispute_lost", date: month(-3) },
          ]);
          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
        }));

      it.each<[string, Heard[], Heard[], string[]]>([
        [
          "was over before the opening",
          [
            ["needs_response", 10_000, BEFORE],
            ["lost", 10_000, STILL_BEFORE],
          ],
          [],
          [],
        ],
        [
          "began after the opening",
          [],
          [["needs_response", 10_000, AFTER]],
          ["dispute_opened"],
        ],
      ])(
        "leaves nothing in the opening of one that %s",
        (_, before, after, events) =>
          inTx(db, async () => {
            const { org, gift, id } = await disputeHeld(db, {
              before,
              carriedFor: ({ fund }) => [
                carried(BANK, fund, 20_000),
                carried(NET_ASSETS, fund, -20_000),
              ],
            });

            for (const [status, cents, on] of after) {
              await disputeTold(db, org, gift, { status, cents, on, id });
            }

            await expect(
              stateOf(db, org).then((rows) => rows.map(([event]) => event)),
            ).resolves.toStrictEqual(events);
          }),
      );

      it("books a win after a loss that the opening holds", () =>
        inTx(db, async () => {
          const { org, gift, id } = await disputeHeld(db, {
            before: [
              ["needs_response", 10_000, BEFORE],
              ["lost", 10_000, STILL_BEFORE],
            ],
            carriedFor: ({ fund }) => [
              carried(BANK, fund, 20_000),
              carried(NET_ASSETS, fund, -20_000),
            ],
          });

          await disputeTold(db, org, gift, {
            status: "won",
            cents: 10_000,
            on: AFTER,
            id,
          });
          await releaseRefunds(db, org);
          await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([
            {
              event: "dispute_won_after_loss",
              date: AFTER,
              lines: [
                ["contribution_income", org.fund, 10_000, FREE],
                ["processor_clearing", org.fund, -10_000, NONE],
              ],
            },
          ]);
          await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
        }));
    });
  },
);
