import { lostPosting } from "./lost-posting-harness";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { JsonObject } from "@asym/database/types";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  feeFund,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  line,
  neighbourBooks,
  plant,
  posted,
  preview,
  previewed,
  readEntry,
  reversing,
  stored,
} from "./accounting-entries-harness";
import type { PlantedLine } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import {
  accountFor,
  addFund,
  change,
  changing,
} from "./chart-of-accounts-harness";
import {
  free,
  moved,
  previewTransfer,
  sendTransfer,
  transferOf,
  transferring,
} from "./fund-transfers-harness";
import { transferScene } from "./fund-transfers-scene";
import { workerFund } from "./openings-harness";
import { underEachHold } from "./restore-check-harness";
import {
  FOOD_CENTS,
  WITH,
  bought,
  centsHeld,
  decideTerms,
  entryWith,
  received,
  releasedFrom,
  restrictionBooks,
  settleAll,
  spent,
  takenBack,
} from "./restrictions-harness";

const TODAY = month(0);

const APPLIED = { outcome: "applied" };

const WITHOUT = "without_donor_restrictions";

const PAYMENT_ACCOUNTS = [
  "bank",
  "undeposited_funds",
  "processor_clearing",
  "payout_in_transit",
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: money that may not move between Funds",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const { withWells, refusals, interest } = transferScene(db);

    describe("the limits", () => {
      it("are what the restriction holds on that day and on every later one", () =>
        withWells(async ({ books, wells, other }) => {
          const { org, relief } = books;
          await interest(books, relief, 500_000);
          const cost = await spent(db, books, relief, 80_000, month(-1));
          await releasedFrom(db, org, wells, [{ entry: cost, cents: 80_000 }]);

          for (const [day, cents, amount] of [
            [TODAY, 20_011, 20_010],
            [month(-2), 20_011, 20_010],
            [month(-2), 20_010, null],
          ] as const) {
            await expect(
              refusals(
                books,
                transferOf(books, wells, other, cents, { entry_date: day }),
              ),
            ).resolves.toStrictEqual(
              amount === null
                ? []
                : [{ reason: "restriction_short", fund_id: relief, amount }],
            );
          }
        }));

      it("are the Fund's own share of the bank account, so no loan appears by itself", () =>
        withWells(async ({ books, wells, other, there }) => {
          const { org, relief } = books;
          await moved(
            db,
            org,
            transferOf(books, wells, other, 100_010, { entry_date: month(-2) }),
          );
          await bought(db, books, other, 40_010, month(-1));

          for (const [day, cents, amount] of [
            [TODAY, 60_001, 60_000],
            [month(-2), 60_001, 60_000],
            [TODAY, 60_000, null],
          ] as const) {
            await expect(
              refusals(
                books,
                transferOf(books, there, relief, cents, { entry_date: day }),
              ),
            ).resolves.toStrictEqual(
              amount === null
                ? []
                : [{ reason: "fund_share_short", fund_id: other, amount }],
            );
          }
        }));

      it("keep the money that a Fund needs for its restrictions, on that day and later", () =>
        withWells(async ({ books, other }) => {
          const { org, relief } = books;

          const asking = async (cents: number, day = TODAY) =>
            await refusals(
              books,
              transferOf(books, free(relief), other, cents, {
                entry_date: day,
              }),
            );

          const short = (amount: number) => [
            { reason: "fund_money_restricted", fund_id: relief, amount },
          ];

          await expect(asking(1)).resolves.toStrictEqual(short(0));
          await interest(books, relief, 30_000);
          await expect(asking(30_001)).resolves.toStrictEqual(short(30_000));
          await expect(asking(30_000)).resolves.toStrictEqual([]);
          await spent(db, books, relief, 10_000, month(-1));
          await expect(asking(20_001, month(-2))).resolves.toStrictEqual(
            short(20_000),
          );
          const income = await accountFor(db, org, "other_income");
          let left = 20_000;

          for (const at of [
            "undeposited_funds",
            "processor_clearing",
            "payout_in_transit",
          ]) {
            const account = await accountFor(db, org, at);

            const held = await plant(db, org, {
              preparation: 2,
              origin: "source_fact",
              kind: "release",
              date: month(-3),
              lines: [
                { account, fund: relief, debit: 5000 },
                {
                  account: income,
                  fund: relief,
                  credit: 5000,
                  restriction: WITHOUT,
                },
              ],
            });

            expect(held.ok, held.message).toBe(true);
            expect(PAYMENT_ACCOUNTS).toContain(account.accountRole);
            left += 5000;
            await expect(asking(left + 1), at).resolves.toStrictEqual(
              short(left),
            );
          }
        }));

      it("keep what the Fund holds under a condition or for others", () =>
        withWells(async ({ books, other }) => {
          const { org, relief, bank } = books;
          await interest(books, relief, 30_000);
          const asked = transferOf(books, free(relief), other, 30_000);

          for (const at of [
            "conditional_gift_liability",
            "agent_gift_liability",
          ]) {
            await expect(refusals(books, asked), at).resolves.toStrictEqual([]);
            await role(db, null);
            await db.query("SAVEPOINT owed");
            const account = await accountFor(db, org, at);

            const owed = await plant(db, org, {
              preparation: 2,
              origin: "source_fact",
              kind: "release",
              date: month(-1),
              lines: [
                { account: bank, fund: relief, debit: 7000 },
                { account, fund: relief, credit: 7000 },
              ],
            });

            expect(owed.ok, owed.message).toBe(true);
            await expect(refusals(books, asked), at).resolves.toStrictEqual([]);
            await expect(
              refusals(books, { ...asked, amount: 30_001 }),
              at,
            ).resolves.toStrictEqual([
              {
                reason: "fund_money_restricted",
                fund_id: relief,
                amount: 30_000,
              },
            ]);
            await role(db, null);
            await db.query("ROLLBACK TO SAVEPOINT owed");
            await db.query("SET CONSTRAINTS ALL DEFERRED");
          }
        }));

      it("keep borrowed money out of the amount a Fund may give away", () =>
        withWells(async ({ books, other }) => {
          const { org, relief, general } = books;
          await interest(books, relief, 30_000);
          await moved(
            db,
            org,
            transferOf(books, free(general), relief, 7000, {
              act: "loan",
              entry_date: month(-1),
              due_on: month(1),
            }),
          );
          const asked = transferOf(books, free(relief), other, 30_000);
          await expect(refusals(books, asked)).resolves.toStrictEqual([]);
          await expect(
            refusals(books, { ...asked, amount: 30_001 }),
          ).resolves.toStrictEqual([
            {
              reason: "fund_money_restricted",
              fund_id: relief,
              amount: 30_000,
            },
          ]);
        }));

      it("keep the money of the Fund's other restrictions when one of them moves", () =>
        withWells(async ({ books, wells, other }) => {
          const { org, relief } = books;
          const cost = await spent(db, books, relief, 100_010, month(-1));
          const asked = transferOf(books, wells, other, FOOD_CENTS);

          for (const entry_date of [TODAY, month(-2)]) {
            await expect(
              refusals(books, { ...asked, entry_date }),
            ).resolves.toStrictEqual([
              { reason: "fund_money_restricted", fund_id: relief, amount: 0 },
            ]);
          }

          await releasedFrom(db, org, wells, [{ entry: cost, cents: 40_010 }]);
          await interest(books, relief, 60_000);
          await expect(
            refusals(books, { ...asked, amount: 60_000 }),
          ).resolves.toStrictEqual([]);
        }));

      it("let a restriction cover the processor fee but keep back the disputed money", () =>
        withWells(async ({ books, wells, other }) => {
          const { org, relief, bank } = books;
          const food = await decideTerms(db, org, relief, "Food", "purpose");
          await received(db, books, food, 5000);
          const asked = transferOf(books, wells, other, 100_010);

          const booked = async (lines: PlantedLine[]) => {
            await role(db, null);

            const answer = await plant(db, org, {
              preparation: 2,
              origin: "source_fact",
              kind: "release",
              date: month(-1),
              lines,
            });

            expect(answer.ok, answer.message).toBe(true);
          };

          const paid = (credit: number) => ({
            account: bank,
            fund: relief,
            credit,
          });

          const [fee, disputed] = [
            await accountFor(db, org, "processor_fee"),
            await accountFor(db, org, "processor_dispute_receivable"),
          ];

          const left = (amount: number) => [
            { reason: "fund_money_restricted", fund_id: relief, amount },
          ];

          await booked([
            { account: fee, fund: relief, debit: 2000, restriction: WITHOUT },
            paid(2000),
          ]);
          await expect(refusals(books, asked)).resolves.toStrictEqual([]);
          await booked([
            { account: disputed, fund: relief, debit: 3000 },
            paid(3000),
          ]);
          await expect(refusals(books, asked)).resolves.toStrictEqual(
            left(97_010),
          );

          await expect(
            refusals(books, transferOf(books, free(relief), other, 1)),
          ).resolves.toStrictEqual(left(0));

          await spent(db, books, relief, 10_000, month(-1));
          await expect(refusals(books, asked)).resolves.toStrictEqual(
            left(87_010),
          );
          await interest(books, relief, 2000);
          await expect(refusals(books, asked)).resolves.toStrictEqual(
            left(87_010),
          );
          await interest(books, relief, 1000);
          await expect(refusals(books, asked)).resolves.toStrictEqual(
            left(88_010),
          );
        }));

      it("don't count a restriction that a refund overdrew against what another one needs", () =>
        withWells(async ({ books, wells, other }) => {
          const { org, relief } = books;
          const cost = await spent(db, books, relief, 100_010, month(-1));
          await releasedFrom(db, org, wells, [{ entry: cost, cents: 100_010 }]);
          await role(db, null);
          await takenBack(db, books, wells, FOOD_CENTS);
          await expect(centsHeld(db, org, wells)).resolves.toBe(-FOOD_CENTS);
          await interest(books, relief, FOOD_CENTS);
          await expect(
            refusals(books, transferOf(books, free(relief), other, 1)),
          ).resolves.toStrictEqual([
            { reason: "fund_money_restricted", fund_id: relief, amount: 0 },
          ]);
        }));

      it("ask for a second person by the amount that moves", () =>
        withWells(async ({ books, wells, other }) => {
          const { org } = books;

          for (const [above, found] of [
            [4999, [{ reason: "second_person_needed" }]],
            [5000, []],
          ] as const) {
            await role(db, null);
            await db.query(
              `INSERT INTO public.contribution_approval_policies
               (tenant_id, ownership_mode, second_approver_amount_cents)
             VALUES ($1, 'one_approver', $2)
             ON CONFLICT (tenant_id) DO UPDATE
               SET second_approver_amount_cents = EXCLUDED.second_approver_amount_cents`,
              [org.tenant, above],
            );
            await expect(
              refusals(books, transferOf(books, wells, other, 5000)),
            ).resolves.toStrictEqual(found);
          }
        }));

      it("hold it back while the books wait for the check after a restore", () =>
        withWells(async ({ books, wells, other }) => {
          const { org, relief } = books;
          const cost = await spent(db, books, relief, 5000);
          const transfer = transferOf(books, wells, other, 4000);
          const command = await transferring(db, org, transfer);
          await underEachHold(db, org, cost, async (hold) => {
            await expect(refusals(books, transfer)).resolves.toStrictEqual([
              { reason: hold },
            ]);
            await expect(sendTransfer(db, org, command)).resolves.toMatchObject(
              {
                outcome: "refused",
                reason: hold,
              },
            );
          });
        }));

      it("keep it out of the future, out of other organizations and out of Funds that hold no entry by hand", () =>
        withWells(async ({ books, wells, other }) => {
          const { org } = books;
          await expect(
            refusals(
              books,
              transferOf(books, wells, other, 1050, { entry_date: month(1) }),
            ),
          ).resolves.toStrictEqual([{ reason: "date_in_future" }]);
          const strange = await restrictionBooks(db);
          const next = await neighbourBooks(db, books);
          const own = await workerFund(db, org);

          for (const fund of [strange.relief, next.relief, own]) {
            await expect(
              refusals(
                books,
                transferOf(books, free(books.general), fund, 1050),
              ),
            ).resolves.toStrictEqual([{ reason: "fund_unknown" }]);
          }

          const fees = await feeFund(db, org);
          await expect(
            refusals(books, transferOf(books, wells, fees, 1050)),
          ).resolves.toMatchObject([
            { reason: "fund_takes_no_restricted_money" },
          ]);

          for (const account of [strange.bank, next.bank, books.expense]) {
            await expect(
              refusals(
                { ...books },
                transferOf({ bank: account }, free(books.general), other, 1050),
              ),
            ).resolves.toStrictEqual([
              { reason: "account_unknown", line: 2 },
              { reason: "account_unknown", line: 3 },
            ]);
          }

          await expect(
            previewTransfer(
              db,
              { ...org, entity: strange.org.entity },
              transferOf(books, wells, other, 1050),
            ),
          ).resolves.not.toHaveProperty("refusals");
          await expect(
            previewTransfer(
              db,
              strange.org,
              transferOf(books, wells, other, 1050),
              org.finance,
            ),
          ).rejects.toThrow("42501");
        }));
    });

    describe("its reversal", () => {
      it("refuses the old preview after the move went through and was reversed", () =>
        withWells(async ({ books, wells, other }) => {
          const { org } = books;
          const request = transferOf(books, wells, other, 40_000);
          const before = await transferring(db, org, request);
          const id = await moved(db, org, request);
          await posted(db, org, reversing(id, { entry_date: TODAY }));
          await expect(sendTransfer(db, org, before)).resolves.toMatchObject({
            outcome: "stale",
          });
          await moved(db, org, request);
        }));

      it("brings the money and the restriction back, once, and is itself a move", () =>
        withWells(async ({ books, wells, other, there }) => {
          const { org } = books;

          const id = await moved(
            db,
            org,
            transferOf(books, wells, other, 40_000),
          );

          const undo = reversing(id, { entry_date: TODAY });
          await expect(previewed(db, org, undo)).resolves.toMatchObject({
            amount: 40_000,
            refusals: [],
          });
          const back = await posted(db, org, undo);
          await expect(centsHeld(db, org, wells)).resolves.toBe(100_010);
          await expect(centsHeld(db, org, there)).resolves.toBe(0);
          await expect(readEntry(db, org, back)).resolves.toMatchObject({
            origin: "fund_transfer",
            correction: "reversal",
            amount: 40_000,
          });

          const alsoCorrected: unknown = expect.arrayContaining([
            { reason: "entry_already_corrected", entry_id: back },
          ]);

          await expect(previewed(db, org, undo)).resolves.toMatchObject({
            refusals: alsoCorrected,
          });
        }));

      it("takes no restricted money to another Fund again, because nobody would compare the terms", () =>
        withWells(async ({ books, wells, other, there }) => {
          const { org, relief, general } = books;
          const again = [{ reason: "transfer_again" }];

          const undone = async (id: string) =>
            (await previewed(db, org, reversing(id, { entry_date: TODAY })))
              .refusals;

          const away = await moved(
            db,
            org,
            transferOf(books, wells, other, 40_000),
          );

          const back = await posted(
            db,
            org,
            reversing(away, { entry_date: TODAY }),
          );

          await expect(undone(back)).resolves.toStrictEqual(again);
          await moved(db, org, transferOf(books, wells, other, 40_000));

          const home = await moved(
            db,
            org,
            transferOf(books, there, relief, 40_000, { same_terms: false }),
          );

          await expect(undone(home)).resolves.toStrictEqual(again);

          const third = await addFund(db, org);
          await decideTerms(db, org, third, "Water for all", "purpose");
          await moved(db, org, transferOf(books, wells, other, 40_000));

          const onward = await moved(
            db,
            org,
            transferOf(books, there, third, 40_000),
          );

          await expect(undone(onward)).resolves.toStrictEqual([]);

          const bare = await moved(
            db,
            org,
            transferOf(books, free(general), other, 5000),
          );

          await expect(
            undone(
              await posted(db, org, reversing(bare, { entry_date: TODAY })),
            ),
          ).resolves.toStrictEqual([]);
        }));

      it("is refused once the other Fund released the money or spent its share", () =>
        withWells(async ({ books, wells, other, there }) => {
          const { org, general } = books;

          const id = await moved(
            db,
            org,
            transferOf(books, wells, other, 40_000),
          );

          const undo = reversing(id, { entry_date: TODAY });
          const cost = await spent(db, books, other, 15_000, TODAY);
          await expect(previewed(db, org, undo)).resolves.toMatchObject({
            refusals: [
              { reason: "fund_share_short", fund_id: other, amount: 25_000 },
            ],
          });
          await releasedFrom(db, org, there, [{ entry: cost, cents: 15_000 }]);
          await moved(db, org, transferOf(books, free(general), other, 15_000));
          await expect(previewed(db, org, undo)).resolves.toMatchObject({
            refusals: [
              { reason: "restriction_short", fund_id: other, amount: 25_000 },
            ],
          });
        }));

      it("is the only correction: nobody adjusts a move, and nobody writes one by hand", () =>
        withWells(async ({ books, wells, other }) => {
          const { org, relief, bank } = books;
          const account = await accountFor(db, org, "fund_transfer");

          const id = await moved(
            db,
            org,
            transferOf(books, wells, other, 40_000),
          );

          const lines = [
            line(bank, relief, "debit", 100),
            line(books.income, relief, "credit", 100, {
              donor_restriction: WITHOUT,
            }),
          ];

          await expect(
            previewed(
              db,
              org,
              entryWith(books, {
                entry_date: TODAY,
                correction: "adjustment",
                corrects_entry_id: id,
                lines,
              }),
            ),
          ).resolves.toMatchObject({
            refusals: [{ reason: "entry_is_transfer" }],
          });
          await expect(
            previewed(
              db,
              org,
              entryWith(books, {
                lines: [
                  line(account, relief, "debit", 100, {
                    donor_restriction: WITH,
                    restriction_key: wells.key,
                  }),
                  line(bank, relief, "credit", 100),
                ],
              }),
            ),
          ).resolves.toMatchObject({
            refusals: [{ reason: "fund_transfer_account", line: 1 }],
          });
          await expect(
            preview(db, org, {
              ...entryWith(books, { lines }),
              same_terms: true,
            }),
          ).resolves.toMatchObject({ error: { code: "22023" } });
        }));
    });

    describe("one command", () => {
      it("keeps one move if the form is filled in again after the bank was renamed", () =>
        withWells(async ({ books, wells, other }) => {
          const { org, bank } = books;
          const move = transferOf(books, wells, other, 1050);
          const command = await transferring(db, org, move);
          const lost = lostPosting(command);
          const first = await sendTransfer(db, org, lost.first);
          expect(first).toMatchObject(APPLIED);
          await settleAll(db);
          const once = await stored(db, org);
          await expect(
            change(db, org, changing(org, bank, { p_name: "Main bank" })),
          ).resolves.toMatchObject(APPLIED);
          const newer = await transferring(db, org, move);
          expect(newer.p_preview_sha256).not.toBe(command.p_preview_sha256);
          await expect(
            sendTransfer(db, org, lost.retry(newer)),
          ).resolves.toEqual({ ...first, outcome: "exact_replay" });
          await expect(stored(db, org)).resolves.toEqual(once);
        }));

      it("posts once, and not when what was checked has changed", () =>
        withWells(async ({ books, wells, other }) => {
          const { org } = books;
          const transfer = transferOf(books, wells, other, 1050);
          const command = await transferring(db, org, transfer);
          const stale = await transferring(db, org, transfer);
          const first = await sendTransfer(db, org, command);
          expect(first).toMatchObject(APPLIED);
          await settleAll(db);
          await expect(sendTransfer(db, org, command)).resolves.toStrictEqual({
            ...first,
            outcome: "exact_replay",
          });
          await expect(
            sendTransfer(db, org, {
              ...command,
              p_transfer: { ...transfer, amount: 1051 },
            }),
          ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
          await decideTerms(db, org, other, "Wells of others", "never");
          await decideTerms(db, org, other, "Wells of the east", "purpose");
          await expect(sendTransfer(db, org, stale)).resolves.toStrictEqual({
            outcome: "stale",
          });
        }));

      it("is a move of one amount between two Funds and nothing else", () =>
        withWells(async ({ books, wells, other }) => {
          const { org, relief } = books;
          const good = transferOf(books, wells, other, 1050);

          const malformed: JsonObject[] = [
            { to_fund_id: relief },
            { amount: 0 },
            { amount: -5 },
            { amount: "1e3" },
            { entry_kind: "reconciling" },
            { entry_kind: "release" },
            { restriction_key: "opening:0" },
            { restriction_key: `fund:${other}` },
            { same_terms: null },
            { same_terms: "yes" },
            { account_id: null },
            { lines: [] },
            { other_order: true },
          ];

          for (const extra of malformed) {
            await db.query("SAVEPOINT one");
            await expect(
              previewTransfer(db, org, { ...good, ...extra }),
              JSON.stringify(extra),
            ).rejects.toThrow("22023");
            await db.query("ROLLBACK TO SAVEPOINT one");
          }

          const quiet = await transferring(db, org, {
            ...good,
            reason: "  ",
          });

          await expect(sendTransfer(db, org, quiet)).resolves.toMatchObject({
            outcome: "refused",
            reason: "reason_missing",
          });
        }));
    });
  },
);
