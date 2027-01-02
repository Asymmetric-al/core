import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  feeFund,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  SETTLE_RESTRICTIONS,
  entryOf,
  line,
  plant,
  posted,
  previewed,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { booksWithARestrictedGeneral } from "./fee-fund-harness";
import {
  free,
  moved,
  previewTransfer,
  transferOf,
} from "./fund-transfers-harness";
import {
  BANK,
  NET_ASSETS,
  RESTRICTED_NET_ASSETS,
  carried,
  findingsOf,
  kept,
  openingOrg,
  simple,
} from "./openings-harness";
import { WITH } from "./restrictions-harness";

const REASON = "fund_takes_no_restricted_money";

const TERMS = { purpose: "Water wells", perpetual: false };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the fund of the added fees takes no restricted money",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const books = async () => {
      const { org, sponsored } = await booksWithARestrictedGeneral(db);
      const bank = await accountFor(db, org, "bank");
      const income = await accountFor(db, org, "other_income");

      return { org, sponsored, bank, income, fees: await feeFund(db, org) };
    };

    type Scene = Awaited<ReturnType<typeof books>>;

    const earned = (
      { bank, income, fees }: Scene,
      extra: Parameters<typeof line>[4],
    ) =>
      entryOf(
        { bank, expense: income, general: fees },
        {
          entry_date: month(-2),
          lines: [
            line(bank, fees, "debit", 500),
            line(income, fees, "credit", 500, extra),
          ],
        },
      );

    it("refuses it in the opening on its own line, and opens with money that nobody restricted", () =>
      inTx(db, async () => {
        const { org, fund } = await openingOrg(db);
        const fees = await feeFund(db, org);
        const restricted = { ...TERMS, file_id: await kept(db, org) };
        await expect(
          findingsOf(db, org, [
            carried(BANK, fund, 10_000),
            carried(RESTRICTED_NET_ASSETS, fund, -10_000, restricted),
            carried(BANK, fees, 3000),
            carried(NET_ASSETS, fees, -2000),
            carried(RESTRICTED_NET_ASSETS, fees, -1000, restricted),
          ]),
        ).resolves.toStrictEqual([{ reason: REASON, line: 5, fund_id: fees }]);
        await expect(
          findingsOf(db, org, [...simple(fund), ...simple(fees, 3000)]),
        ).resolves.toStrictEqual([]);
      }));

    it.each([
      ["names a restriction of another fund", "opening:3"],
      ["names none", null],
    ])(
      "refuses it in an entry by hand that %s, and takes income that nobody restricted",
      (_, key) =>
        inTx(db, async () => {
          const scene = await books();
          const { org } = scene;

          const { refusals } = await previewed(
            db,
            org,
            earned(scene, {
              donor_restriction: WITH,
              restriction_key: key,
            }),
          );

          expect(refusals).toStrictEqual([
            { reason: REASON, line: 2, fund_id: scene.fees },
          ]);
          await posted(
            db,
            org,
            earned(scene, { donor_restriction: "without_donor_restrictions" }),
          );
        }),
    );

    it("refuses it in a transfer, and takes money that nobody restricted", () =>
      inTx(db, async () => {
        const { org, sponsored, bank, fees } = await books();
        const on = { entry_date: month(-2) };

        const { refusals } = await previewTransfer(
          db,
          org,
          transferOf({ bank }, sponsored, fees, 2500, on),
        );

        expect(refusals).toStrictEqual([{ reason: REASON, fund_id: fees }]);
        await moved(
          db,
          org,
          transferOf({ bank }, free(sponsored.fund), fees, 2500, on),
        );
      }));

    it.each([
      ["by_hand", "other_income"],
      ["fund_transfer", "fund_transfer"],
      ["source_fact", "other_income"],
    ])(
      "refuses it at commit, whoever wrote it, as in an entry %s",
      (origin, role) =>
        inTx(db, async () => {
          const { org, bank, fees } = await books();

          const planted = await plant(db, org, {
            origin,
            preparation: 2,
            date: month(-2),
            lines: [
              { account: bank, fund: fees, debit: 500 },
              {
                account: await accountFor(db, org, role),
                fund: fees,
                credit: 500,
                restriction: WITH,
                key: "opening:3",
              },
            ],
          });

          expect(planted.ok, planted.message).toBe(true);
          await expect(attempt(db, SETTLE_RESTRICTIONS)).resolves.toMatchObject(
            {
              ok: false,
              message: `accounting_${REASON}`,
            },
          );
        }),
    );
  },
);
