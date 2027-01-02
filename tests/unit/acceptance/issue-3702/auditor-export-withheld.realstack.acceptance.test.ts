import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readBack } from "../../packages/api/accounting/auditor-export-reader";
import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { addMissionary } from "../issue-1055/fund-mapping-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { CLOSES, month } from "./accounting-periods-harness";
import { openedEarlier } from "./accounting-reports-book";
import { made } from "./auditor-export-harness";
import { day } from "./bank-reconciliation-harness";
import { addFund } from "./chart-of-accounts-harness";
import { moved, movedKey, transferOf } from "./fund-transfers-harness";
import { closedForGood, fillSlots } from "./hard-close-harness";
import { assigned } from "./missionary-gifts-harness";
import { behindTheGuards } from "./restore-check-harness";
import {
  FOOD,
  decideTerms,
  received,
  restrictionBooks,
} from "./restrictions-harness";
import type { Restricted } from "./restrictions-harness";
import { yearEndsWith } from "./year-end-harness";

const WORDS = "Relief for Ada Field";

const YEAR = month(-12);

type Row = Record<string, string>;

interface Shown {
  readonly files: readonly Row[];
  readonly lines: readonly Row[];
}

const months = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, index) => month(first + index));

const purposes = (rows: readonly Row[] | undefined) =>
  Object.fromEntries(
    (rows ?? []).map(
      ({
        fund_id: fund = "",
        purpose,
        end,
      }): [string, (string | undefined)[]] => [fund, [purpose, end]],
    ),
  );

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the purpose of a restriction that was in a fund of one worker",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const books = async (monthsAgo = 3) =>
      await restrictionBooks(db, {}, monthsAgo, { purpose: WORDS });

    const booksOfTwoYears = async () => {
      const held = await books(4);
      const { org } = held;
      await yearEndsWith(db, org, month(-13));
      await openedEarlier(db, org, month(-14));
      await behindTheGuards(
        db,
        ["private.accounting_entries"],
        "UPDATE private.accounting_entries SET entry_date = $2 WHERE tenant_id = $1",
        [org.tenant, month(-14)],
      );

      return held;
    };

    const nextFund = async (org: Restricted["org"]) => {
      const fund = await addFund(db, org);
      await decideTerms(db, org, fund, "Relief", "purpose");

      return fund;
    };

    const standsForAda = async ({ org }: Restricted, fund: string) => {
      await assigned(db, org, {
        [await addMissionary(db, org, "Ada Field")]: fund,
      });
    };

    const ownFundOfAWorker = async (fund: string, is: boolean) =>
      await behindTheGuards(
        db,
        ["public.funds"],
        `UPDATE public.funds SET fund_kind = CASE WHEN $2 THEN 'missionary' ELSE 'organization' END,
                missionary_id = CASE WHEN $2 THEN gen_random_uuid() END
          WHERE id = $1`,
        [fund, is],
      );

    const moves = async (
      held: Restricted,
      from: string,
      to: string,
      cents: number,
      date = day(-3, 12),
    ) =>
      await moved(
        db,
        held.org,
        transferOf(held, { fund: from, key: FOOD }, to, cents, {
          entry_date: date,
        }),
      );

    const filesOf = async ({ org }: Restricted, year = YEAR) =>
      readBack((await made(db, org, year)).zip).files;

    async function yearOf(
      happened: (held: Restricted, next: string, last: string) => Promise<void>,
    ) {
      const held = await books();
      const { org, relief } = held;
      const next = await nextFund(org);
      const last = await nextFund(org);
      await yearEndsWith(db, org, month(-1));
      await happened(held, next, last);
      await closedForGood(db, org, ...months(-3, -1));
      const files = await filesOf(held);

      return {
        kept: purposes(files["restrictions.csv"]),
        opened: files["opening.csv"]?.map(({ purpose }) => purpose),
        said: JSON.stringify(files).includes(WORDS),
        funds: [relief, next, last],
      };
    }

    it("is shown, wherever the money went, when it never was in one", () =>
      inTx(db, async () => {
        const { kept, opened, funds } = await yearOf(
          async (held, next, last) => {
            await moves(held, held.relief, next, 20_000);
            await moves(held, next, last, 5000);
          },
        );

        const [relief = "", next = "", last = ""] = funds;

        expect(kept).toStrictEqual({
          [relief]: [WORDS, "400.50"],
          [next]: [WORDS, "150.00"],
          [last]: [WORDS, "50.00"],
        });
        expect(opened).toStrictEqual(["", "", "", WORDS]);
      }));

    it.each([
      [
        "it started there and went on to a second and a third fund",
        async (held: Restricted, next: string, last: string) => {
          await moves(held, held.relief, next, 20_000);
          await moves(held, next, last, 5000);
          await standsForAda(held, held.relief);
        },
      ],
      [
        "it came through one on its way",
        async (held: Restricted, next: string, last: string) => {
          await moves(held, held.relief, next, 20_000);
          await moves(held, next, last, 5000);
          await standsForAda(held, next);
        },
      ],
      [
        "it ended in one",
        async (held: Restricted, next: string, last: string) => {
          await moves(held, held.relief, next, 20_000);
          await moves(held, next, last, 5000);
          await standsForAda(held, last);
        },
      ],
    ])("is withheld in every fund when %s", (_, happened) =>
      inTx(db, async () => {
        const { kept, opened, said, funds } = await yearOf(happened);
        const [relief = "", next = "", last = ""] = funds;

        expect(kept).toStrictEqual({
          [relief]: ["withheld", "400.50"],
          [next]: ["withheld", "150.00"],
          [last]: ["withheld", "50.00"],
        });
        expect(opened).toStrictEqual(["", "", "", "withheld"]);
        expect(said).toBe(false);
      }),
    );

    it("stays withheld when the one-worker fund gave all of it away", () =>
      inTx(db, async () => {
        const { kept, said, funds } = await yearOf(async (held, next) => {
          await moves(held, held.relief, next, 60_050);
          await standsForAda(held, held.relief);
        });

        const [relief = "", next = ""] = funds;

        expect(kept).toStrictEqual({
          [relief]: ["withheld", "0.00"],
          [next]: ["withheld", "600.50"],
        });
        expect(said).toBe(false);
      }));

    it("is withheld from the year on in which it came into one, and in every later year", () =>
      inTx(db, async () => {
        const held = await booksOfTwoYears();
        const { org, relief } = held;
        const next = await nextFund(org);
        await ownFundOfAWorker(relief, true);
        await closedForGood(db, org, month(-14));
        await ownFundOfAWorker(relief, false);
        await closedForGood(db, org, ...months(-13, -5));
        await moves(held, relief, next, 20_000, day(-4, 12));
        await closedForGood(db, org, ...months(-4, -1));

        const first = await filesOf(held, month(-24));
        const second = await filesOf(held);

        expect(first["restrictions.csv"]).toMatchObject([
          { fund_name: "withheld", purpose: "withheld" },
        ]);
        expect(purposes(second["restrictions.csv"])).toStrictEqual({
          [relief]: ["withheld", "400.50"],
          [next]: ["withheld", "200.00"],
        });
        expect(
          second["restrictions.csv"]?.map(({ fund_name: name }) => name),
        ).not.toContain("withheld");
        expect(JSON.stringify([first, second])).not.toContain(WORDS);
      }));

    it("stays withheld when it only went through a fund that stood for one worker in an earlier year", () =>
      inTx(db, async () => {
        const held = await booksOfTwoYears();
        const { org, relief } = held;
        const next = await nextFund(org);
        const last = await nextFund(org);
        await moves(held, relief, next, 20_000, day(-14, 12));
        await ownFundOfAWorker(next, true);
        await closedForGood(db, org, month(-14));
        await ownFundOfAWorker(next, false);
        await closedForGood(db, org, ...months(-13, -5));
        await moves(held, next, last, 5000, day(-4, 12));
        await closedForGood(db, org, ...months(-4, -1));
        const files = await filesOf(held);

        expect(purposes(files["restrictions.csv"])).toStrictEqual({
          [relief]: ["withheld", "400.50"],
          [next]: ["withheld", "150.00"],
          [last]: ["withheld", "50.00"],
        });
        expect(
          files["restrictions.csv"]?.map(({ fund_name: name }) => name),
        ).not.toContain("withheld");
        expect(JSON.stringify(files)).not.toContain(WORDS);
      }));

    it("is shown for a year when it came into one only after that year", () =>
      inTx(db, async () => {
        const held = await books();
        const { org, relief } = held;
        const next = await nextFund(org);
        await yearEndsWith(db, org, month(-2));
        await moves(held, relief, next, 20_000, day(-1, 12));
        await standsForAda(held, next);
        await closedForGood(db, org, month(-3), month(-2));
        const files = await filesOf(held, month(-13));

        expect(purposes(files["restrictions.csv"])).toStrictEqual({
          [relief]: [WORDS, "600.50"],
        });
      }));

    it("shows no digest of the words either, and one ID for the restriction in every fund and year", () =>
      inTx(db, async () => {
        const held = await booksOfTwoYears();
        const { org, relief, general } = held;
        const next = await nextFund(org);
        const ofAda = await decideTerms(db, org, relief, WORDS, "purpose");
        const shared = await decideTerms(db, org, general, "A well", "purpose");
        await received(db, held, ofAda, 30_000, day(-14, 3));
        await received(db, held, shared, 7000, day(-14, 4));
        await moved(
          db,
          org,
          transferOf(held, ofAda, next, 10_000, { entry_date: day(-14, 12) }),
        );
        await standsForAda(held, relief);
        await closedForGood(db, org, ...months(-14, -5));
        await received(db, held, ofAda, 5000, day(-4, 3));
        await closedForGood(db, org, ...months(-4, -1));

        const idsOf = ({ files, lines }: Shown) => ({
          held: Object.fromEntries(
            files.flatMap(({ fund_id: fund = "", restriction_id: id, end }) =>
              id?.startsWith("opening:") ? [] : [[fund, [id, end]] as const],
            ),
          ),
          lines: new Set(lines.map(({ restriction_id: id }) => id)),
        });

        const shownIn = async (year: string): Promise<Shown> => {
          const files = await filesOf(held, year);
          expect(JSON.stringify(files)).not.toContain(ofAda.key.slice(0, 16));

          return {
            files: files["restrictions.csv"] ?? [],
            lines: files["lines.csv"] ?? [],
          };
        };

        const first = await shownIn(month(-24));

        const line = first.lines.find(
          ({ fund_id: fund, restriction_id: id }) =>
            fund === relief && id !== "" && id !== FOOD,
        );

        const id = `line:${line?.entry_id}:${line?.line}`;
        const second = await shownIn(YEAR);

        expect(idsOf(first)).toStrictEqual({
          held: {
            [relief]: [id, "200.00"],
            [next]: [id, "100.00"],
            [general]: [shared.key, "70.00"],
          },
          lines: new Set(["", FOOD, id, shared.key]),
        });
        expect(idsOf(second)).toStrictEqual({
          held: {
            [relief]: [id, "250.00"],
            [next]: [id, "100.00"],
            [general]: [shared.key, "70.00"],
          },
          lines: new Set(["", id]),
        });
      }));

    it("counts the same words of another fund as another restriction", () =>
      inTx(db, async () => {
        const held = await books();
        const { org, relief, general } = held;
        await yearEndsWith(db, org, month(-1));
        const ofAda = await decideTerms(db, org, relief, "The same", "purpose");
        await decideTerms(db, org, general, "The same", "purpose");
        await standsForAda(held, relief);

        await closedForGood(db, org, ...months(-3, -1));
        await role(db, null);

        const { rows } = await db.query(
          `SELECT content::jsonb #> '{year,withheld_restrictions}' AS kept
             FROM ${CLOSES} WHERE tenant_id = $1 AND period_start = $2`,
          [org.tenant, month(-1)],
        );

        expect(readRows(rows)).toStrictEqual([
          { kept: [movedKey(ofAda), "opening:3", FOOD] },
        ]);
      }));
  },
);
