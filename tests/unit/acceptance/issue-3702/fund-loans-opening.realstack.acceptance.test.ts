import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readRow, readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, asCaller, inTx } from "../issue-2681/wp8a-rest2a-harness";
import { month, opensIn } from "./accounting-periods-harness";
import { accountFor, addFund } from "./chart-of-accounts-harness";
import {
  free,
  moved,
  transferOf,
  transferring,
  sendTransfer,
} from "./fund-transfers-harness";
import {
  BANK,
  NET_ASSETS,
  carried,
  findingsOf,
  save,
  openingOrg,
  saved,
  opened,
  rowsIn,
  workerFund,
} from "./openings-harness";
import { faultsIn } from "./restore-check-harness";

describe.skipIf(!ADMIN_URL)("AL-3702: money lent before the opening", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const commands = async (
    org: Awaited<ReturnType<typeof openingOrg>>["org"],
  ) => {
    const ask = async (sql: string, values: unknown[] = []) => {
      const out = await asCaller(db, org.finance, sql, [
        org.tenant,
        org.entity,
        ...values,
      ]);

      if (!out.ok) {
        throw new Error(out.message);
      }

      return readRow(out.rows[0]?.r);
    };

    const list = () => ask("select public.read_fund_loans($1,$2) as r");
    const { opening_entry_id: opening } = await list();

    const pair = (
      lender: string,
      borrower: string,
      cents: number,
      command = randomUUID(),
    ) =>
      ask(
        "select public.record_opening_fund_loan($1,$2,$3,$4,$5,$6,$7,$8) as r",
        [opening, lender, borrower, cents, command, randomUUID()],
      );

    return { list, pair };
  };

  it.each([0, 10_000])(
    "limits a match to %i cents so a Fund never has to repay itself",
    (limit) =>
      inTx(db, async () => {
        const { org, fund: a } = await openingOrg(db);
        const b = await addFund(db, org);
        const c = await addFund(db, org);
        const d = await addFund(db, org);
        await saved(
          db,
          org,
          [
            carried("1300", a, 30_000),
            carried("2500", a, limit - 20_000),
            carried(NET_ASSETS, a, -10_000 - limit),
            carried(BANK, b, 30_000),
            carried("2500", b, -30_000),
            carried("1300", c, 20_000),
            carried(NET_ASSETS, c, -20_000),
            ...(limit
              ? [carried(BANK, d, 10_000), carried("2500", d, -10_000)]
              : []),
          ],
          { attested: true, answers: opensIn(month(-3)) },
        );
        await opened(db, org);
        const { pair, list } = await commands(org);
        await expect(pair(c, b, 20_000)).resolves.toEqual({
          outcome: "refused",
          reason: "loan_opening_short",
          amount: limit,
        });
        await expect(pair(a, a, 1)).resolves.toEqual({
          outcome: "refused",
          reason: "loan_opening_short",
          amount: 0,
        });

        const matches = limit
          ? ([
              [c, b, 10_000],
              [a, d, 10_000],
              [a, b, 20_000],
              [c, a, 10_000],
            ] as const)
          : ([
              [a, b, 30_000],
              [c, a, 20_000],
            ] as const);

        for (const [lender, borrower, amount] of matches) {
          await expect(pair(lender, borrower, amount)).resolves.toMatchObject({
            outcome: "applied",
          });
        }

        await expect(list()).resolves.toMatchObject({ unpaired: [] });
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await expect(faultsIn(db, org, 2)).resolves.toEqual([]);
      }),
  );

  it("an opening whose two loan lines have no Fund yet only asks for the Funds", () =>
    inTx(db, async () => {
      const { org, fund } = await openingOrg(db);

      const findings = await findingsOf(db, org, [
        { account: "1300", balance: 50_000, closing_balance: 50_000 },
        { account: "2500", balance: -50_000, closing_balance: -50_000 },
        carried(BANK, fund, 1000),
        carried(NET_ASSETS, fund, -1000),
      ]);

      const reasons = findings.map(({ reason }) => reason);
      expect(reasons).toContain("fund_missing");
      expect(reasons).not.toContain("fund_loans_unmatchable");
    }));

  it("refuses a balanced opening that would force a Fund to lend to itself", () =>
    inTx(db, async () => {
      const { org, fund } = await openingOrg(db);
      const other = await addFund(db, org);

      const lines = [
        carried("1300", fund, 30_000),
        carried("2500", fund, -20_000),
        carried(NET_ASSETS, fund, -10_000),
        carried(BANK, other, 10_000),
        carried("2500", other, -10_000),
      ];

      const reasons = await findingsOf(db, org, lines);
      expect(reasons).toContainEqual({
        reason: "fund_loans_unmatchable",
        fund_id: fund,
      });
      await expect(
        save(db, org, lines, { attested: true }),
      ).resolves.toMatchObject({
        data: { outcome: "refused", reason: "package_unfinished" },
      });
    }));

  it.each(["1300", "2500"])(
    "refuses an opening balance on the wrong side of %s",
    (contra) =>
      inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const other = await addFund(db, org);
        const third = await addFund(db, org);
        const signed = contra === "1300" ? 20_000 : -20_000;

        const lines = [
          carried(contra, fund, -signed),
          carried(signed > 0 ? BANK : NET_ASSETS, fund, signed),
          carried("1300", other, 40_000 + signed),
          carried(NET_ASSETS, other, -40_000 - signed),
          carried("2500", third, -40_000),
          carried(BANK, third, 40_000),
        ];

        const reasons = await findingsOf(db, org, lines);
        expect(reasons).toContainEqual({
          reason: "balance_on_wrong_side",
          line: 1,
        });
        await expect(
          save(db, org, lines, { attested: true }),
        ).resolves.toMatchObject({
          data: { outcome: "refused", reason: "package_unfinished" },
        });
      }),
  );

  it("refuses an opening with a missionary's own Fund before offering any suggestions", () =>
    inTx(db, async () => {
      const { org, fund } = await openingOrg(db);
      const b = await addFund(db, org);
      const c = await addFund(db, org);
      const own = await workerFund(db, org);

      const lines = [
        carried("1300", own, 50_000),
        carried(NET_ASSETS, own, -50_000),
        carried("1300", fund, 50_000),
        carried(NET_ASSETS, fund, -50_000),
        carried("2500", b, -60_000),
        carried(BANK, b, 60_000),
        carried("2500", c, -40_000),
        carried(BANK, c, 40_000),
      ];

      await expect(findingsOf(db, org, lines)).resolves.toStrictEqual([
        { reason: "fund_of_one_worker", line: 1 },
        { reason: "fund_of_one_worker", line: 2 },
      ]);
      await expect(
        save(db, org, lines, { attested: true }),
      ).resolves.toMatchObject({
        data: { outcome: "refused", reason: "package_unfinished" },
      });
    }));

  it("answers semantic conflict when an advance uses the command of an opening match", () =>
    inTx(db, async () => {
      const { org, fund } = await openingOrg(db);
      const other = await addFund(db, org);
      await saved(
        db,
        org,
        [
          carried("1300", fund, 10_000),
          carried(BANK, fund, 50_000),
          carried(NET_ASSETS, fund, -60_000),
          carried(BANK, other, 10_000),
          carried("2500", other, -10_000),
        ],
        { attested: true, answers: opensIn(month(-3)) },
      );
      await opened(db, org);
      const { pair } = await commands(org);
      const command = randomUUID();
      await expect(pair(fund, other, 10_000, command)).resolves.toMatchObject({
        outcome: "applied",
      });
      const bank = await accountFor(db, org, "bank");

      const args = await transferring(
        db,
        org,
        transferOf({ bank }, free(fund), other, 5000, { act: "loan" }),
        { p_command_id: command },
      );

      await expect(sendTransfer(db, org, args)).resolves.toEqual({
        outcome: "semantic_conflict",
      });
    }));

  it.each([false, true])(
    "offers only unambiguous pairs, records once and credits repayments against the opening (several lenders %s)",
    (several) =>
      inTx(db, async () => {
        const { org, fund } = await openingOrg(db, {
          loans_between_funds: "none_allowed",
        });

        const relief = await addFund(db, org);

        const work = await addFund(db, org);
        const other = several ? await addFund(db, org) : fund;

        const first = several ? 30_000 : 50_000;
        await saved(
          db,
          org,
          [
            carried("1300", fund, first),
            carried(NET_ASSETS, fund, -first),
            ...(several
              ? [
                  carried("1300", other, 20_000),
                  carried(NET_ASSETS, other, -20_000),
                ]
              : []),
            carried(BANK, relief, 30_000),
            carried("2500", relief, -30_000),

            carried(BANK, work, 20_000),
            carried("2500", work, -20_000),
          ],
          { attested: true, answers: opensIn(month(-3)) },
        );
        await opened(db, org);

        const { list, pair } = await commands(org);
        const initial = await list();
        expect(initial.loans).toEqual([]);
        expect(rowsIn(initial.unpaired)).toHaveLength(several ? 4 : 3);
        expect(rowsIn(initial.suggestions)).toHaveLength(several ? 0 : 2);

        await expect(pair(fund, relief, 30_001)).resolves.toMatchObject({
          outcome: "refused",
          amount: 30_000,
          reason: "loan_opening_short",
        });
        const command = randomUUID();
        const issued = await pair(fund, relief, 30_000, command);
        expect(issued.outcome).toBe("applied");
        await expect(
          pair(fund, relief, 30_000, command),
        ).resolves.toMatchObject({
          outcome: "exact_replay",
          loan_id: issued.loan_id,
        });
        await expect(pair(fund, relief, 1)).resolves.toMatchObject({
          outcome: "refused",
          reason: "loan_opening_short",
        });

        await expect(
          pair(fund, work, several ? 1 : 20_001),
        ).resolves.toMatchObject({
          outcome: "refused",
          reason: "loan_opening_short",
        });
        await expect(pair(other, work, 20_000)).resolves.toMatchObject({
          outcome: "applied",
        });
        const bank = await accountFor(db, org, "bank");
        const loanId = readText(issued.loan_id);

        const id = await moved(
          db,
          org,
          transferOf({ bank }, free(relief), fund, 10_000, {
            act: "repayment",
            loan_id: loanId,
          }),
        );

        const end = await list();
        expect(end.unpaired).toEqual([]);
        expect(rowsIn(end.loans)).toContainEqual(
          expect.objectContaining({
            loan_id: loanId,
            lent: 30_000,
            paid: 10_000,
            open: 20_000,
            entry_ids: [id],
          }),
        );
        await expect(faultsIn(db, org, 2)).resolves.toEqual([]);
      }),
  );
});
