import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import { addAccount, bankRow } from "../issue-1086/bank-evidence-harness";
import { dayIn } from "../issue-1091/refunds-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import {
  applied,
  bankId,
  begun,
  imported,
  lastDay,
  linking,
  match,
  settle,
  together,
} from "./bank-reconciliation-harness";
import { accountFor } from "./chart-of-accounts-harness";
import {
  ARRIVED,
  LEFT,
  atTheBank,
  atTheEndOf,
  bookedMovements,
  link,
  linkedChecking,
  money,
  onePayout,
  payoutBooks,
  payoutReview,
  releasePayouts,
  stepsIn,
} from "./payouts-harness";

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: the bank account and the day of a payout's arrival",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    beforeEach(async () => {
      await db.query("BEGIN");
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    it("books a payout when it left, and its arrival once a person has said which bank account it goes to", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;
      const { paid } = await onePayout(db, books);
      await bookedMovements(db, org);

      const arrivalWaitsFor = async (reason: string) => {
        const [last] = stepsIn(await payoutReview(db, org)).slice(-1);
        expect(last).toStrictEqual([
          paid.id,
          "payout_arrived",
          "waits",
          reason,
          9700,
          null,
        ]);
      };

      await arrivalWaitsFor("destination_not_linked");
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        { "Clean water": 6000, [own]: 3700 },
        {},
      ]);
      await arrivalWaitsFor("destination_not_linked");

      const bank = await addAccount(db, org, { p_label: "Checking" });
      await expect(link(db, org, bank)).resolves.toMatchObject({
        outcome: "applied",
      });
      await arrivalWaitsFor("bank_not_in_books");

      const ledger = await accountFor(db, org, "bank");
      await applied(db, org, "link_bank_ledger", linking(org, bank, ledger.id));
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 6000, [own]: 3700 },
      ]);
    });

    it("says that the provider named no destination", async () => {
      const books = await payoutBooks(db);
      await onePayout(db, books, { destination: null });
      await bookedMovements(db, books.org);

      expect(
        stepsIn(await payoutReview(db, books.org)).map((step) => step[3]),
      ).toStrictEqual([null, "destination_missing"]);
    });

    it("matches the bank's one line to the lines of every Fund", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { bank, ledger } = await atTheBank(db, books);
      await imported(db, { org, bank }, [
        bankRow(ARRIVED, 9700, "PAYMENT PROVIDER TRANSFER"),
      ]);

      const work = await begun(db, org, bank, {
        end_date: lastDay(-1),
        closing_balance: 9700,
      });

      const { rows } = await db.query(
        `SELECT l.entry_id, l.ordinal::int AS ordinal
           FROM private.accounting_entry_lines AS l
          WHERE l.tenant_id = $1 AND l.account_id = $2 ORDER BY l.ordinal`,
        [org.tenant, ledger],
      );

      const lines = readRows(rows).map(({ entry_id, ordinal }) => ({
        entry: readText(entry_id),
        ordinal: Number(ordinal),
      }));

      expect(lines).toHaveLength(2);

      const seen = await bankId(db, org, work, "PAYMENT PROVIDER TRANSFER");
      await expect(
        match(db, org, work, [together([seen], lines)]),
      ).resolves.toMatchObject({ outcome: "applied" });
      await expect(settle(db, org, work, "finish")).resolves.toMatchObject({
        outcome: "applied",
      });
    });

    it("lets an arrival wait while the balance of its day is reconciled", async () => {
      const books = await payoutBooks(db);
      const { org } = books;
      const { paid } = await onePayout(db, books);
      const { bank } = await linkedChecking(db, org);
      await bookedMovements(db, org);

      const work = await begun(db, org, bank, {
        end_date: lastDay(-1),
        closing_balance: 0,
      });

      await expect(settle(db, org, work, "finish")).resolves.toMatchObject({
        outcome: "applied",
      });

      const review = await payoutReview(db, org);
      expect(stepsIn(review)).toStrictEqual([
        [paid.id, "payout_left", "in", null, 9700, LEFT],
        [
          paid.id,
          "payout_arrived",
          "waits",
          "bank_balance_reconciled",
          9700,
          null,
        ],
      ]);
      expect(review).toMatchObject({
        payouts: [
          { reconciled_until: null },
          { reconciled_until: lastDay(-1) },
        ],
      });

      await expect(settle(db, org, work, "reopen")).resolves.toMatchObject({
        outcome: "applied",
      });
      expect(
        stepsIn(await payoutReview(db, org)).map((step) => step[2]),
      ).toStrictEqual(["in", "in"]);
    });

    it("books a payout of a closed month on the day that the rules give", async () => {
      const books = await payoutBooks(db);
      const { org, own } = books;

      const { paid } = await onePayout(db, books, {}, [
        dayIn(-2, 10),
        dayIn(-2, 14),
        dayIn(-2, 16),
      ]);

      await linkedChecking(db, org);
      await bookedMovements(db, org, month(-2));
      await softClose(db, org, month(-3), month(-2));
      await hardClose(db, org, month(-3), month(-2));

      const review = await payoutReview(db, org);
      expect(review).toMatchObject({
        month_start: month(-2),
        period_start: month(-1),
        decision: { state: "ready", treatment: "first_open_month" },
      });
      expect(stepsIn(review)).toStrictEqual([
        [paid.id, "payout_left", "in", null, 9700, month(-1)],
        [paid.id, "payout_arrived", "in", null, 9700, month(-1)],
      ]);
      await releasePayouts(db, org);
      await expect(money(db, org)).resolves.toStrictEqual([
        {},
        {},
        { "Clean water": 6000, [own]: 3700 },
      ]);

      for (const start of [month(-2), month(-1)]) {
        await expect(atTheEndOf(db, org, start)).resolves.toMatchObject({
          state: "clear",
        });
      }
    });
  },
);
