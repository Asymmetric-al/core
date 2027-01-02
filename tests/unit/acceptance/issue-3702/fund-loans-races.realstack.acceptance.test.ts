import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import {
  ADMIN_URL,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month, periodAt, softClose } from "./accounting-periods-harness";
import { desk, shown } from "./bank-reconciliation-harness";
import {
  free,
  moved,
  previewTransfer,
  sendTransfer,
  transferOf,
  transferring,
} from "./fund-transfers-harness";
import { closed, fillSlots, recordsOf } from "./hard-close-harness";
import {
  begunMonth,
  finish,
  OPENED_WITH,
  yearEndsWith,
} from "./year-end-harness";

describe.skipIf(!ADMIN_URL)(
  "AL-3702: loans with concurrent writers and closed months",

  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;
    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db, ["close_bank_accounts"]);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    it("keeps a settled bank account reconciled, closes the month and year with an overdue loan, then accepts repayment", () =>
      inTx(db, async () => {
        const books = await desk(db);

        const { org, ledger: bank, general, relief } = books;
        await yearEndsWith(db, org, month(-1));
        const settled = await begunMonth(db, books, -3, OPENED_WITH);
        await finish(db, org, settled);

        const loanId = await moved(
          db,
          org,
          transferOf({ bank }, free(general), relief, 50_000, {
            act: "loan",
            entry_date: month(-3),
            due_on: month(-2),
          }),
        );

        await expect(shown(db, org, settled)).resolves.toMatchObject({
          state: "finished",
        });

        for (const offset of [-3, -2, -1]) {
          if (offset !== -3) {
            await finish(
              db,
              org,
              await begunMonth(db, books, offset, OPENED_WITH),
            );
          }

          await softClose(db, org, month(offset));
          await closed(db, org, month(offset));
          await expect(periodAt(db, org, month(offset))).resolves.toMatchObject(
            { state: "hard_closed", out_of_date: false },
          );
        }

        expect((await recordsOf(db, org)).at(-1)?.content).toMatchObject({
          closes_year: true,
          exceptions: [],
        });

        const pay = (amount: number) =>
          transferOf({ bank }, free(relief), general, amount, {
            act: "repayment",
            loan_id: loanId,
          });

        await moved(db, org, pay(20_000));
        await expect(
          previewTransfer(db, org, pay(30_001)),
        ).resolves.toMatchObject({
          refusals: [{ reason: "loan_too_much", amount: 30_000 }],
        });
        await moved(db, org, pay(30_000));
        await expect(periodAt(db, org, month(-1))).resolves.toMatchObject({
          state: "hard_closed",
          out_of_date: false,
        });
      }));

    it.each(
      ["loan", "transfer", "repayment"].flatMap((kind) =>
        [false, true].map((reverse) => ({ kind, reverse })),
      ),
    )(
      "serializes a competing $kind on the last 100.00 (reverse $reverse)",
      async ({ kind, reverse }) => {
        const first = new Client({ connectionString: copy.url });
        const second = new Client({ connectionString: copy.url });
        await Promise.all([first.connect(), second.connect()]);

        try {
          await db.query("BEGIN");

          const {
            org,
            ledger: bank,
            general,
            relief,
          } = await desk(db, { opening: [10_000, 10_000] });

          const loan = transferOf({ bank }, free(general), relief, 10_000, {
            act: "loan",
          });

          const repayment = kind === "repayment";

          const request = repayment
            ? transferOf({ bank }, free(relief), general, 10_000, {
                act: "repayment",
                loan_id: await moved(db, org, loan),
              })
            : loan;

          const other =
            kind === "transfer"
              ? transferOf({ bank }, free(general), relief, 10_000)
              : { ...request, reason: "Also asked for the last hundred." };

          const one = await transferring(db, org, reverse ? other : request);
          const two = await transferring(db, org, reverse ? request : other);
          await role(db, null);
          await db.query("COMMIT");
          await first.query("BEGIN");
          await second.query("BEGIN");
          const pid = await pidOf(second);
          await expect(sendTransfer(first, org, one)).resolves.toMatchObject({
            outcome: "applied",
          });
          const waiting = sendTransfer(second, org, two);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await expect(launch(first, "COMMIT")).resolves.toMatchObject({
            ok: true,
          });
          await expect(waiting).resolves.toMatchObject({
            outcome: "refused",
            reason: repayment ? "loan_too_much" : "fund_share_short",
          });
          await expect(launch(second, "COMMIT")).resolves.toMatchObject({
            ok: true,
          });
        } finally {
          await db.query("ROLLBACK");
          await Promise.all([first.end(), second.end()]);
        }
      },
    );
  },
);
