import assert from "node:assert/strict";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import { bankRow } from "../issue-1086/bank-evidence-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { posted, reversing } from "./accounting-entries-harness";
import {
  FIRST,
  bankId,
  begun,
  day,
  held,
  imported,
  itemId,
  lastDay,
  listed,
  match,
  moved,
  sample,
  settle,
  sharesOf,
  shown,
  together,
} from "./bank-reconciliation-harness";
import { rowsIn } from "./openings-harness";

const committed: CommittedFixtures = { tenants: [], users: [] };

const refused = (reason: string) => ({ outcome: "refused", reason });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-3702: reconciling a bank account", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(async () => {
    try {
      await removeTenantsAndLogins(db, committed);
      assert.deepEqual(await leftovers(db, committed), {});
    } finally {
      await db.end();
    }
  });

  it("takes the sample account through two months, to the cent of the paper", async () => {
    await inTx(db, async () => {
      const { books, entries } = await sample(db);
      const { org, general, relief, bank } = books;
      const id = await begun(db, org, bank, FIRST);

      const reversal = await posted(
        db,
        org,
        reversing(entries.twice, { entry_date: day(-3, 16) }),
      );

      expect((await shown(db, org, id)).figures).toMatchObject({
        starts_on: day(-3, 1),
        balance_before: 1_050_000,
        opening_book_balance: 1_000_000,
        opening_items: -50_000,
        opening_off: 0,
        rows: 5,
        rows_total: -124_025,
        bank_off: 0,
        books_off: 124_025,
        refusals: ["rows_open", "books_off"],
      });
      const row = async (text: string) => await bankId(db, org, id, text);
      await expect(
        match(db, org, id, [
          together([await row("Printing")], [{ entry: entries.wrong }]),
        ]),
      ).resolves.toMatchObject({
        ...refused("match_unequal"),
        match: 1,
        off: 1,
      });
      const cent = await moved(db, books, general, day(-3, 20), 1);
      const fee = await moved(db, books, general, day(-3, 28), -1500);
      await expect(
        match(db, org, id, [
          together(
            [await row("Deposit of three gifts")],
            [
              { entry: entries.first },
              { entry: entries.second },
              { entry: entries.third },
            ],
          ),
          together([await row("Rent")], [{ entry: entries.rent }]),
          together(
            [await row("Printing")],
            [{ entry: entries.wrong }, { entry: cent }],
          ),
          together([], [{ entry: entries.twice }, { entry: reversal }]),
          together([await row("Monthly fee")], [{ entry: fee }]),
          together(
            [await row("Check 501")],
            [{ item: await itemId(db, org, id, "Check 501") }],
          ),
        ]),
      ).resolves.toMatchObject({ outcome: "applied" });
      await expect(settle(db, org, id, "finish")).resolves.toMatchObject({
        outcome: "applied",
      });
      const first = await shown(db, org, id);
      expect(first).toMatchObject({
        state: "finished",
        figures: {
          bank_off: 0,
          books_off: 0,
          book_balance: 863_975,
          lines_open: 2,
          lines_open_in: 0,
          lines_open_out: -62_000,
          refusals: [],
        },
      });
      expect(sharesOf(first.figures)).toEqual({
        [general]: 538_925,
        [relief]: 325_050,
      });
      const once = await held(db, org, id, 1);
      expect(once).toMatchObject({
        open_total: 2,
        open_list: [
          { reference: "Check 502", date: day(-4, 27), amount: -20_000 },
          { reference: "CHK 504", date: day(-3, 27), amount: -42_000 },
        ],
        matches_total: 6,
      });
      expect(
        z
          .array(z.array(z.record(z.string(), z.unknown())))
          .parse(once.matches)
          .find((members) => members.some(({ text }) => text === "Check 501")),
      ).toMatchObject([
        { is_bank: true, amount: -30_000 },
        {
          is_bank: false,
          date: day(-4, 25),
          amount: -30_000,
          text: "Check 501",
        },
      ]);

      const gift = await moved(db, books, general, day(-2, 9), 6000);
      const interest = await moved(db, books, general, day(-2, 20), 123);
      const wells = await moved(db, books, relief, day(-2, 12), -400_000);
      await moved(db, books, general, lastDay(-2), 50_000);
      await imported(db, books, [
        bankRow(day(-2, 4), -42_000, "Check 504"),
        bankRow(day(-2, 10), 6000, "A gift"),
        bankRow(day(-2, 14), -400_000, "Wells"),
        bankRow(day(-2, 20), 123, "Interest"),
      ]);

      const next = await begun(db, org, bank, {
        end_date: lastDay(-2),
        closing_balance: 490_098,
      });

      const later = async (text: string) => await bankId(db, org, next, text);
      await match(db, org, next, [
        together([await later("Check 504")], [{ entry: entries.late }]),
        together([await later("A gift")], [{ entry: gift }]),
        together([await later("Wells")], [{ entry: wells }]),
        together([await later("Interest")], [{ entry: interest }]),
      ]);
      await expect(settle(db, org, next, "finish")).resolves.toMatchObject({
        outcome: "applied",
      });
      const second = await shown(db, org, next);
      expect(second.figures).toMatchObject({
        balance_before: 925_975,
        book_balance: 520_098,
        lines_open_in: 50_000,
        lines_open_out: -20_000,
        refusals: [],
      });
      expect(sharesOf(second.figures)).toEqual({
        [general]: 595_048,
        [relief]: -74_950,
      });
      await expect(listed(db, org, next, "matches")).resolves.toHaveLength(4);

      const found = async (filter: JsonObject) =>
        (await listed(db, org, next, "matches", filter)).map(
          ({ members }) => rowsIn(members)[0]?.text,
        );

      await expect(found({ p_amount: 6000 })).resolves.toEqual(["A gift"]);
      await expect(found({ p_from: day(-2, 13) })).resolves.toEqual([
        "Wells",
        "Interest",
      ]);
      await expect(found({ p_to: day(-2, 5) })).resolves.toEqual(["Check 504"]);

      await imported(db, books, [bankRow(day(-1, 5), -20_000, "Check 502")]);

      const third = await begun(db, org, bank, {
        end_date: lastDay(-1),
        closing_balance: 470_098,
      });

      await match(db, org, third, [
        together(
          [await bankId(db, org, third, "Check 502")],
          [{ item: await itemId(db, org, id, "Check 502") }],
        ),
      ]);
      await expect(settle(db, org, third, "finish")).resolves.toMatchObject({
        outcome: "applied",
      });
      await expect(held(db, org, third, 1)).resolves.toMatchObject({
        open_list: [{ amount: 50_000 }],
        matches: [
          [
            { is_bank: true, amount: -20_000 },
            {
              is_bank: false,
              date: day(-4, 27),
              amount: -20_000,
              text: "Check 502",
            },
          ],
        ],
      });
    });
  });
});
