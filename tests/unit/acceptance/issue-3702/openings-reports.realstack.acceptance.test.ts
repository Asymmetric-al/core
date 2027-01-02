import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { AccountingReport } from "../../../../packages/api/src/admin/accounting/reports-answer";
import {
  activities,
  activitiesByFund,
  financialPosition,
  trialBalance,
} from "../../../../packages/api/src/admin/accounting/reports-figures";
import type { Columns } from "../../../../packages/api/src/admin/accounting/reports-figures";
import {
  copyWithTermsOwner,
  effectsKit,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  giftIn,
  included,
  mapFunds,
  reviewOf,
} from "../issue-1041/accounting-release-harness";
import {
  addAccount,
  admitted,
  bankRow,
  confirming,
  lines as bankLines,
  send,
} from "../issue-1086/bank-evidence-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { line, posted, reversing } from "./accounting-entries-harness";
import { month, opensIn } from "./accounting-periods-harness";
import {
  figuresOf,
  linesOf,
  reportOf,
  reportsServiceFor,
} from "./accounting-reports-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { NO_WORDS, decide, termsKit } from "./donor-terms-harness";
import {
  RESTRICTED_NET_ASSETS,
  carried,
  opened,
  sampleOpening,
  saved,
} from "./openings-harness";
import { postedFor, released } from "./posted-gifts-harness";

const OPENS = month(-3);

const LAST_MONTH = month(-1);

const WITHOUT = 2_010_000;

const WITH = 1_280_000;

const START = [WITHOUT, WITH, WITHOUT + WITH];

const across = ({ without, with: held, total }: Columns) => [
  without.cents,
  held.cents,
  total.cents,
];

