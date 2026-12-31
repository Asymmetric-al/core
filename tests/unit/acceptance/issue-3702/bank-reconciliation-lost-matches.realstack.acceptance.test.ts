import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";
import type { BankRow } from "../issue-1086/bank-evidence-harness";
import {
  admitted,
  bankRow,
  callBank,
  withdrawing,
} from "../issue-1086/bank-evidence-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  bankId,
  begun,
  day,
  imported,
  lastDay,
  listed,
  match,
  moved,
  settle,
  shown,
  together,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import type { Org } from "./chart-of-accounts-harness";
import { rowsIn } from "./openings-harness";
import {
  APPLIED,
  answerForOn,
  atDeskOn,
  finishedOn,
  refused,
} from "./bank-reconciliation-rules-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-3702: a match that lost its bank row", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const atDesk = (run: (books: Desk) => Promise<void>) => atDeskOn(db, run);

  const finished = (books: Desk, offset = -4) => finishedOn(db, books, offset);

  const answerFor = (books: Desk, offset: number) =>
    answerForOn(db, books, offset);

  describe("a match that lost its bank row", () => {
    const hall = (date: string, text = "Hall hire") =>
      bankRow(date, -5000, text, { reference: "H1" });

    const replaced = async ({ org, bank }: Desk, rows: BankRow[]) => {
      await admitted(
        db,
        org,
        { account: bank, rows },
        { p_accepts_changes: true },
      );
    };

    const statements = async (books: Desk, matches: JsonObject[] = []) => {
      const { org, bank } = books;

      const first = await begun(db, org, bank, {
        end_date: lastDay(-4),
        closing_balance: matches.length === 0 ? 0 : -5000,
      });

      if (matches.length > 0) {
        await match(db, org, first, matches);
      }

      await expect(settle(db, org, first, "finish")).resolves.toMatchObject(
        APPLIED,
      );

      return {
        first,
        second: await begun(db, org, bank, {
          end_date: lastDay(-3),
          closing_balance: -5000,
        }),
      };
    };

    const apartOf = async (org: Org, id: string) =>
      (await shown(db, org, id)).match_to_take_apart;

    const rowId = async ({ org }: Desk, text: string) => {
      await role(db, null);

      const { rows } = await db.query<{ id: string }>(
        `SELECT observation_id AS id FROM private.bank_evidence_observations
          WHERE tenant_id = $1 AND description = $2`,
        [org.tenant, text],
      );

      return readText(rows[0]?.id);
    };

    const pairsOf = async (org: Org, id: string) =>
      rowsIn(readRow((await shown(db, org, id)).proposals).shown).map(
        ({ entry_id: entry, bank_date: date }) => [entry, date],
      );

    const takenApart = async (org: Org, id: string) => {
      const { broken_matches: broken } = await shown(db, org, id);
      expect(broken).toHaveLength(1);
      await expect(
        match(db, org, id, [], z.array(z.string()).parse(broken)),
      ).resolves.toMatchObject(APPLIED);
    };

    it.each<[string, string, string, boolean]>([
      [
        "with a line of this one, which it shows as matched later",
        day(-4, 28),
        day(-3, 2),
        true,
      ],
      ["with a line of its own", day(-3, 1), day(-3, 1), false],
    ])(
      "is named on the statement before, where the bank moved the row to: %s",
      async (_name, booked, seen, isShown) => {
        await atDesk(async (books) => {
          const { org, general } = books;
          const entry = await moved(db, books, general, booked, -5000);
          await imported(db, books, [hall(seen)]);
          const { first, second } = await statements(books);
          await expect(
            match(db, org, second, [
              together(
                [await bankId(db, org, second, "Hall hire")],
                [{ entry }],
              ),
            ]),
          ).resolves.toMatchObject(APPLIED);
          await expect(apartOf(org, first)).resolves.toBeNull();
          await replaced(books, [hall(lastDay(-4))]);
          await expect(settle(db, org, first, "reopen")).resolves.toMatchObject(
            APPLIED,
          );

          for (const id of [first, second]) {
            await expect(apartOf(org, id)).resolves.toEqual({
              reconciliation_id: second,
              end_date: lastDay(-3),
              state: "working",
            });
          }

          await expect(shown(db, org, first)).resolves.toMatchObject({
            earlier_changed_to: null,
            broken_matches: [],
            figures: { rows_open: 1, matches_broken: 0 },
          });
          await expect(listed(db, org, first, "books")).resolves.toMatchObject(
            isShown ? [{ entry_id: entry, is_matched_later: true }] : [],
          );
          await expect(pairsOf(org, first)).resolves.toEqual([]);
          await takenApart(org, second);

          for (const id of [first, second]) {
            await expect(apartOf(org, id)).resolves.toBeNull();
          }

          await expect(listed(db, org, first, "books")).resolves.toMatchObject(
            isShown ? [{ entry_id: entry, is_matched_later: false }] : [],
          );
          await expect(pairsOf(org, first)).resolves.toEqual(
            isShown ? [[entry, lastDay(-4)]] : [],
          );
        });
      },
    );

    const matchedHall = async (books: Desk) => {
      const { org, bank, general } = books;
      const entry = await moved(db, books, general, day(-4, 27), -5000);
      await imported(db, books, [hall(day(-4, 28))]);

      const id = await begun(db, org, bank, {
        end_date: lastDay(-4),
        closing_balance: -5000,
      });

      await expect(
        match(db, org, id, [
          together([await bankId(db, org, id, "Hall hire")], [{ entry }]),
        ]),
      ).resolves.toMatchObject(APPLIED);

      return {
        id,
        entry,
        own: (state: string) => ({
          reconciliation_id: id,
          end_date: lastDay(-4),
          state,
        }),
      };
    };

    const isBackAgain = async (org: Org, id: string, entry: string) => {
      await takenApart(org, id);
      await expect(apartOf(org, id)).resolves.toBeNull();
      await expect(pairsOf(org, id)).resolves.toEqual([[entry, day(-4, 28)]]);
    };

    it("is named on its own statement that was never finished", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const { id, entry, own } = await matchedHall(books);
        await expect(apartOf(org, id)).resolves.toBeNull();
        await replaced(books, [hall(day(-4, 28), "Hall hire, June")]);
        await expect(shown(db, org, id)).resolves.toMatchObject({
          earlier_changed_to: null,
          match_to_take_apart: own("working"),
        });
        await isBackAgain(org, id, entry);
      });
    });

    it("is named on its own statement that was finished, before and after it is reopened", async () => {
      await atDesk(async (books) => {
        const { org } = books;
        const { id, entry, own } = await matchedHall(books);
        await expect(settle(db, org, id, "finish")).resolves.toMatchObject(
          APPLIED,
        );
        await expect(apartOf(org, id)).resolves.toBeNull();
        await replaced(books, [hall(day(-4, 28), "Hall hire, June")]);
        await expect(apartOf(org, id)).resolves.toEqual(own("finished"));
        await expect(settle(db, org, id, "reopen")).resolves.toMatchObject(
          APPLIED,
        );
        await expect(apartOf(org, id)).resolves.toEqual(own("working"));
        await isBackAgain(org, id, entry);
      });
    });

    it("is named one at a time, the first statement first", async () => {
      await atDesk(async (books) => {
        const { org, general } = books;
        const mine = await moved(db, books, general, day(-4, 27), -5000);
        const later = await moved(db, books, general, day(-3, 27), -6000);

        const row = (cents: number) =>
          bankRow(day(-3, 28), cents, "Later", { reference: "L1" });

        await imported(db, books, [hall(day(-4, 28)), row(-6000)]);

        const { first, second } = await statements(books, [
          together([await rowId(books, "Hall hire")], [{ entry: mine }]),
        ]);

        await match(db, org, second, [
          together(
            [await bankId(db, org, second, "Later")],
            [{ entry: later }],
          ),
        ]);
        await replaced(books, [
          hall(day(-4, 28), "Hall hire, June"),
          row(-7000),
        ]);
        await expect(settle(db, org, first, "reopen")).resolves.toMatchObject(
          APPLIED,
        );

        await expect(shown(db, org, second)).resolves.toMatchObject({
          figures: {
            refusals: [
              "earlier_changed",
              "earlier_not_finished",
              "evidence_changed",
              "bank_off",
              "rows_open",
              "books_off",
            ],
          },
        });
        await expect(settle(db, org, second, "finish")).resolves.toMatchObject(
          refused("earlier_changed"),
        );

        for (const id of [first, second]) {
          for (const seen of [first, second]) {
            await expect(apartOf(org, seen)).resolves.toMatchObject({
              reconciliation_id: id,
            });
          }

          await takenApart(org, id);
        }

        await expect(apartOf(org, first)).resolves.toBeNull();
      });
    });
  });

  it("leaves the months of a finished one before it as they are", async () => {
    await atDesk(async (books) => {
      const { org, bank } = books;
      const first = await finished(books);
      const second = await finished(books, -3);

      const third = await begun(db, org, bank, {
        end_date: lastDay(-2),
        closing_balance: 20_000,
      });

      await callBank(
        db,
        org.finance,
        "withdraw_bank_statement",
        withdrawing(org, second.statement),
      );
      await expect(answerFor(books, -4)).resolves.toEqual({
        status: "reconciled",
        end_date: lastDay(-4),
        id: first.id,
      });
      await expect(settle(db, org, second.id, "reopen")).resolves.toMatchObject(
        APPLIED,
      );
      await expect(shown(db, org, third)).resolves.toMatchObject({
        earlier_changed_to: lastDay(-3),
        earlier_changed_state: "working",
      });
      await expect(shown(db, org, first.id)).resolves.toMatchObject({
        evidence_changes: [],
        earlier_changed_to: null,
      });
      await expect(answerFor(books, -4)).resolves.toEqual({
        status: "reconciled",
        end_date: lastDay(-4),
        id: first.id,
      });

      for (const offset of [-3, -2]) {
        await expect(answerFor(books, offset)).resolves.toEqual({
          status: "not_reconciled",
          end_date: lastDay(-4),
          id: first.id,
        });
      }
    });
  });

  it("leads back to the first one that changed, past those that are finished", async () => {
    await atDesk(async (books) => {
      const { org } = books;
      const first = await finished(books);
      const second = await finished(books, -3);

      const third = await begun(db, org, books.bank, {
        end_date: lastDay(-2),
        closing_balance: 20_000,
      });

      await imported(db, books, [bankRow(day(-3, 28), -50, "Late")]);
      await expect(shown(db, org, third)).resolves.toMatchObject({
        earlier_changed_to: lastDay(-3),
      });
      await imported(db, books, [bankRow(day(-4, 28), -40, "Later still")]);
      await expect(shown(db, org, third)).resolves.toMatchObject({
        earlier_changed_to: lastDay(-4),
      });

      for (const { id } of [second, first]) {
        await expect(settle(db, org, id, "reopen")).resolves.toMatchObject(
          APPLIED,
        );
      }

      await expect(shown(db, org, third)).resolves.toMatchObject({
        earlier_changed_to: null,
      });
    });
  });
});
