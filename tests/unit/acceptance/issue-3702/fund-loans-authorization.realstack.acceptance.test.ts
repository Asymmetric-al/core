import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  line,
  posted,
  previewed,
  reversing,
} from "./accounting-entries-harness";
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
import { sqlOf } from "./posted-gifts-harness";
import { behindTheGuards, faultsIn } from "./restore-check-harness";

async function allChecked(db: Client) {
  await role(db, null);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");
}

const short = (amount: number) => ({
  refusals: [{ reason: "fund_money_restricted", amount }],
});

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the donor money Finance agreed to lend",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const school = async (opening: "food" | "wells" | "loan" = "food") => {
      const wells = opening === "wells";
      const loan = opening === "loan";
      const { org, fund } = await openingOrg(db);
      const general = await addFund(db, org);
      const relief = await addFund(db, org);
      const terms = { perpetual: false, file_id: await kept(db, org) };
      const food = { purpose: "Food", ...terms };

      await saved(
        db,
        org,
        [
          carried(BANK, general, 100_000),
          carried(NET_ASSETS, general, loan ? -50_000 : -100_000),
          ...(loan
            ? [carried("2500", general, -50_000), carried("1300", fund, 50_000)]
            : []),
          carried(BANK, fund, (loan ? 50_000 : 100_000) + (wells ? 50_000 : 0)),
          carried(NET_ASSETS, fund, -50_000),
          carried(RESTRICTED_NET_ASSETS, fund, -50_000, food),
          ...(wells
            ? [
                carried(RESTRICTED_NET_ASSETS, fund, -50_000, {
                  purpose: "Wells",
                  ...terms,
                }),
              ]
            : []),
          carried(BANK, relief, 100),
          carried(RESTRICTED_NET_ASSETS, relief, -100, food),
        ],
        { attested: true, answers: opensIn(month(-5)) },
      );
      await opened(db, org);
      const bank = await accountFor(db, org, "bank");

      const spend = async (
        cents: number,
        offset = -2,
        debit = "expense",
        credit = "bank",
      ) =>
        await posted(db, org, {
          entry_date: month(offset),
          entry_kind: "ordinary",
          reason: "School costs.",
          reference: null,
          correction: null,
          corrects_entry_id: null,
          lines: [
            line(
              await accountFor(db, org, debit),
              fund,
              "debit",
              cents,
              debit === "expense"
                ? {
                    donor_restriction: "without_donor_restrictions",
                    expense_function: "management",
                    activity_region: "united_states",
                  }
                : {},
            ),
            line(await accountFor(db, org, credit), fund, "credit", cents),
          ],
        });

      const advance = (cents = 50_000, offset = -3) =>
        transferOf({ bank }, free(fund), general, cents, {
          act: "loan",
          entry_date: month(offset),
        });

      const lend = async (approved: number, cents = 50_000, offset = -3) => {
        const request = advance(cents, offset);
        await expect(previewTransfer(db, org, request)).resolves.toMatchObject({
          refusals: [],
          restricted_amount: approved,
        });

        return await moved(db, org, request);
      };

      const cash = async () => {
        await role(db, null);

        const { rows } = await db.query(
          `SELECT sum(coalesce(debit_amount, -credit_amount))::int AS bank
           FROM private.accounting_entry_lines
          WHERE tenant_id = $1 AND fund_id = $2 AND account_role = 'bank'`,
          [org.tenant, fund],
        );

        return readRow(rows[0]).bank;
      };

      return {
        org,
        spend,
        advance,
        lend,
        cash,
        borrow: (cents = 30_000) =>
          moved(
            db,
            org,
            transferOf({ bank }, free(general), fund, cents, {
              act: "loan",
              entry_date: month(-3),
            }),
          ),
        repay: (id: string, cents = 30_000, offset = 0) =>
          transferOf({ bank }, free(fund), general, cents, {
            act: "repayment",
            loan_id: id,
            entry_date: month(offset),
          }),
        recover: (id: string, cents: number, offset = -1) =>
          moved(
            db,
            org,
            transferOf({ bank }, free(general), fund, cents, {
              act: "repayment",
              loan_id: id,
              entry_date: month(offset),
            }),
          ),
        moveFood: (cents: number, offset = 0) =>
          transferOf({ bank }, { fund, key: "opening:5" }, relief, cents, {
            entry_date: month(offset),
          }),
      };
    };

    it.each([
      [
        "rollback_20270357367005_al3702_fund_loans.sql",
        "accounting_fund_loans_exist",
      ],
      [
        "rollback_20270357367006_al3702_loan_authorization.sql",
        "accounting_loan_authorizations_exist",
      ],
    ])("refuses to undo a posted loan with %s", (migration, message) =>
      inTx(db, async () => {
        const { lend } = await school();
        await lend(0);
        await allChecked(db);
        await expect(db.query(sqlOf(migration))).rejects.toMatchObject({
          code: "23514",
          message,
        });
      }),
    );

    it("keeps Wells' 500.00 after rent even without borrowing, including for an earlier transfer", () =>
      inTx(db, async () => {
        const { org, spend, lend, moveFood, cash } = await school("wells");
        await lend(0);
        await spend(30_000);
        const tooMuch = moveFood(20_001, -3);
        await expect(previewTransfer(db, org, tooMuch)).resolves.toMatchObject(
          short(20_000),
        );
        await expect(
          sendTransfer(db, org, await transferring(db, org, moveFood(50_000))),
        ).resolves.toMatchObject({
          outcome: "refused",
          ...short(20_000),
        });
        await moved(db, org, moveFood(20_000));
        await expect(cash()).resolves.toBe(50_000);
        await expect(faultsIn(db, org, 2)).resolves.toEqual([]);
      }));

    it("keeps Food's cash after depreciation of equipment bought with borrowed money", () =>
      inTx(db, async () => {
        const { org, spend, lend, borrow, repay, cash } = await school();
        await lend(0);
        const loan = await borrow();
        await spend(30_000, -2, "property_and_equipment");
        await expect(
          previewTransfer(db, org, repay(loan)),
        ).resolves.toMatchObject(short(0));
        await spend(30_000, -1, "expense", "accumulated_depreciation");
        await expect(
          previewTransfer(db, org, repay(loan)),
        ).resolves.toMatchObject(short(0));
        await expect(cash()).resolves.toBe(50_000);
      }));

    it.each(["opening", "own money"] as const)(
      "refuses repayment after rent without approval to lend donor money (%s)",
      (history) =>
        inTx(db, async () => {
          const { org, spend, lend, borrow, repay, cash } = await school(
            history === "opening" ? "loan" : "food",
          );

          if (history === "own money") {
            await lend(0);
          }

          const loan = await borrow();
          const request = await transferring(db, org, repay(loan));
          await spend(30_000);
          await expect(sendTransfer(db, org, request)).resolves.toMatchObject({
            outcome: "refused",
            refusals: [{ reason: "loan_release_needed", amount: 0 }],
          });
          await expect(cash()).resolves.toBe(50_000);
        }),
    );

    it("allows repayment on the same balances when the later rent was already known at approval", () =>
      inTx(db, async () => {
        const { org, spend, lend, borrow, repay, cash, advance } =
          await school();

        const old = await transferring(db, org, advance());
        await spend(30_000);
        await expect(sendTransfer(db, org, old)).resolves.toMatchObject({
          outcome: "stale",
        });
        await lend(30_000);
        const loan = await borrow();
        await moved(db, org, repay(loan));
        await expect(cash()).resolves.toBe(20_000);
        await expect(faultsIn(db, org, 2)).resolves.toEqual([]);
      }));

    it("cannot re-lend Food by undoing the return of the school's own money after it was spent", () =>
      inTx(db, async () => {
        const { org, lend, spend, recover } = await school();
        const returned = await recover(await lend(0), 30_000);
        await spend(30_000, 0);
        await expect(
          previewed(db, org, reversing(returned, { entry_date: month(-1) })),
        ).resolves.toMatchObject(short(0));
      }));

    it("returns the donor part first on each advance, even with both advances on the same day", () =>
      inTx(db, async () => {
        const { org, lend, spend, recover, moveFood } = await school("wells");
        const own = await lend(0);
        const restricted = await lend(30_000, 30_000);
        await spend(30_000);
        await recover(own, 15_000);
        await recover(restricted, 10_000);

        await expect(
          previewTransfer(db, org, moveFood(35_001)),
        ).resolves.toMatchObject(short(35_000));
        await recover(restricted, 20_000, 0);
        await expect(
          previewTransfer(db, org, moveFood(35_001)),
        ).resolves.toMatchObject(short(35_000));
        await moved(db, org, moveFood(35_000));
      }));

    it("counts later rent and repayments when undoing an earlier payment on a mixed loan", () =>
      inTx(db, async () => {
        const { org, lend, spend, recover, moveFood, cash } =
          await school("wells");

        await spend(30_000, -4);
        const loan = await lend(30_000);
        const large = await recover(loan, 40_000, -2);
        const rent = await spend(20_000, -1);
        await expect(
          previewTransfer(db, org, moveFood(40_001)),
        ).resolves.toMatchObject(short(40_000));
        await recover(loan, 10_000);
        const undo = reversing(large, { entry_date: month(-2) });
        await expect(previewed(db, org, undo)).resolves.toMatchObject(
          short(20_000),
        );
        await posted(db, org, reversing(rent, { entry_date: month(-1) }));
        await posted(db, org, undo);
        await spend(20_000, 0);

        await expect(
          previewTransfer(db, org, moveFood(30_001, -1)),
        ).resolves.toMatchObject(short(30_000));
        await moved(db, org, moveFood(30_000, -1));
        await expect(cash()).resolves.toBe(30_000);
        await expect(faultsIn(db, org, 2)).resolves.toEqual([]);
      }));

    it("seals the zero approval, keeps it on replay, and detects a changed amount after restore", () =>
      inTx(db, async () => {
        const { org, spend, advance } = await school();
        const args = await transferring(db, org, advance());
        const result = await sendTransfer(db, org, args);
        const loan = readText(result.entry_id);
        await allChecked(db);
        await spend(30_000);
        await expect(sendTransfer(db, org, args)).resolves.toMatchObject({
          outcome: "exact_replay",
          entry_id: loan,
        });
        await allChecked(db);

        const { rows } = await db.query(
          "SELECT content::jsonb AS evidence FROM private.accounting_entries WHERE tenant_id = $1 AND id = $2",
          [org.tenant, loan],
        );

        expect(readRow(rows[0]).evidence).toMatchObject({
          restricted_amount: 0,
          loan_id: loan,
        });

        const changed =
          "UPDATE private.accounting_fund_loans SET approved_restricted_amount = 30000 WHERE tenant_id = $1 AND id = $2";

        await expect(
          attempt(db, changed, [org.tenant, loan]),
        ).resolves.toMatchObject({
          ok: false,
          message: "posted_fact_immutable",
        });
        await behindTheGuards(db, ["private.accounting_fund_loans"], changed, [
          org.tenant,
          loan,
        ]);
        await expect(faultsIn(db, org, 2)).resolves.toContainEqual(
          expect.objectContaining({ fault: "text_changed", entry_id: loan }),
        );
      }));
  },
);