const inOrder = (report: AccountingReport) => ({
  ...report,
  figures: report.figures.map((figure) => JSON.stringify(figure)).toSorted(),
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the reports of books that opened with balances",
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

    async function openBooks(
      before: (org: Books) => Promise<void> = async () => {},
    ) {
      const started = await effectsKit(db).books({ confirmed: false });
      await before(started);

      const { lines, general, relief, endowment, schedule } =
        await sampleOpening(db, started);

      const shrunk = [
        ...lines.filter(({ account }) => account !== "1400"),
        carried("1400", endowment, 960_000),
        carried(RESTRICTED_NET_ASSETS, endowment, 40_000, {
          purpose: "What the capital lost below what was given",
          perpetual: true,
          file_id: schedule,
        }),
      ];

      await saved(db, started, shrunk, {
        attested: true,
        answers: opensIn(OPENS),
      });
      const entry = await opened(db, started);
      await mapFunds(db, started);

      return { org: started, general, relief, endowment, entry };
    }

    const gapsOf = async (org: Books, lastMonth = LAST_MONTH) =>
      await reportsServiceFor(db, org.finance).getReportGaps({ lastMonth });

    async function expectTied(org: Books, report: AccountingReport) {
      const trial = trialBalance(report);
      expect(trial.debitCents).toBe(trial.creditCents);
      const position = financialPosition(report);
      const change = activities(report);
      expect(position.assets.cents).toBe(
        position.liabilitiesAndNetAssets.cents,
      );
      expect(position.netAssets.cents).toBe(change.end.total.cents);
      expect(position.without.cents).toBe(change.end.without.cents);
      expect(position.withRestrictions.cents).toBe(change.end.with.cents);

      for (const column of ["without", "with", "total"] as const) {
        expect(change.start[column].cents + change.change[column].cents).toBe(
          change.end[column].cents,
        );
      }

      for (const { fundId } of report.funds) {
        const fund = financialPosition(report, fundId);
        expect(fund.assets.cents).toBe(fund.liabilitiesAndNetAssets.cents);
      }

      const different = new Map(
        figuresOf(report).map(({ cents, behind }) => [
          JSON.stringify([Math.abs(cents), behind]),
          { cents, behind },
        ]),
      );

      for (const [key, { cents, behind }] of different) {
        const page = await linesOf(db, org, report, behind);
        expect(Math.abs(page.debitCents - page.creditCents), key).toBe(
          Math.abs(cents),
        );
      }

      return { trial, position, change };
    }

    it("adds up in all three reports, down to the lines, before anything else is posted", async () => {
      await inTx(db, async () => {
        const { org, general, relief, endowment, entry } = await openBooks();
        const report = await reportOf(db, org);
        expect(report).toMatchObject({
          openingDate: OPENS,
          firstMonth: OPENS,
          lastMonth: LAST_MONTH,
          mark: { entryId: entry, entries: 1 },
        });
        const { trial, position, change } = await expectTied(org, report);
        expect(
          trial.accounts.map(({ account, side, cents }) => [
            account.number,
            side,
            cents,
          ]),
        ).toEqual([
          ["1000", "debit", 1_850_000],
          ["1120", "debit", 5000],
          ["1300", "debit", 100_000],
          ["1400", "debit", 960_000],
          ["1500", "debit", 800_000],
          ["1590", "credit", 200_000],
          ["2100", "credit", 45_000],
          ["2300", "credit", 50_000],
          ["2400", "credit", 30_000],
          ["2500", "credit", 100_000],
          ["3000", "credit", WITHOUT],
          ["3100", "credit", WITH],
        ]);
        expect(trial.earlier).toEqual([]);
        expect(trial.debitCents).toBe(3_715_000);
        expect(position.assets.cents).toBe(3_415_000);
        expect(position.liabilitiesTotal.cents).toBe(125_000);
        expect(position.unmatchedLoans).toBeNull();
        expect([
          position.without.cents,
          position.withRestrictions.cents,
          position.netAssets.cents,
        ]).toEqual(START);
        expect(change.income).toEqual([]);
        expect(change.releases).toEqual([]);
        expect(change.expenses).toEqual([]);
        expect(across(change.change)).toEqual([0, 0, 0]);
        expect(across(change.start)).toEqual(START);
        expect(across(change.end)).toEqual(START);
        expect(
          new Map(
            activitiesByFund(report).map((one) => [
              one.fund.fundId,
              [one.income.cents, one.change.cents, one.end.cents],
            ]),
          ),
        ).toEqual(
          new Map([
            [general, [0, 0, 1_910_000]],
            [relief, [0, 0, 420_000]],
            [endowment, [0, 0, 960_000]],
          ]),
        );
        const start = await linesOf(db, org, report, change.start.with.behind);
        expect(
          start.lines.map(({ entryId, debitCents, creditCents }) => [
            entryId,
            debitCents,
            creditCents,
          ]),
        ).toEqual([
          [entry, null, 300_000],
          [entry, null, 120_000],
          [entry, null, 900_000],
          [entry, 40_000, null],
        ]);
      });
    });

    it("shows the same start when a report begins later in the first year", async () => {
      await inTx(db, async () => {
        const { org } = await openBooks();

        const report = await reportOf(db, org, {
          firstMonth: month(-2),
          lastMonth: LAST_MONTH,
        });

        const { trial, change } = await expectTied(org, report);
        expect(across(change.start)).toEqual(START);
        expect(across(change.change)).toEqual([0, 0, 0]);
        expect(trial.earlier).toEqual([]);
      });
    });

    it("has nothing from before the first day, and says when the books start", async () => {
      await inTx(db, async () => {
        const { org } = await openBooks();
        const service = reportsServiceFor(db, org.finance);

        for (const months of [
          { lastMonth: month(-4) },
          { firstMonth: month(-4), lastMonth: LAST_MONTH },
          { firstMonth: month(-16), lastMonth: month(-5) },
        ]) {
          await expect(service.getReport(months)).resolves.toMatchObject({
            outcome: "before_opening",
            books: {
              openingDate: OPENS,
              months: [
                { periodStart: OPENS },
                { periodStart: month(-2) },
                { periodStart: LAST_MONTH },
                { periodStart: month(0) },
              ],
            },
          });
        }

        await expect(gapsOf(org, month(-4))).resolves.toEqual({
          outcome: "refused",
          reason: "before_opening",
          openingDate: OPENS,
        });
      });
    });

    it("counts only gifts from the opening day on, never those the opening covers", async () => {
      await inTx(db, async () => {
        const kit = termsKit(db);

        const { org, relief } = await openBooks(async (started) => {
          await giftIn(db, started, -4);
          await kit.changeLines(await giftIn(db, started, -5), "null");
        });

        await expect(gapsOf(org)).resolves.toMatchObject({
          outcome: "found",
          gaps: {
            entries: 1,
            openingRecorded: true,
            giftsNotReleased: 0,
            giftsChanged: 0,
            termsNotDecided: 0,
            placedGiftsNotDecided: 0,
            giftsWithoutTerms: 0,
          },
        });

        await giftIn(db, org, -3, [{ amount: 700, fund: relief }], 1);
        await kit.changeLines(await giftIn(db, org, -2), "null");

        for (const [lastMonth, gaps] of [
          [
            OPENS,
            {
              giftsNotReleased: 1,
              termsNotDecided: 1,
              placedGiftsNotDecided: 0,
              giftsWithoutTerms: 0,
            },
          ],
          [
            LAST_MONTH,
            {
              giftsNotReleased: 2,
              termsNotDecided: 1,
              placedGiftsNotDecided: 1,
              giftsWithoutTerms: 0,
            },
          ],
        ] as const) {
          await expect(gapsOf(org, lastMonth)).resolves.toMatchObject({ gaps });
        }
      });
    });

    it("releases and posts gifts from the opening day on, beside an entry by hand and its reversal", async () => {
      await inTx(db, async () => {
        let covered = "";

        const { org, general, relief, entry } = await openBooks(
          async (started) => {
            covered = await giftIn(db, started, -4);
          },
        );

        await decide(db, org, { fund: relief, key: NO_WORDS });

        const first = await giftIn(
          db,
          org,
          -3,
          [{ amount: 7000, fund: relief }],
          1,
        );

        const later = await giftIn(db, org, -1, [
          { amount: 2500, fund: relief },
        ]);

        const review = await reviewOf(db, org, OPENS);
        expect(included(review)).toEqual([first]);
        expect(review.before_opening).toBe(2);
        await released(db, org, {}, OPENS);
        await released(db, org, {}, LAST_MONTH);
        await expect(postedFor(db, first)).resolves.toMatchObject([
          { origin: "source_fact", date: OPENS, amount: 7000 },
        ]);
        await expect(postedFor(db, later)).resolves.toMatchObject([
          { origin: "source_fact", amount: 2500 },
        ]);
        await expect(postedFor(db, covered)).resolves.toEqual([]);

        const rent = async (cents: number) =>
          await posted(db, org, {
            entry_date: OPENS,
            entry_kind: "ordinary",
            reason: "Rent for the office.",
            reference: null,
            correction: null,
            corrects_entry_id: null,
            lines: [
              line(
                await accountFor(db, org, "expense"),
                general,
                "debit",
                cents,
              ),
              line(await accountFor(db, org, "bank"), general, "credit", cents),
            ],
          });

        await rent(500);
        await posted(db, org, reversing(await rent(900)));

        const report = await reportOf(db, org);
        expect(report.mark.entries).toBe(6);
        const { trial, change } = await expectTied(org, report);
        expect(across(change.start)).toEqual(START);
        expect(change.incomeTotal.total.cents).toBe(9500);
        expect(change.expensesTotal.total.cents).toBe(500);
        expect(change.change.total.cents).toBe(9000);
        expect(change.end.total.cents).toBe(WITHOUT + WITH + 9000);
        expect(trial.earlier).toEqual([]);

        const ofOpening = await linesOf(db, org, report, {});
        expect(
          ofOpening.lines.filter(({ entryId }) => entryId === entry),
        ).toHaveLength(17);

        const next = await reportOf(db, org, {
          firstMonth: month(-2),
          lastMonth: LAST_MONTH,
        });

        const second = await expectTied(org, next);
        expect(second.change.start.total.cents).toBe(WITHOUT + WITH + 5600);
        expect(second.change.change.total.cents).toBe(3400);
        await expect(gapsOf(org)).resolves.toMatchObject({
          gaps: { giftsNotReleased: 0, giftsChanged: 0, entries: 6 },
        });
      });
    });

    it("keeps bank activity beside the books, before and after the opening day", async () => {
      await inTx(db, async () => {
        const { org } = await openBooks();
        const before = await reportOf(db, org);
        const account = await addAccount(db, org);
        await admitted(db, org, {
          account,
          rows: [
            bankRow(month(-4), 4000, "Deposit before the opening"),
            bankRow(OPENS, -1500, "Rent on the opening day"),
          ],
        });
        await expect(
          send(
            db,
            org,
            "confirm_bank_evidence",
            confirming(org, account, { p_bank_date: month(-2) }),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(bankLines(db, org)).resolves.toHaveLength(3);
        expect(inOrder(await reportOf(db, org))).toEqual(inOrder(before));
      });
    });
  },
);
