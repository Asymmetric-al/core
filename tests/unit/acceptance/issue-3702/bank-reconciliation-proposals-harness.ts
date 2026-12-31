import type { Client } from "pg";

import type { bankRow } from "../issue-1086/bank-evidence-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import { inTx } from "../issue-2681/wp8a-rest2a-harness";
import {
  begun,
  day,
  imported,
  lastDay,
  moved,
  plainDesk,
  shown,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import { rowsIn } from "./openings-harness";

export const MS_A_DAY = 86_400_000;

export const numberOf = (date: string) =>
  Date.parse(`${date}T00:00:00Z`) / MS_A_DAY;

export const dateOf = (number: number) =>
  new Date(number * MS_A_DAY).toISOString().slice(0, 10);

export const dayBefore = numberOf(lastDay(-4));

export const LENGTH = numberOf(lastDay(-3)) - dayBefore;

export const on = (date: number) => dateOf(dayBefore + date);

export const atDeskOn = async (
  db: Client,
  run: (books: Desk) => Promise<void>,
) => {
  await inTx(db, async () => {
    await run(await plainDesk(db));
  });
};

export const offeredOn = async (db: Client, { org }: Desk, id: string) =>
  rowsIn(readRow((await shown(db, org, id)).proposals).shown).map(
    (one) => `${readText(one.bank_text)} = ${readText(one.book_text)}`,
  );

export const proposedOn = async (
  db: Client,
  rows: ReturnType<typeof bankRow>[],
  lines: [
    date: number,
    cents: number,
    reference?: string | null,
    offset?: number,
  ][],
) => {
  let pairs: string[] = [];
  await atDeskOn(db, async (books) => {
    const { org, bank, general } = books;

    for (const [date, cents, reference = null, offset = -4] of lines) {
      await moved(db, books, general, day(offset, date), cents, {
        reference,
        reason: `Line ${reference ?? date}`,
      });
    }

    await imported(db, books, rows);

    const id = await begun(db, org, bank, {
      end_date: lastDay(-4),
      closing_balance: 0,
    });

    pairs = rowsIn(readRow((await shown(db, org, id)).proposals).shown).map(
      (one) => `${readText(one.bank_text)} = ${readText(one.book_text)}`,
    );
  });

  return pairs;
};
