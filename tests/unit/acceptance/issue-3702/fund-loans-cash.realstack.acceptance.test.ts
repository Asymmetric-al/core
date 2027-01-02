import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_URL, inTx } from "../issue-2681/wp8a-rest2a-harness";
import {
  line,
  plant,
  posted,
  previewed,
  reversing,
} from "./accounting-entries-harness";
import type { PlantedLine } from "./accounting-entries-harness";
import { month, opensIn } from "./accounting-periods-harness";
import { accountFor, addFund } from "./chart-of-accounts-harness";
import {
  free,
  moved,
  previewTransfer,
  transferOf,
  transferring,
  sendTransfer,
} from "./fund-transfers-harness";
import {
  BANK,
  NET_ASSETS,
  RESTRICTED_NET_ASSETS,
  carried,
  openingOrg,
  saved,
  opened,
  kept,
} from "./openings-harness";

describe.skipIf(!ADMIN_URL)(
  "AL-3702: how much cash must stay in the Fund",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const record = async (
      org: Awaited<ReturnType<typeof openingOrg>>["org"],
      lines: PlantedLine[],
      offset = -1,
    ) => {
      const result = await plant(db, org, {
        preparation: 2,
        origin: "source_fact",
        kind: "release",
        date: month(offset),
        lines,
      });

      if (!result.ok) {
        throw new Error(result.message);
      }
    };

    const balances = async (restricted: number, own: number) => {
      const { org, fund } = await openingOrg(db);
      const general = await addFund(db, org);
      await saved(
        db,
        org,
        [
          carried(BANK, general, 100_000),
          carried(NET_ASSETS, general, -100_000),
          carried(BANK, fund, restricted + own),
          ...(own ? [carried(NET_ASSETS, fund, -own)] : []),
          carried(RESTRICTED_NET_ASSETS, fund, -restricted, {
            purpose: "Food",
            perpetual: false,
            file_id: await kept(db, org),
          }),
        ],
        { attested: true, answers: opensIn(month(-4)) },
      );
      await opened(db, org);
      const bank = await accountFor(db, org, "bank");

      const fact = (lines: PlantedLine[], offset = -2) =>
        record(org, lines, offset);

      const held = (amount: number, act?: string, id?: string, offset = 0) =>
        previewTransfer(
          db,
          org,
          transferOf({ bank }, free(fund), general, amount, {
            entry_date: month(offset),
            ...(act && { act }),
            ...(id && { loan_id: id }),
          }),
        );

      const borrow = (amount: number) =>
        moved(
          db,
          org,
          transferOf({ bank }, free(general), fund, amount, {
            entry_date: month(-3),
            act: "loan",
          }),
        );

      const dispute = async (amount: number) =>
        await fact([
          {
            account: await accountFor(db, org, "processor_dispute_receivable"),
            fund,
            debit: amount,
          },
          { account: bank, fund, credit: amount },
        ]);

      const lend = (amount: number) =>
        moved(
          db,
          org,
          transferOf({ bank }, free(fund), general, amount, {
            entry_date: month(-2),
            act: "loan",
          }),
        );

      return { org, fund, bank, held, borrow, fact, dispute, lend };
    };

    const short = (amount: number) => ({
      refusals: [{ reason: "fund_money_restricted", amount }],
    });

    const twoFoodFunds = async (first: "food and wells" | "food") => {
      const { org, fund } = await openingOrg(db);
      const same = await addFund(db, org);
      const borrower = await addFund(db, org);
      const terms = { perpetual: false, file_id: await kept(db, org) };
      const both = first === "food and wells";
      await saved(
        db,
        org,
        [
          carried(BANK, fund, both ? 100_000 : 50_000),
          carried(RESTRICTED_NET_ASSETS, fund, -50_000, {
            purpose: "Food",
            ...terms,
          }),
          ...(both
            ? [
                carried(RESTRICTED_NET_ASSETS, fund, -50_000, {
                  purpose: "Wells",
                  ...terms,
                }),
              ]
            : []),
          carried(BANK, same, 50_000),
          carried(RESTRICTED_NET_ASSETS, same, -50_000, {
            purpose: "Food",
            ...terms,
          }),
        ],
        { attested: true, answers: opensIn(month(-3)) },
      );
      await opened(db, org);
      const bank = await accountFor(db, org, "bank");

      return {
        org,
        fund,
        same,
        borrower,
        bank,
        food: { fund, key: "opening:2" },
      };
    };

    it("moves Food 500.00 while a claim of 500.00 stands for Wells", () =>
      inTx(db, async () => {
        const { org, fund, same, borrower, bank, food } =
          await twoFoodFunds("food and wells");

        const ask = () =>
          previewTransfer(
            db,
            org,
            transferOf({ bank }, food, same, 50_000, { entry_date: month(-1) }),
          );

        expect((await ask()).refusals).toEqual([]);
        await moved(
          db,
          org,
          transferOf({ bank }, free(fund), borrower, 50_000, {
            act: "loan",
            entry_date: month(-2),
          }),
        );
        expect((await ask()).refusals).toEqual([]);
      }));

    it("undoes a mistaken move after the receiving Fund lent its other 500.00", () =>
      inTx(db, async () => {
        const { org, same, borrower, bank, food } = await twoFoodFunds("food");

        const move = await moved(
          db,
          org,
          transferOf({ bank }, food, same, 50_000, { entry_date: month(-2) }),
        );

        expect((await previewed(db, org, reversing(move))).refusals).toEqual(
          [],
        );
        await moved(
          db,
          org,
          transferOf({ bank }, free(same), borrower, 50_000, {
            act: "loan",
            entry_date: month(-2),
          }),
        );
        expect((await previewed(db, org, reversing(move))).refusals).toEqual(
          [],
        );
      }));

    it.each(["processor_dispute_receivable"])(
      "leaves the 500.00 held under a condition in cash when moving Food backed by a %s",
      (kind) =>
        inTx(db, async () => {
          const { org, fund, same, bank, food } = await twoFoodFunds("food");
          const due = await accountFor(db, org, kind);

          const conditional = await accountFor(
            db,
            org,
            "conditional_gift_liability",
          );

          const asked = transferOf({ bank }, food, same, 50_000, {
            entry_date: month(-2),
          });

          await expect(previewTransfer(db, org, asked)).resolves.toMatchObject({
            refusals: [],
          });
          await record(org, [
            { account: bank, fund, debit: 50_000 },
            { account: conditional, fund, credit: 50_000 },
          ]);
          await record(org, [
            { account: due, fund, debit: 50_000 },
            { account: bank, fund, credit: 50_000 },
          ]);

          for (const entry_date of [month(-2), month(-1)]) {
            await expect(
              previewTransfer(db, org, { ...asked, entry_date }),
            ).resolves.toMatchObject(short(0));
          }
        }),
    );

    it("moves all 500.00 of Food despite 20.00 in unpaid fees beside 500.00 for Wells", () =>
      inTx(db, async () => {
        const { org, fund, same, bank, food, borrower } =
          await twoFoodFunds("food and wells");

        const fee = await accountFor(db, org, "processor_fee");
        await record(org, [
          {
            account: fee,
            fund,
            debit: 2000,
            restriction: "without_donor_restrictions",
          },
          { account: bank, fund, credit: 2000 },
        ]);
        await expect(
          previewTransfer(db, org, transferOf({ bank }, food, same, 50_000)),
        ).resolves.toMatchObject({ refusals: [] });
        await expect(
          previewTransfer(db, org, transferOf({ bank }, free(fund), same, 1)),
        ).resolves.toMatchObject(short(0));
        await moved(
          db,
          org,
          transferOf({ bank }, free(fund), borrower, 48_000, { act: "loan" }),
        );
        await expect(
          previewTransfer(db, org, transferOf({ bank }, food, same, 50_000)),
        ).resolves.toMatchObject({ refusals: [] });
      }));

    it.each([false, true])(
      "repays two 500.00 restricted loans in either order without moving borrowed money again (reverse %s)",
      (reverse) =>
        inTx(db, async () => {
          const { org, fund: fundA } = await openingOrg(db);
          const fundB = await addFund(db, org);
          const fileId = await kept(db, org);

          await saved(
            db,
            org,
            [
              carried(BANK, fundA, 50_000),
              carried(RESTRICTED_NET_ASSETS, fundA, -50_000, {
                purpose: "Purpose A",
                perpetual: false,
                file_id: fileId,
              }),
              carried(BANK, fundB, 50_000),
              carried(RESTRICTED_NET_ASSETS, fundB, -50_000, {
                purpose: "Purpose B",
                perpetual: false,
                file_id: fileId,
              }),
            ],
            { attested: true, answers: opensIn(month(-3)) },
          );
          await opened(db, org);
          const bank = await accountFor(db, org, "bank");

          const loanAB = await moved(
            db,
            org,
            transferOf({ bank }, free(fundA), fundB, 50_000, {
              act: "loan",
              entry_date: month(-2),
            }),
          );

          const loanBA = await moved(
            db,
            org,
            transferOf({ bank }, free(fundB), fundA, 50_000, {
              act: "loan",
              entry_date: month(-2),
            }),
          );

          const loans = [
            { from: fundB, to: fundA, id: loanAB },
            { from: fundA, to: fundB, id: loanBA },
          ];

          for (const { from, to, id } of loans) {
            const firstCent = transferOf({ bank }, free(from), to, 1);

            for (const transfer of [firstCent, { ...firstCent, act: "loan" }]) {
              await expect(
                previewTransfer(db, org, transfer),
              ).resolves.toMatchObject(short(0));
            }

            await expect(
              previewed(db, org, reversing(id, { entry_date: month(-1) })),
            ).resolves.toMatchObject({ refusals: [] });
          }

          for (const { from, to, id } of reverse ? loans.toReversed() : loans) {
            await moved(
              db,
              org,
              transferOf({ bank }, free(from), to, 50_000, {
                act: "repayment",
                loan_id: id,
              }),
            );
          }
        }),
    );

    it("repays 200.00 borrowed after lending all 500.00 of restricted cash to another Fund", () =>
      inTx(db, async () => {
        const { org, fund: fundA } = await openingOrg(db);
        const fundB = await addFund(db, org);
        const fundC = await addFund(db, org);
        const fileId = await kept(db, org);

        await saved(
          db,
          org,
          [
            carried(BANK, fundA, 50_000),
            carried(RESTRICTED_NET_ASSETS, fundA, -50_000, {
              purpose: "Purpose A",
              perpetual: false,
              file_id: fileId,
            }),
            carried(BANK, fundC, 20_000),
            carried(NET_ASSETS, fundC, -20_000),
          ],
          { attested: true, answers: opensIn(month(-3)) },
        );
        await opened(db, org);
        const bank = await accountFor(db, org, "bank");

        await moved(
          db,
          org,
          transferOf({ bank }, free(fundA), fundB, 50_000, {
            act: "loan",
            entry_date: month(-2),
          }),
        );

        const loanCA = await moved(
          db,
          org,
          transferOf({ bank }, free(fundC), fundA, 20_000, {
            act: "loan",
            entry_date: month(-1),
          }),
        );

        await expect(
          previewed(db, org, reversing(loanCA, { entry_date: month(-1) })),
        ).resolves.toMatchObject({ refusals: [] });
        await moved(
          db,
          org,
          transferOf({ bank }, free(fundA), fundC, 20_000, {
            act: "repayment",
            loan_id: loanCA,
          }),
        );
      }));

    it("gives no restricted amount for a refused advance against 100.00 of own cash", () =>
      inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const other = await addFund(db, org);

        await saved(
          db,
          org,
          [
            carried(BANK, fund, 10_000),
            carried(NET_ASSETS, fund, -10_000),
            carried(BANK, other, 50_000),
            carried(NET_ASSETS, other, -50_000),
          ],
          { attested: true, answers: opensIn(month(-3)) },
        );
        await opened(db, org);
        const bank = await accountFor(db, org, "bank");

        const refused = await previewTransfer(
          db,
          org,
          transferOf({ bank }, free(fund), other, 50_000, { act: "loan" }),
        );

        expect.soft(refused).not.toHaveProperty("restricted_amount");
        expect(refused).toMatchObject({
          refusals: [{ reason: "fund_share_short", amount: 10_000 }],
        });

        await moved(
          db,
          org,
          transferOf({ bank }, free(other), fund, 20_000, {
            act: "loan",
            entry_date: month(-2),
          }),
        );

        const borrowed = await previewTransfer(
          db,
          org,
          transferOf({ bank }, free(fund), other, 25_000, { act: "loan" }),
        );

        expect(borrowed).not.toHaveProperty("restricted_amount");
        expect(borrowed).toMatchObject({
          refusals: [{ reason: "fund_money_restricted", amount: 10_000 }],
        });
      }));

    it("counts the highest protected share on later days and asks again after 500.00 of rent", () =>
      inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const other = await addFund(db, org);
        const fileId = await kept(db, org);

        await saved(
          db,
          org,
          [
            carried(BANK, fund, 100_000),
            carried(NET_ASSETS, fund, -50_000),
            carried(RESTRICTED_NET_ASSETS, fund, -50_000, {
              purpose: "Food",
              perpetual: false,
              file_id: fileId,
            }),
          ],
          { attested: true, answers: opensIn(month(-4)) },
        );
        await opened(db, org);
        const bank = await accountFor(db, org, "bank");

        const loanReq = transferOf({ bank }, free(fund), other, 50_000, {
          act: "loan",
          entry_date: month(-3),
        });

        const argsBeforeExpense = await transferring(db, org, loanReq);

        const expenseAcc = await accountFor(db, org, "expense");
        await posted(db, org, {
          entry_date: month(-2),
          entry_kind: "ordinary",
          reason: "Unrestricted rent spent later",
          reference: null,
          correction: null,
          corrects_entry_id: null,
          lines: [
            line(expenseAcc, fund, "debit", 50_000, {
              donor_restriction: "without_donor_restrictions",
              expense_function: "management",
              activity_region: "united_states",
            }),
            line(bank, fund, "credit", 50_000),
          ],
        });

        await expect
          .soft(previewTransfer(db, org, loanReq))
          .resolves.toMatchObject({
            restricted_amount: 50_000,
            refusals: [],
          });

        await expect(
          sendTransfer(db, org, argsBeforeExpense),
        ).resolves.toMatchObject({
          outcome: "stale",
        });
      }));

    it("keeps the remaining 500.00 restricted after lending 500.00 with 500.00 of own cash", () =>
      inTx(db, async () => {
        const { org, fund, bank, held } = await balances(50_000, 50_000);
        const other = await addFund(db, org);
        await moved(
          db,
          org,
          transferOf({ bank }, free(fund), other, 50_000, { act: "loan" }),
        );
        await expect(held(1)).resolves.toMatchObject(short(0));
        await expect(held(50_000, "loan")).resolves.toMatchObject({
          refusals: [],
          restricted_amount: 50_000,
        });
      }));

    it("lets a disputed gift of the Fund’s own cover none of the cash its donors restricted, including on a later day", () =>
      inTx(db, async () => {
        const { org, fund, bank, held, borrow, fact, dispute } = await balances(
          10_000,
          10_000,
        );

        await expect(held(10_000)).resolves.toMatchObject({ refusals: [] });
        await dispute(10_000);
        await expect(held(1)).resolves.toMatchObject(short(0));
        await expect(held(1, undefined, undefined, -3)).resolves.toMatchObject(
          short(0),
        );
        await expect(held(10_000, "loan")).resolves.toMatchObject({
          restricted_amount: 10_000,
          refusals: [],
        });
        const id = await borrow(5000);
        await fact([
          {
            account: await accountFor(db, org, "other_asset"),
            fund,
            debit: 5000,
          },
          { account: bank, fund, credit: 5000 },
        ]);
        await expect(held(1, "repayment", id)).resolves.toMatchObject(short(0));
      }));

    it("keeps 200.00 in cash after a 100.00 dispute and frees only 20.00 when the Fund's own 60.00 is joined by another 60.00", () =>
      inTx(db, async () => {
        const { org, fund, bank, held, fact, dispute } = await balances(
          20_000,
          6000,
        );

        await dispute(10_000);
        await expect(held(1)).resolves.toMatchObject(short(0));
        await fact(
          [
            { account: bank, fund, debit: 6000 },
            {
              account: await accountFor(db, org, "other_income"),
              fund,
              credit: 6000,
              restriction: "without_donor_restrictions",
            },
          ],
          -1,
        );
        await expect(held(2000)).resolves.toMatchObject({ refusals: [] });
        await expect(held(2001)).resolves.toMatchObject(short(2000));
        await expect(held(5000, "loan")).resolves.toMatchObject({
          restricted_amount: 3000,
          refusals: [],
        });
      }));

    it.each([
      ["dispute", 39_000],
      ["loan", 49_000],
    ] as const)(
      "keeps the later cash limit after a %s for the amount of the whole restriction",
      (kind, available) =>
        inTx(db, async () => {
          const { org, fund, held, borrow, fact, dispute, lend } =
            await balances(10_000, 0);

          const id = await borrow(50_000);
          await (kind === "loan" ? lend : dispute)(10_000);
          await fact(
            [
              {
                account: await accountFor(db, org, "other_asset"),
                fund,
                debit: 1000,
              },
              {
                account: await accountFor(db, org, "processor_clearing"),
                fund,
                credit: 1000,
              },
            ],
            -1,
          );
          await expect(
            held(available, "repayment", id, -2),
          ).resolves.toMatchObject({
            refusals: [],
          });
          await expect(
            held(available + 1, "repayment", id, -2),
          ).resolves.toMatchObject(short(available));
        }),
    );

    it("refuses a source fact on an interfund account even when the entry balances", () =>
      inTx(db, async () => {
        const { org, fund, bank } = await balances(10_000, 0);
        const due = await accountFor(db, org, "due_to_other_funds");
        await expect(
          plant(db, org, {
            preparation: 2,
            origin: "source_fact",
            kind: "release",
            date: month(-1),
            lines: [
              { account: bank, fund, debit: 5000 },
              { account: due, fund, credit: 5000 },
            ],
          }),
        ).resolves.toMatchObject({
          ok: false,
          message: "accounting_entry_role_refused",
        });
      }));
  },
);
