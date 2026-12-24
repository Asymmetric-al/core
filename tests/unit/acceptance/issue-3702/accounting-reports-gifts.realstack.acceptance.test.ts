import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  activities,
  activitiesByFund,
  financialPosition,
  trialBalance,
} from "../../../../packages/api/src/admin/accounting/reports-figures";
import type {
  AccountRow,
  Columns,
  Figure,
} from "../../../../packages/api/src/admin/accounting/reports-figures";
import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { giftIn, keptBooks } from "../issue-1041/accounting-release-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  feeFund,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { readEntry } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { LAST_MONTH, dollars, namedFund } from "./accounting-reports-book";
import {
  linesOf,
  reportOf,
  reportsServiceFor,
} from "./accounting-reports-harness";
import { confirmNativePolicy } from "./native-books-harness";
import {
  AGENT,
  CONDITIONAL,
  given,
  postedFor,
  released,
} from "./posted-gifts-harness";

const usd = (figure: Figure) => figure.cents / 100;

const rows = (list: readonly AccountRow[]) =>
  list.map(({ account, figure }) => [account.number, usd(figure)]);

const across = ({ without, with: held, total }: Columns) => [
  usd(without),
  usd(held),
  usd(total),
];

const BEFORE_LAST = month(-2);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the reports over gifts that a release posted",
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

    async function bookOfGifts() {
      const org = await keptBooks(db);
      await confirmNativePolicy(db, org, {
        gifts_held_as_agent: "accepted_terms_decide",
      });
      const general = await namedFund(db, org, "General");
      const relief = await namedFund(db, org, "Relief");
      const fees = await feeFund(db, org);
      await given(db, {
        2: { restriction: "with_donor_restrictions" },
        3: CONDITIONAL,
        4: AGENT,
      });

      const ofAllKinds = await giftIn(
        db,
        org,
        -2,
        [
          { amount: dollars(100), fund: general },
          { amount: dollars(50), fund: relief },
          { amount: dollars(20), fund: general },
          { amount: dollars(10), fund: relief },
          { amount: dollars(3), fund: fees, fee: true },
        ],
        4,
      );

      await giftIn(db, org, -1, [
        { amount: dollars(40), fund: general },
        { amount: dollars(60), fund: relief },
      ]);
      await giftIn(db, org, -1, [{ amount: dollars(7), fund: relief }]);
      await released(db, org, {}, BEFORE_LAST);
      await released(db, org, {}, LAST_MONTH);

      return { org, general, relief, fees, ofAllKinds };
    }

    it("shows gifts of all kinds where they belong in the three reports", () =>
      inTx(db, async () => {
        const { org, general, relief, fees } = await bookOfGifts();

        const report = await reportOf(db, org, {
          firstMonth: LAST_MONTH,
          lastMonth: LAST_MONTH,
        });

        const numbers = Object.fromEntries(
          report.accounts.map(({ accountRole, number }) => [
            accountRole,
            number,
          ]),
        );

        const clearing = numbers.processor_clearing;
        const income = numbers.contribution_income;
        const conditional = numbers.conditional_gift_liability;
        const agent = numbers.agent_gift_liability;

        const trial = trialBalance(
          await reportOf(db, org, { lastMonth: LAST_MONTH }),
        );

        expect(
          trial.accounts.map(({ account, side, cents }) => [
            account.number,
            side,
            cents / 100,
          ]),
        ).toStrictEqual(
          [
            [clearing, "debit", 290],
            [conditional, "credit", 20],
            [agent, "credit", 10],
            [income, "credit", 260],
          ].toSorted(([one], [other]) =>
            String(one).localeCompare(String(other)),
          ),
        );
        expect(trial).toMatchObject({
          debitCents: dollars(290),
          creditCents: dollars(290),
          earlier: [],
        });

        const position = financialPosition(report);
        expect(rows(position.cash)).toStrictEqual([[clearing, 290]]);
        expect(
          rows(position.liabilities).toSorted(
            ([, one], [, other]) => Number(one) - Number(other),
          ),
        ).toStrictEqual([
          [agent, 10],
          [conditional, 20],
        ]);

        expect(
          [
            position.assets,
            position.liabilitiesTotal,
            position.without,
            position.withRestrictions,
            position.netAssets,
          ].map(usd),
        ).toStrictEqual([290, 30, 150, 110, 260]);

        expect(
          [general, relief, fees].map((fund) => {
            const one = financialPosition(report, fund);

            return [
              one.assets,
              one.liabilitiesTotal,
              one.without,
              one.withRestrictions,
            ].map(usd);
          }),
        ).toStrictEqual([
          [160, 20, 140, 0],
          [127, 10, 7, 110],
          [3, 0, 3, 0],
        ]);

        const change = activities(report);
        expect(across(change.start)).toStrictEqual([103, 50, 153]);
        expect(
          change.income.map(({ account, columns }) => [
            account.number,
            ...across(columns),
          ]),
        ).toStrictEqual([[income, 47, 60, 107]]);
        expect(across(change.end)).toStrictEqual([150, 110, 260]);
        expect(
          new Map(
            activitiesByFund(report).map(({ fund, income: received, end }) => [
              fund.fundId,
              [usd(received), usd(end)],
            ]),
          ),
        ).toStrictEqual(
          new Map([
            [general, [40, 140]],
            [relief, [67, 117]],
            [fees, [0, 3]],
          ]),
        );
      }));

    it("leads from a figure to its lines, from a line to its entry, and from the entry to the gift", () =>
      inTx(db, async () => {
        const { org, ofAllKinds } = await bookOfGifts();
        const report = await reportOf(db, org, { lastMonth: LAST_MONTH });
        const [first] = financialPosition(report).liabilities;

        if (!first) {
          throw new Error("Expected a liability");
        }

        const { lines } = await linesOf(db, org, report, first.figure.behind);
        expect(lines).toHaveLength(1);
        const entryId = lines[0]?.entryId ?? "";
        await expect(postedFor(db, ofAllKinds)).resolves.toMatchObject([
          { id: entryId },
        ]);

        const { rows: gifts } = await db.query(
          "SELECT donation_id AS id FROM public.posted_gifts WHERE id = $1",
          [ofAllKinds],
        );

        expect(readRow(await readEntry(db, org, entryId))).toMatchObject({
          entry_id: entryId,
          source: {
            contribution_id: readText(readRow(gifts[0]).id),
            release_sequence: 1,
          },
        });
      }));

    describe("posted gifts that changed in Giving", () => {
      const changedIn = async (org: Books, lastMonth: string) => {
        const answer = await reportsServiceFor(db, org.finance).getReportGaps({
          lastMonth,
        });

        if (answer.outcome !== "found") {
          throw new Error(`Expected the list: ${JSON.stringify(answer)}`);
        }

        return answer.gaps.giftsChanged;
      };

      const book = async (gift: string, kind: string, cents: number) => {
        await role(db, null);
        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
              entry_kind, amount_delta_cents, source_key)
           SELECT tenant_id, posted_gift_id, id, legal_entity_id, currency, $2, $3,
                  $2 || gen_random_uuid()
             FROM public.posted_gift_lines WHERE posted_gift_id = $1 AND line_number = 1`,
          [gift, kind, cents],
        );
      };

      const correct = async (
        org: Books,
        gift: string,
        action: string,
        extra = "NULL, NULL, NULL, NULL, NULL",
      ) => {
        await role(db, null);
        await db.query(
          `INSERT INTO public.posted_gift_successors
             (tenant_id, posted_gift_id, revision, command_id, command_digest, action, reason,
              actor_user_id, actor_assignment_id,
              posted_gift_line_id, previous_fund_id, fund_id, designation, is_anonymous)
           SELECT l.tenant_id, l.posted_gift_id, 1, gen_random_uuid(),
                  decode(repeat('00', 32), 'hex'), $2, 'fixture', $3, $4, ${extra}
             FROM public.posted_gift_lines AS l WHERE l.posted_gift_id = $1 AND l.line_number = 1`,
          [gift, action, org.admin.user, org.admin.assignment],
        );
      };

      const redate = async (org: Books, gift: string, date: string) => {
        await role(db, null);
        await db.query(
          `INSERT INTO public.contribution_dating_facts
           SELECT (jsonb_populate_record(f, jsonb_build_object(
                    'id', gen_random_uuid(), 'idempotency_key', gen_random_uuid(),
                    'supersedes_dating_fact_id', f.id, 'revision', 2,
                    'gift_date', $2::text, 'tax_year', extract(year FROM $2::date),
                    'corrected_by_user_id', $3::text, 'corrected_by_assignment_id', $4::text,
                    'correction_reason', 'The date was wrong.'))).*
             FROM public.contribution_dating_facts AS f WHERE f.posted_gift_id = $1`,
          [gift, date, org.admin.user, org.admin.assignment],
        );
      };

      it("counts each once, in the months of its entry, whatever happened to it", () =>
        inTx(db, async () => {
          const org = await keptBooks(db);
          const gifts: string[] = [];

          for (let day = 1; day <= 9; day += 1) {
            gifts.push(await giftIn(db, org, -2, [{ amount: 5000 }], day));
          }

          const [gone = "", ...posted] = gifts;
          await book(gone, "refund_reversal", -100);
          await released(db, org, {}, BEFORE_LAST);
          await expect(changedIn(org, BEFORE_LAST)).resolves.toBe(1);

          const [refunded = "", lost = "", amount = ""] = posted;
          const [voided = "", writtenOff = ""] = posted.slice(3);
          const [imported = "", moved = "", dated = ""] = posted.slice(5);

          const changes: [string, () => Promise<void>][] = [
            [
              "refund",
              async () => await book(refunded, "refund_reversal", -5000),
            ],
            [
              "lost dispute",
              async () => await book(lost, "dispute_reversal", -5000),
            ],
            [
              "amount corrected upwards",
              async () => await book(amount, "correction_delta", 700),
            ],
            ["void", async () => await book(voided, "void", -5000)],
            [
              "write-off",
              async () => await book(writtenOff, "write_off", -5000),
            ],
            [
              "imported void",
              async () => await correct(org, imported, "imported_void"),
            ],
            [
              "fund corrected",
              async () =>
                await correct(
                  org,
                  moved,
                  "fund_correction",
                  "l.id, l.fund_id, l.fund_id, NULL, NULL",
                ),
            ],
            [
              "date corrected",
              async () => await redate(org, dated, LAST_MONTH),
            ],
          ];

          const counted: [string, number][] = [];

          for (const [name, change] of changes) {
            await change();
            counted.push([name, await changedIn(org, BEFORE_LAST)]);
          }

          expect(counted).toStrictEqual(
            changes.map(([name], index) => [name, index + 2]),
          );

          await book(refunded, "dispute_reversal", -1);
          await correct(org, refunded, "amount_correction");
          await expect(changedIn(org, BEFORE_LAST)).resolves.toBe(9);
          await expect(changedIn(org, LAST_MONTH)).resolves.toBe(9);
          await expect(changedIn(org, month(-3))).resolves.toBe(0);
        }));

      it("counts no gift that is whole again, only shows another name, or isn't posted", () =>
        inTx(db, async () => {
          const org = await keptBooks(db);
          const failed = await giftIn(db, org, -2, [{ amount: 5000 }], 1);
          const won = await giftIn(db, org, -2, [{ amount: 5000 }], 2);
          const hidden = await giftIn(db, org, -2, [{ amount: 5000 }], 3);
          await giftIn(db, org, -2, [{ amount: 5000 }], 4);
          await released(db, org, {}, BEFORE_LAST);
          const waiting = await giftIn(db, org, -1);

          await book(failed, "refund_reversal", -5000);
          await book(won, "dispute_reversal", -5000);
          await expect(changedIn(org, LAST_MONTH)).resolves.toBe(2);
          await book(failed, "refund_reinstatement", 5000);
          await book(won, "dispute_reinstatement", 5000);
          await correct(
            org,
            hidden,
            "anonymity_correction",
            "NULL, NULL, NULL, NULL, true",
          );
          await book(waiting, "refund_reversal", -100);
          await expect(changedIn(org, LAST_MONTH)).resolves.toBe(0);
        }));

      it("counts nothing of another organization", () =>
        inTx(db, async () => {
          const org = await keptBooks(db);
          const other = await keptBooks(db);

          for (const books of [org, other]) {
            await giftIn(db, books, -1);
            await released(db, books);
          }

          await role(db, null);

          const { rows: gifts } = await db.query(
            "SELECT id FROM public.posted_gifts WHERE tenant_id = $1",
            [other.tenant],
          );

          await book(readText(readRow(gifts[0]).id), "refund_reversal", -100);
          await expect(changedIn(org, LAST_MONTH)).resolves.toBe(0);
          await expect(changedIn(other, LAST_MONTH)).resolves.toBe(1);
        }));
    });
  },
);
