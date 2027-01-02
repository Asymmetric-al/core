import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_URL, inTx, role } from "../issue-2681/wp8a-rest2a-harness";
import { line, plant, posted, reversing } from "./accounting-entries-harness";
import { month, opensIn } from "./accounting-periods-harness";
import { accountFor, addFund } from "./chart-of-accounts-harness";
import {
  free,
  moved,
  previewTransfer,
  sendTransfer,
  transferOf,
  transferring,
} from "./fund-transfers-harness";
import {
  BANK,
  NET_ASSETS,
  RESTRICTED_NET_ASSETS,
  carried,
  kept,
  opened,
  openingOrg,
  saved,
} from "./openings-harness";

const DEBTS = ["accrued_expense", "other_liability"];
const ORDERS = ["before", "after"];

const EACH_WAY = DEBTS.flatMap((debt) =>
  ORDERS.map((order) => [debt, order] as const),
);

const nothing = { refusals: [{ reason: "fund_money_restricted", amount: 0 }] };

const upTo = (amount: number) => ({
  refusals: [{ reason: "fund_money_restricted", amount }],
});

const allowed = { refusals: [] };

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what a Fund owes outside beside its loans",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const school = async (own: number, food: number) => {
      const { org, fund } = await openingOrg(db);
      const general = await addFund(db, org);
      const relief = await addFund(db, org);
      const terms = { perpetual: false, file_id: await kept(db, org) };

      await saved(
        db,
        org,
        [
          carried(BANK, general, 1_000_000),
          carried(NET_ASSETS, general, -1_000_000),
          carried(BANK, fund, own + food),
          ...(own ? [carried(NET_ASSETS, fund, -own)] : []),
          carried(RESTRICTED_NET_ASSETS, fund, -food, {
            purpose: "Food",
            ...terms,
          }),
          carried(BANK, relief, 100),
          carried(RESTRICTED_NET_ASSETS, relief, -100, {
            purpose: "Food",
            ...terms,
          }),
        ],
        { attested: true, answers: opensIn(month(-4)) },
      );
      await opened(db, org);
      const bank = await accountFor(db, org, "bank");

      const books = async (
        debit: string,
        credit: string,
        cents: number,
        offset = -1,
      ) => {
        const lineOn = async (name: string, side: "debit" | "credit") =>
          line(
            await accountFor(db, org, name),
            fund,
            side,
            cents,
            name === "expense"
              ? {
                  donor_restriction: "without_donor_restrictions",
                  expense_function: "management",
                  activity_region: "united_states",
                }
              : {},
          );

        return await posted(db, org, {
          entry_date: month(offset),
          entry_kind: "ordinary",
          reason: "What the school owes or pays.",
          reference: null,
          correction: null,
          corrects_entry_id: null,
          lines: [await lineOn(debit, "debit"), await lineOn(credit, "credit")],
        });
      };

      const billedBySource = async (debt: string, cents: number) => {
        const bill = await plant(db, org, {
          preparation: 2,
          origin: "source_fact",
          kind: "release",
          date: month(-1),
          lines: [
            {
              account: await accountFor(db, org, "expense"),
              fund,
              debit: cents,
              restriction: "without_donor_restrictions",
            },
            { account: await accountFor(db, org, debt), fund, credit: cents },
          ],
        });

        expect(bill.ok, bill.message).toBe(true);
        await role(db, null);
      };

      const lending = (cents: number, offset = -2) =>
        transferOf({ bank }, free(fund), general, cents, {
          act: "loan",
          entry_date: month(offset),
        });

      const gives = (cents: number, extra = {}, key: string | null = null) =>
        previewTransfer(
          db,
          org,
          transferOf({ bank }, { fund, key }, key ? relief : general, cents, {
            entry_date: month(0),
            ...extra,
          }),
        );

      return {
        org,
        books,
        billedBySource,
        lending,
        lends: (cents: number, offset?: number) =>
          moved(db, org, lending(cents, offset)),
        borrows: (cents: number) =>
          moved(
            db,
            org,
            transferOf({ bank }, free(general), fund, cents, {
              act: "loan",
              entry_date: month(-2),
            }),
          ),
        getsBack: (cents: number, loan: string) =>
          moved(
            db,
            org,
            transferOf({ bank }, free(general), fund, cents, {
              act: "repayment",
              loan_id: loan,
            }),
          ),
        moves: (cents: number) => gives(cents),
        movesFood: (cents: number) =>
          gives(cents, {}, `opening:${own ? 5 : 4}`),
        wouldLend: (cents: number) => gives(cents, { act: "loan" }),
        repays: (cents: number, loan: string) =>
          gives(cents, { act: "repayment", loan_id: loan }),
      };
    };

    it.each(EACH_WAY)(
      "keeps the donors' 500.00 when a bill of 300.00 on %s is booked %s the Fund lends its own 500.00",
      (debt, order) =>
        inTx(db, async () => {
          const { org, books, lending, lends, ...fund } = await school(
            50_000,
            50_000,
          );

          const bill = () =>
            books("expense", debt, 30_000, order === "before" ? -3 : -1);

          if (order === "before") {
            await bill();
          }

          await expect(
            previewTransfer(db, org, lending(50_000)),
          ).resolves.toMatchObject({ ...allowed, restricted_amount: 0 });
          const loan = await lends(50_000);

          if (order === "after") {
            await bill();
          }

          await expect(fund.moves(1)).resolves.toMatchObject(nothing);
          await expect(fund.wouldLend(50_000)).resolves.toMatchObject({
            ...allowed,
            restricted_amount: 50_000,
          });
          await expect(fund.movesFood(50_000)).resolves.toMatchObject(allowed);

          await books(debt, "bank", 30_000, 0);
          await expect(fund.moves(1)).resolves.toMatchObject(nothing);

          await fund.getsBack(50_000, loan);
          await expect(fund.moves(20_000)).resolves.toMatchObject(allowed);
          await expect(fund.moves(20_001)).resolves.toMatchObject(upTo(20_000));
        }),
    );

    it.each(EACH_WAY)(
      "keeps the 200.00 that Finance agreed to lend of the donors' money beside a bill of 100.00 on %s booked %s the loan",
      (debt, order) =>
        inTx(db, async () => {
          const { org, books, lending, ...fund } = await school(30_000, 70_000);

          const bill = () =>
            books("expense", debt, 10_000, order === "before" ? -3 : -1);

          const first = order === "before" ? await bill() : null;

          const agreed = await transferring(db, org, lending(50_000));
          await expect(
            previewTransfer(db, org, lending(50_000)),
          ).resolves.toMatchObject({ ...allowed, restricted_amount: 20_000 });

          const later = first ?? (await bill());
          await expect(sendTransfer(db, org, agreed)).resolves.toMatchObject({
            outcome: "applied",
          });

          await expect(fund.moves(1)).resolves.toMatchObject(nothing);
          await expect(fund.wouldLend(50_000)).resolves.toMatchObject({
            ...allowed,
            restricted_amount: 50_000,
          });

          await posted(db, org, reversing(later, { entry_date: month(0) }));
          await expect(fund.moves(1)).resolves.toMatchObject(nothing);
          await expect(fund.wouldLend(50_000)).resolves.toMatchObject({
            ...allowed,
            restricted_amount: 50_000,
          });
        }),
    );

    it.each(DEBTS)(
      "gives back only the Fund's own 500.00 when its loan is undone beside a bill of 300.00 on %s",
      (debt) =>
        inTx(db, async () => {
          const { org, books, lends, ...fund } = await school(50_000, 50_000);
          const loan = await lends(50_000);
          await books("expense", debt, 30_000);
          await expect(fund.moves(1)).resolves.toMatchObject(nothing);

          await posted(db, org, reversing(loan, { entry_date: month(0) }));
          await expect(fund.moves(50_000)).resolves.toMatchObject(allowed);
          await expect(fund.moves(50_001)).resolves.toMatchObject(upTo(50_000));
        }),
    );

    it.each(DEBTS)(
      "repays the 200.00 it borrowed, beside a bill of 300.00 on %s, and lets nothing else go",
      (debt) =>
        inTx(db, async () => {
          const { books, lends, borrows, ...fund } = await school(
            50_000,
            50_000,
          );

          await lends(50_000);
          const borrowed = await borrows(20_000);
          await expect(fund.repays(20_000, borrowed)).resolves.toMatchObject(
            allowed,
          );

          await books("expense", debt, 30_000);
          await expect(fund.repays(20_000, borrowed)).resolves.toMatchObject(
            allowed,
          );
          await expect(fund.moves(1)).resolves.toMatchObject(nothing);
        }),
    );

    it.each(["payable", "organization_card"])(
      "keeps the donors' 500.00 beside a bill of 300.00 that a source books on %s",
      (debt) =>
        inTx(db, async () => {
          const { billedBySource, lends, ...fund } = await school(
            50_000,
            50_000,
          );

          await lends(50_000);
          await billedBySource(debt, 30_000);
          await expect(fund.moves(1)).resolves.toMatchObject(nothing);
        }),
    );

    it.each(
      DEBTS.flatMap((debt) =>
        ["property_and_equipment", "other_asset"].map(
          (thing) => [debt, thing] as const,
        ),
      ),
    )(
      "still refuses to repay from the donors' cash after a bill of 300.00 on %s, once the borrowed 200.00 went into %s",
      (debt, thing) =>
        inTx(db, async () => {
          const { books, lends, borrows, ...fund } = await school(
            50_000,
            50_000,
          );

          await lends(50_000);
          const borrowed = await borrows(20_000);
          await books(thing, "bank", 20_000);
          await expect(fund.repays(1, borrowed)).resolves.toMatchObject(
            nothing,
          );

          await books("expense", debt, 30_000);
          await expect(fund.repays(1, borrowed)).resolves.toMatchObject({
            refusals: [{ reason: "loan_release_needed", amount: 0 }],
          });
        }),
    );

    it.each(["bank", ...DEBTS])(
      "keeps the donors' cash once the Fund buys equipment for 200.00 on %s, though it lent 300.00 of theirs",
      (paidFrom) =>
        inTx(db, async () => {
          const { books, lends, borrows, ...fund } = await school(0, 50_000);
          await lends(30_000);
          const borrowed = await borrows(20_000);
          await expect(fund.repays(20_000, borrowed)).resolves.toMatchObject(
            allowed,
          );

          await books("property_and_equipment", paidFrom, 20_000);
          await expect(fund.repays(1, borrowed)).resolves.toMatchObject(
            nothing,
          );
        }),
    );

    it("keeps the donors' cash once the Fund pays 200.00 on a debt that it doesn't have yet", () =>
      inTx(db, async () => {
        const { books, lends, borrows, ...fund } = await school(50_000, 50_000);
        await lends(50_000);
        const borrowed = await borrows(20_000);
        await books("other_liability", "bank", 20_000);

        await expect(fund.repays(1, borrowed)).resolves.toMatchObject(nothing);
      }));

    it.each([
      ["other_liability", "accrued_expense", "loan_release_needed"],
      ["other_asset", "accumulated_depreciation", "fund_money_restricted"],
    ])(
      "keeps the donors' cash after paying on %s when the Fund later credits %s",
      (paid, credited, reason) =>
        inTx(db, async () => {
          const { books, lends, borrows, repays } = await school(
            50_000,
            50_000,
          );

          await lends(50_000);
          const borrowed = await borrows(20_000);
          await books(paid, "bank", 20_000);
          await expect(repays(1, borrowed)).resolves.toMatchObject(nothing);

          await books("expense", credited, 20_000);
          await expect(repays(1, borrowed)).resolves.toMatchObject({
            refusals: [{ reason, amount: 0 }],
          });
        }),
    );

    it.each([
      "accumulated_depreciation",
      "property_and_equipment",
      "other_asset",
    ])(
      "lets no write-down of 300.00 on %s, in a Fund that doesn't hold it, free the donors' cash",
      (asset) =>
        inTx(db, async () => {
          const { books, lends, ...fund } = await school(50_000, 50_000);
          await lends(50_000);
          await books("expense", asset, 30_000);

          await expect(fund.moves(1)).resolves.toMatchObject(nothing);
          await expect(fund.wouldLend(50_000)).resolves.toMatchObject({
            ...allowed,
            restricted_amount: 50_000,
          });
        }),
    );

    it("lets a deposit of 300.00 that the Fund owes stand for its own money that it lent, as a gift without terms does", () =>
      inTx(db, async () => {
        const { books, lends, ...fund } = await school(20_000, 50_000);
        await lends(50_000);
        await expect(fund.moves(1)).resolves.toMatchObject(nothing);

        await books("bank", "other_liability", 30_000);
        await expect(fund.moves(1)).resolves.toMatchObject(nothing);
        await expect(fund.wouldLend(50_000)).resolves.toMatchObject({
          ...allowed,
          restricted_amount: 50_000,
        });

        await books("bank", "other_liability", 10_000);
        await expect(fund.moves(10_000)).resolves.toMatchObject(allowed);
        await expect(fund.moves(10_001)).resolves.toMatchObject(upTo(10_000));
      }));
  },
);
