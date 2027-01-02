import { lostPosting } from "./lost-posting-harness";
import { workerFund } from "./openings-harness";
import { accountFor, change, changing } from "./chart-of-accounts-harness";
import { randomUUID } from "node:crypto";
import { dayIn } from "../issue-1091/refunds-harness";
import { financialPosition } from "../../../../packages/api/src/admin/accounting/reports-figures";
import { reportOf } from "./accounting-reports-harness";
import { behindTheGuards, faultsIn, lostEntry } from "./restore-check-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import { confirmNativePolicy } from "./native-books-harness";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  asCaller,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  entryOf,
  line,
  posted,
  previewed,
  readEntry,
  reversing,
  plant,
  stored,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import {
  askTransfers,
  free,
  moved,
  previewTransfer,
  sendTransfer,
  transferOf,
  transferring,
} from "./fund-transfers-harness";
import {
  centsHeld,
  mayOnlyLook,
  releasedFrom,
  restrictionBooks,
  spent,
  withoutFinanceAuthority,
} from "./restrictions-harness";

describe.skipIf(!ADMIN_URL)("AL-3702: loans between Funds", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("lends 500.00 once, takes back 200.00 then 300.00 and refuses one cent too much on any day", () =>
    inTx(db, async () => {
      const books = await restrictionBooks(db);
      const { org, general, relief } = books;

      const request = transferOf(books, free(general), relief, 50_000, {
        act: "loan",
        entry_date: month(-3),
        due_on: month(-1),
      });

      const args = await transferring(db, org, request);
      const first = await sendTransfer(db, org, args);
      expect(first).toMatchObject({ outcome: "applied" });
      const id = readText(first.entry_id);
      await expect(sendTransfer(db, org, args)).resolves.toMatchObject({
        outcome: "exact_replay",
        entry_id: id,
      });
      await expect(readEntry(db, org, id)).resolves.toMatchObject({
        origin: "fund_transfer",
        amount: 50_000,
        loan_id: id,
        lines: [
          {
            fund_id: general,
            account_role: "due_from_other_funds",
            debit_amount: 50_000,
          },
          { fund_id: general, account_role: "bank", credit_amount: 50_000 },
          { fund_id: relief, account_role: "bank", debit_amount: 50_000 },
          {
            fund_id: relief,
            account_role: "due_to_other_funds",
            credit_amount: 50_000,
          },
        ],
      });

      const repay = (amount: number, offset: number) =>
        transferOf(books, free(relief), general, amount, {
          act: "repayment",
          loan_id: id,
          entry_date: month(offset),
        });

      await expect(
        previewTransfer(db, org, repay(1, -4)),
      ).resolves.toMatchObject({
        refusals: [{ reason: "loan_before_start" }],
      });
      const part = await moved(db, org, repay(20_000, -1));
      await expect(readEntry(db, org, part)).resolves.toMatchObject({
        loan_id: id,
        amount: 20_000,
        lines: [
          {
            fund_id: relief,
            account_role: "due_to_other_funds",
            debit_amount: 20_000,
          },
          { fund_id: relief, account_role: "bank", credit_amount: 20_000 },
          { fund_id: general, account_role: "bank", debit_amount: 20_000 },
          {
            fund_id: general,
            account_role: "due_from_other_funds",
            credit_amount: 20_000,
          },
        ],
      });
      await expect(
        previewTransfer(db, org, repay(30_001, -2)),
      ).resolves.toMatchObject({
        refusals: [{ reason: "loan_too_much", amount: 30_000 }],
      });
      await moved(db, org, repay(30_000, 0));
      await expect(
        previewTransfer(db, org, repay(1, 0)),
      ).resolves.toMatchObject({
        refusals: [{ reason: "loan_too_much", amount: 0 }],
      });
    }));

  it.each([
    ["none_allowed", "loans_not_allowed"],
    ["not_decided", "loans_not_decided"],
  ])(
    "checks %s again after preview and keeps repayment possible",
    (rule, reason) =>
      inTx(db, async () => {
        const books = await restrictionBooks(db);
        const { org, general, relief } = books;

        const loan = transferOf(books, free(general), relief, 5000, {
          act: "loan",
        });

        const id = await moved(db, org, loan);
        const args = await transferring(db, org, loan);
        await confirmNativePolicy(db, org, { loans_between_funds: rule });
        await expect(sendTransfer(db, org, args)).resolves.toMatchObject({
          outcome: "refused",
          reason,
        });
        await expect(previewTransfer(db, org, loan)).resolves.toMatchObject({
          refusals: [{ reason }],
        });
        await moved(
          db,
          org,
          transferOf(books, free(relief), general, 5000, {
            act: "repayment",
            loan_id: id,
          }),
        );
      }),
  );

  it("refuses old previews after a loan and its repayment were both reversed", () =>
    inTx(db, async () => {
      const books = await restrictionBooks(db);
      const { org, general, relief } = books;

      const loan = transferOf(books, free(general), relief, 50_000, {
        act: "loan",
        entry_date: month(-3),
        due_on: month(-2),
      });

      const oldLoan = await transferring(db, org, loan);
      const id = await moved(db, org, loan);

      const pay = transferOf(books, free(relief), general, 20_000, {
        act: "repayment",
        loan_id: id,
        entry_date: month(-1),
      });

      const oldPay = await transferring(db, org, pay);
      const repayment = await moved(db, org, pay);
      await posted(db, org, reversing(repayment, { entry_date: month(0) }));
      await expect(sendTransfer(db, org, oldPay)).resolves.toMatchObject({
        outcome: "stale",
      });
      await posted(db, org, reversing(id, { entry_date: month(0) }));
      await expect(sendTransfer(db, org, oldLoan)).resolves.toMatchObject({
        outcome: "stale",
      });
      await moved(db, org, loan);
    }));

  it("keeps one loan and one repayment through lost answers and two changes of bank name", () =>
    inTx(db, async () => {
      const books = await restrictionBooks(db);
      const { org, general, relief } = books;

      const retry = async (
        request: ReturnType<typeof transferOf>,
        name: string,
      ) => {
        const command = await transferring(db, org, request);
        const lost = lostPosting(command);
        const first = await sendTransfer(db, org, lost.first);
        expect(first).toMatchObject({ outcome: "applied" });
        const once = await stored(db, org);
        const bank = await accountFor(db, org, "bank");
        await expect(
          change(db, org, changing(org, bank, { p_name: name })),
        ).resolves.toMatchObject({ outcome: "applied" });
        const newer = await transferring(db, org, request);
        expect(newer.p_preview_sha256).not.toEqual(command.p_preview_sha256);
        await expect(
          sendTransfer(db, org, lost.retry(newer)),
        ).resolves.toMatchObject({ ...first, outcome: "exact_replay" });
        await expect(stored(db, org)).resolves.toEqual(once);

        return readText(first.entry_id);
      };

      const id = await retry(
        transferOf(books, free(general), relief, 50_000, {
          act: "loan",
          entry_date: month(-3),
          due_on: month(-1),
        }),
        "First bank",
      );

      await retry(
        transferOf(books, free(relief), general, 10_000, {
          act: "repayment",
          loan_id: id,
          entry_date: month(-2),
        }),
        "Second bank",
      );
    }));

  it("needs another preview when the pay back day changes", () =>
    inTx(db, async () => {
      const books = await restrictionBooks(db);
      const { org, general, relief } = books;

      const loan = transferOf(books, free(general), relief, 5000, {
        act: "loan",
        due_on: month(1),
      });

      const args = await transferring(db, org, loan);
      await expect(
        sendTransfer(db, org, {
          ...args,
          p_transfer: { ...loan, due_on: month(2) },
        }),
      ).resolves.toMatchObject({ outcome: "stale" });
    }));

  it("requires fresh proof and both rights only to lend", () =>
    inTx(db, async () => {
      const books = await restrictionBooks(db);
      const { org, general, relief } = books;

      const loan = transferOf(books, free(general), relief, 5000, {
        act: "loan",
      });

      const args = await transferring(db, org, loan);
      await expect(
        askTransfers(db, org.finance, "post_fund_transfer", args, "old"),
      ).resolves.toMatchObject({
        error: { code: "42501", hint: "FRESH_PROOF_REQUIRED" },
      });
      const id = await moved(db, org, loan);
      await withoutFinanceAuthority(db);
      await expect(sendTransfer(db, org, args)).resolves.toMatchObject({
        outcome: "refused",
        reason: "loan_needs_decider",
      });

      const back = await transferring(
        db,
        org,
        transferOf(books, free(relief), general, 5000, {
          act: "repayment",
          loan_id: id,
        }),
      );

      await expect(
        askTransfers(db, org.finance, "post_fund_transfer", back, "missing"),
      ).resolves.toMatchObject({ data: { outcome: "applied" } });
      await mayOnlyLook(db);
      await expect(
        askTransfers(db, org.finance, "post_fund_transfer", back),
      ).resolves.toMatchObject({ error: { code: "42501" } });
    }));

  it("does not lend a cent of money held for others", () =>
    inTx(db, async () => {
      const books = await restrictionBooks(db);
      const { org, general, relief, bank } = books;
      const held = await accountFor(db, org, "agent_gift_liability");

      const owed = await plant(db, org, {
        preparation: 2,
        origin: "source_fact",
        kind: "release",
        date: month(-1),
        lines: [
          { account: bank, fund: general, debit: 7000 },
          { account: held, fund: general, credit: 7000 },
        ],
      });

      expect(owed.ok, owed.message).toBe(true);

      const loan = transferOf(books, free(general), relief, 1_000_000, {
        act: "loan",
      });

      await expect(previewTransfer(db, org, loan)).resolves.toMatchObject({
        refusals: [],
      });
      await expect(
        previewTransfer(db, org, { ...loan, amount: 1_000_001 }),
      ).resolves.toMatchObject({
        refusals: [
          {
            reason: "fund_money_restricted",
            amount: 1_000_000,
            fund_id: general,
          },
        ],
      });
    }));

  it("keeps donor terms in place, reserves debt and shows what a lender would lend from a restriction", () =>
    inTx(db, async () => {
      const books = await restrictionBooks(db);
      const { org, relief, general, food } = books;

      const loan = transferOf(books, free(relief), general, 50_000, {
        act: "loan",
      });

      await expect(previewTransfer(db, org, loan)).resolves.toMatchObject({
        restricted_amount: 50_000,
        refusals: [],
      });
      await moved(db, org, loan);
      await expect(centsHeld(db, org, food)).resolves.toBe(60_050);
      await expect(
        previewTransfer(db, org, { ...loan, amount: 10_051 }),
      ).resolves.toMatchObject({
        refusals: [{ reason: "fund_share_short", amount: 10_050 }],
      });
      const next = transferOf(books, free(general), relief, 1_000_001);

      for (const request of [next, { ...next, act: "loan" }]) {
        await expect(previewTransfer(db, org, request)).resolves.toMatchObject({
          refusals: [{ reason: "fund_money_restricted", amount: 1_000_000 }],
        });
      }
    }));

  it("pays 200.00 on June 22 once that day’s release records what Relief already spent", () =>
    inTx(db, async () => {
      const lastJune = (Number(month(0).slice(5, 7)) + 6) % 12 || 12;

      const books = await restrictionBooks(
        db,
        { earlier_expense: "can_release" },
        lastJune + 1,
      );

      const { org, relief, general, food } = books;
      const day = dayIn(-lastJune, 22);

      const id = await moved(
        db,
        org,
        transferOf(books, free(general), relief, 50_000, {
          act: "loan",
          entry_date: dayIn(-lastJune, 1),
        }),
      );

      const cost = await spent(db, books, relief, 45_000, dayIn(-lastJune, 10));

      const back = transferOf(books, free(relief), general, 20_000, {
        act: "repayment",
        loan_id: id,
        entry_date: day,
      });

      await expect(previewTransfer(db, org, back)).resolves.toMatchObject({
        refusals: [
          { reason: "loan_release_needed", amount: 5000, fund_id: relief },
        ],
      });
      await releasedFrom(db, org, food, [{ entry: cost, cents: 45_000 }], {
        entry_date: day,
      });
      const repayment = await moved(db, org, back);
      await expect(readEntry(db, org, repayment)).resolves.toMatchObject({
        entry_date: day,
        amount: 20_000,
        loan_id: id,
      });
    }));

  it("names the missing release and ignores debt only when repaying, including after a partial repayment", () =>
    inTx(db, async () => {
      const books = await restrictionBooks(db, {
        earlier_expense: "can_release",
      });

      const { org, relief, general, food } = books;

      const id = await moved(
        db,
        org,
        transferOf(books, free(general), relief, 50_000, {
          act: "loan",
          entry_date: month(-2),
        }),
      );

      const cost = await spent(db, books, relief, 20_000);

      const back = transferOf(books, free(relief), general, 50_000, {
        act: "repayment",
        loan_id: id,
      });

      await expect(previewTransfer(db, org, back)).resolves.toMatchObject({
        refusals: [
          { reason: "loan_release_needed", amount: 30_000, fund_id: relief },
        ],
      });
      await releasedFrom(db, org, food, [{ entry: cost, cents: 20_000 }]);
      const gift = transferOf(books, free(relief), general, 1);
      await expect(previewTransfer(db, org, gift)).resolves.toMatchObject({
        refusals: [{ reason: "fund_money_restricted", amount: 0 }],
      });
      await moved(db, org, { ...back, amount: 20_000 });
      await expect(previewTransfer(db, org, gift)).resolves.toMatchObject({
        refusals: [{ reason: "fund_money_restricted", amount: 0 }],
      });
      await moved(db, org, { ...back, amount: 30_000 });
      await moved(db, org, transferOf(books, free(general), relief, 1));
      await moved(db, org, gift);
    }));

  it("cancels both sides in the monthly and annual totals, keeps them in each Fund, and undoes in order", () =>
    inTx(db, async () => {
      const books = await restrictionBooks(db, {}, 11);
      const { org, general, relief } = books;

      const list = async () => {
        const result = await asCaller(
          db,
          org.finance,
          "select public.read_fund_loans($1,$2) as r",
          [org.tenant, org.entity],
        );

        if (!result.ok) {
          throw new Error(result.message);
        }

        return readRow(result.rows[0]?.r);
      };

      const id = await moved(
        db,
        org,
        transferOf(books, free(general), relief, 50_000, {
          act: "loan",
          entry_date: month(-3),
          due_on: month(-2),
        }),
      );

      const repay = await moved(
        db,
        org,
        transferOf(books, free(relief), general, 20_000, {
          act: "repayment",
          loan_id: id,
          entry_date: month(-1),
        }),
      );

      await expect(list()).resolves.toMatchObject({
        loans: [
          {
            loan_id: id,
            lent: 50_000,
            paid: 20_000,
            open: 30_000,
            due_on: month(-2),
            late: true,
            entry_ids: [id, repay],
          },
        ],
      });

      for (const firstMonth of [month(0), month(-11)]) {
        const report = await reportOf(db, org, {
          firstMonth,
          lastMonth: month(0),
        });

        const all = financialPosition(report);
        expect(all.assets.cents).toBe(1_060_050);
        expect(all.liabilitiesTotal.cents).toBe(0);
        expect(all.loans).toHaveLength(2);
        expect(financialPosition(report, general).assets.cents).toBe(1_000_000);
        expect(financialPosition(report, relief).liabilitiesTotal.cents).toBe(
          30_000,
        );
      }

      const undo = (entry: string) =>
        reversing(entry, { entry_date: month(0) });

      await expect(previewed(db, org, undo(id))).resolves.toMatchObject({
        refusals: [{ reason: "loan_already_repaid" }],
      });
      const reversed = await posted(db, org, undo(repay));
      await expect(list()).resolves.toMatchObject({
        loans: [{ paid: 0, open: 50_000, entry_ids: [id, repay, reversed] }],
      });
      await expect(previewed(db, org, undo(reversed))).resolves.toMatchObject({
        refusals: [{ reason: "loan_already_undone" }],
      });
      await posted(db, org, undo(id));
      await expect(list()).resolves.toMatchObject({ loans: [] });
      await expect(readEntry(db, org, id)).resolves.toMatchObject({
        loan_id: id,
        amount: 50_000,
      });
    }));

  it("accepts only the named pair and still allows repayment when either Fund has closed", () =>
    inTx(db, async () => {
      const books = await restrictionBooks(db);
      const { org, general, relief } = books;

      const request = transferOf(books, free(general), relief, 400, {
        act: "loan",
      });

      const id = await moved(db, org, request);

      const back = transferOf(books, free(relief), general, 400, {
        act: "repayment",
        loan_id: id,
      });

      for (const other of [
        { ...back, loan_id: randomUUID() },
        { ...request, act: "repayment", loan_id: id },
      ]) {
        await expect(previewTransfer(db, org, other)).resolves.toMatchObject({
          refusals: [{ reason: "loan_unknown" }],
        });
      }

      await role(db, null);
      await db.query(
        "update public.funds set is_active=false where id in ($1,$2)",
        [general, relief],
      );
      await expect(previewTransfer(db, org, request)).resolves.toMatchObject({
        refusals: [{ reason: "loan_fund_closed" }],
      });
      await moved(db, org, back);
    }));

  it("lends from the Fund for card fees, and to it, as with any other", () =>
    inTx(db, async () => {
      const { general, org, bank } = await restrictionBooks(db);
      await role(db, null);
      const fees = randomUUID();
      await db.query(
        `INSERT INTO public.funds (id,tenant_id,legal_entity_id,name,currency,fund_kind,system_purpose)
          VALUES ($1,$2,$3,'Fees','usd','system','fee_cover')`,
        [fees, org.tenant, org.entity],
      );
      const income = await accountFor(db, org, "other_income");

      await posted(
        db,
        org,
        entryOf(
          { bank, expense: income, general: fees },
          {
            entry_date: month(-2),
            lines: [
              line(bank, fees, "debit", 12_345),
              line(income, fees, "credit", 12_345, {
                donor_restriction: "without_donor_restrictions",
              }),
            ],
          },
        ),
      );

      const lent = await moved(
        db,
        org,
        transferOf({ bank }, free(fees), general, 12_000, { act: "loan" }),
      );

      await moved(
        db,
        org,
        transferOf({ bank }, free(general), fees, 12_000, {
          act: "repayment",
          loan_id: lent,
        }),
      );
      await moved(
        db,
        org,
        transferOf({ bank }, free(general), fees, 5000, { act: "loan" }),
      );
      await role(db, null);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");

      const { rows } = await db.query(
        `SELECT sum(coalesce(debit_amount, -credit_amount))::int AS held
           FROM private.accounting_entry_lines WHERE fund_id = $1 AND account_id = $2`,
        [fees, bank.id],
      );

      expect(rows).toStrictEqual([{ held: 17_345 }]);
      await expect(faultsIn(db, org, 2)).resolves.toEqual([]);
    }));

  it("gives only fund_unknown on either side for a missing, foreign or closed missionary Fund", () =>
    inTx(db, async () => {
      const { general, org, bank } = await restrictionBooks(db);
      const foreign = await restrictionBooks(db);
      const missionaryFund = await workerFund(db, org);
      await role(db, null);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query("UPDATE public.funds SET is_active=false WHERE id=$1", [
        missionaryFund,
      ]);
      await db.query("SET LOCAL session_replication_role = origin");

      for (const fund of [randomUUID(), foreign.general, missionaryFund]) {
        for (const [from, to] of [
          [fund, general],
          [general, fund],
        ] as const) {
          const req = transferOf({ bank }, free(from), to, 50_000, {
            act: "loan",
          });

          const result = await previewTransfer(db, org, req);
          expect.soft(result.refusals).toEqual([{ reason: "fund_unknown" }]);
          expect.soft(result).not.toHaveProperty("restricted_amount");
          expect.soft(result.amount).toBeNull();
        }
      }
    }));

  it.each([
    { loan_id: "not-a-uuid" },
    { due_on: "tomorrow" },
    { due_on: "2026-02-31" },
  ])("returns accounting_entry_invalid for a malformed loan field %j", (bad) =>
    inTx(db, async () => {
      const books = await restrictionBooks(db);
      const { org, general, bank } = books;
      const expense = await accountFor(db, org, "expense");

      const res = await asCaller(
        db,
        org.finance,
        "select public.preview_accounting_entry($1,$2,$3::jsonb) as r",
        [
          org.tenant,
          org.entity,
          JSON.stringify({
            entry_date: month(-1),
            entry_kind: "ordinary",
            reason: "Test",
            ...bad,
            lines: [
              line(expense, general, "debit", 100, {
                donor_restriction: "without_donor_restrictions",
                expense_function: "management",
                activity_region: "united_states",
              }),
              line(bank, general, "credit", 100),
            ],
          }),
        ],
      );

      expect(res.ok).toBe(false);
      expect(res).toMatchObject({
        code: "22023",
        message: "accounting_entry_invalid",
      });
    }),
  );

  it.each(["advance", "opening", "worker"])(
    "rejects a planted %s record at commit and on restore",
    (kind) =>
      inTx(db, async () => {
        const { org, general, relief } = await restrictionBooks(db);
        const lender = kind === "worker" ? await workerFund(db, org) : general;
        await role(db, null);
        const id = randomUUID();
        await db.query("SET CONSTRAINTS ALL DEFERRED");
        await db.query(
          `INSERT INTO private.accounting_fund_loans
        (tenant_id,legal_entity_id,native_preparation,id,lender_id,borrower_id,opening_amount,reason,authorized_by,authorized_by_assignment_id,authorized_at,command_id)
        VALUES ($1,$2,2,$3,$4,$5,$6,'No supporting entry',$7,$8,now(),$9)`,
          [
            org.tenant,
            org.entity,
            id,
            lender,
            relief,
            kind === "advance" ? null : 999_999,
            org.finance.user,
            org.finance.assignment,
            randomUUID(),
          ],
        );
        await expect
          .soft(faultsIn(db, org, 2))
          .resolves.toContainEqual({ fault: "source_differs", entry_id: id });
        await expect(
          attempt(db, "SET CONSTRAINTS ALL IMMEDIATE"),
        ).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: "accounting_fund_loan_invalid",
        });
      }),
  );

  it.each(["due_from_other_funds", "due_to_other_funds"] as const)(
    "flags a restored transfer with %s in place of the receiving bank",
    (kind) =>
      inTx(db, async () => {
        const books = await restrictionBooks(db);
        const { org, general, relief } = books;
        const account = await accountFor(db, org, kind);

        const id = await moved(
          db,
          org,
          transferOf(books, free(general), relief, 5000),
        );

        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await expect(faultsIn(db, org, 2)).resolves.toEqual([]);
        await behindTheGuards(
          db,
          ["private.accounting_entry_lines"],
          "UPDATE private.accounting_entry_lines SET account_id=$2,account_role=$3 WHERE entry_id=$1 AND account_role='bank' AND debit_amount IS NOT NULL",
          [id, account.id, kind],
        );
        await expect(faultsIn(db, org, 2)).resolves.toContainEqual(
          expect.objectContaining({ fault: "source_differs", entry_id: id }),
        );
      }),
  );

  it.each([
    ["600.00 paid back on a loan of 500.00", {}, 6],
    ["a repayment dated before the loan", { entry_date: month(-3) }, 1],
  ] as const)("reports the loan after restoring %s", (_name, header, scale) =>
    inTx(db, async () => {
      const { org, general, relief, bank } = await restrictionBooks(db);

      const loan = await moved(
        db,
        org,
        transferOf({ bank }, free(general), relief, 50_000, {
          act: "loan",
          entry_date: month(-2),
        }),
      );

      const paid = await moved(
        db,
        org,
        transferOf({ bank }, free(relief), general, 10_000, {
          act: "repayment",
          loan_id: loan,
          entry_date: month(-1),
        }),
      );

      await role(db, null);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await db.query("SET CONSTRAINTS ALL DEFERRED");
      await expect(faultsIn(db, org, 2)).resolves.toEqual([]);
      await role(db, null);
      const id = randomUUID();
      await db.query(
        `WITH m AS (SELECT n FROM private.accounting_entries e
           CROSS JOIN LATERAL jsonb_populate_record(e, jsonb_build_object('id',$2::text,'command_id',gen_random_uuid(),'content_seal',gen_random_uuid(),'amount',(e.amount*$4::numeric)::bigint)||$3::jsonb) n WHERE e.id=$1),
         k AS (SELECT private.native_entry_content(m.n,(SELECT jsonb_agg(to_jsonb(l)||jsonb_build_object('debit_amount',l.debit_amount*$4::numeric,'credit_amount',l.credit_amount*$4::numeric) ORDER BY l.ordinal) FROM private.accounting_entry_lines l WHERE l.entry_id=$1)) c, m.n FROM m)
         INSERT INTO private.accounting_entries SELECT (jsonb_populate_record(k.n, jsonb_build_object('content',k.c,'content_sha256',encode(sha256(convert_to(k.c,'UTF8')),'hex')))).* FROM k`,
        [paid, id, JSON.stringify(header), scale],
      );
      await db.query(
        `INSERT INTO private.accounting_entry_lines SELECT (jsonb_populate_record(l, to_jsonb(l)||jsonb_build_object('entry_id',$2::text,'debit_amount',(l.debit_amount*$3::numeric)::bigint,'credit_amount',(l.credit_amount*$3::numeric)::bigint))).* FROM private.accounting_entry_lines l WHERE l.entry_id=$1`,
        [paid, id, scale],
      );
      await db.query(
        `INSERT INTO public.audit_logs (tenant_id,user_id,action,resource_type,resource_id,details)
         SELECT tenant_id,posted_by,'accounting_entry_posted','accounting_entry',id::text,jsonb_build_object('legal_entity_id',legal_entity_id,'native_preparation',native_preparation,'origin',origin,'entry_date',entry_date,'amount',amount/2,'content_sha256',content_sha256,'command_id',command_id) FROM private.accounting_entries WHERE id=$1`,
        [id],
      );
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await expect(faultsIn(db, org, 2)).resolves.toEqual([
        { fault: "source_differs", entry_id: loan },
      ]);
    }),
  );

  it("flags a restored advance whose lender can no longer take entries", () =>
    inTx(db, async () => {
      const books = await restrictionBooks(db);
      const { org, general, relief } = books;

      const id = await moved(
        db,
        org,
        transferOf(books, free(general), relief, 5000, { act: "loan" }),
      );

      await role(db, null);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await expect(faultsIn(db, org, 2)).resolves.toEqual([]);
      await behindTheGuards(
        db,
        ["public.funds"],
        "UPDATE public.funds SET fund_kind='missionary', missionary_id=gen_random_uuid(), shortcut_rank=NULL WHERE id=$1",
        [general],
      );
      await expect(faultsIn(db, org, 2)).resolves.toContainEqual(
        expect.objectContaining({ fault: "source_differs", entry_id: id }),
      );
    }));

  it.each(["record", "entry", "side"])(
    "a restored loan cannot lose its %s",
    (missing) =>
      inTx(db, async () => {
        const books = await restrictionBooks(db);
        const { org, general, relief } = books;

        const id = await moved(
          db,
          org,
          transferOf(books, free(general), relief, 1000, { act: "loan" }),
        );

        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await expect(faultsIn(db, org, 2)).resolves.toEqual([]);

        if (missing === "entry") {
          await lostEntry(db, id);
        } else if (missing === "record") {
          await behindTheGuards(
            db,
            ["private.accounting_fund_loans"],
            "delete from private.accounting_fund_loans where id=$1",
            [id],
          );
        } else {
          await behindTheGuards(
            db,
            ["private.accounting_entry_lines"],
            "update private.accounting_entry_lines set debit_amount=999 where entry_id=$1 and ordinal=1",
            [id],
          );
        }

        await expect(faultsIn(db, org, 2)).resolves.toContainEqual(
          expect.objectContaining({ fault: "source_differs", entry_id: id }),
        );
      }),
  );
});
