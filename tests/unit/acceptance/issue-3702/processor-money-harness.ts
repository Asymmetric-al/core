import type { Client } from "pg";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { listOf } from "../issue-1041/accounting-release-harness";
import { askPayout } from "../issue-1081/payout-story";
import { readRow, readText } from "../issue-2681/postgres-result";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";

export const PROCESSOR_MONEY_MIGRATION =
  "20270357366937_al3702_money_at_the_processor.sql";

const CALL = "SELECT public.read_processor_money($1, $2) AS r";

export async function askMoney(
  db: Client,
  org: Books,
  who = org.finance,
  entity = org.entity,
) {
  const answer = await asCaller(db, who, CALL, [org.tenant, entity]);
  await role(db, null);

  return answer.ok ? readRow(answer.rows[0]?.r) : { error: answer.code };
}

type Told = Awaited<ReturnType<typeof askMoney>>;

const found = (told: Told) => {
  if (!("outcome" in told) || told.outcome !== "found") {
    throw new Error(`Expected the money: ${JSON.stringify(told)}`);
  }

  return told;
};

const cents = (value: unknown) => (value === null ? null : Number(value));

function sideOf(told: unknown) {
  const { books, processor, explained, unexplained } = readRow(told);

  return {
    books: Number(books),
    processor: cents(processor),
    explained: Object.fromEntries(
      listOf(explained).map(({ reason, count, amount }) => [
        readText(reason),
        [Number(count), Number(amount)],
      ]),
    ),
    unexplained: cents(unexplained),
  };
}

export async function moneyOf(db: Client, org: Books, who = org.finance) {
  const told = found(await askMoney(db, org, who));

  return {
    there: sideOf(told.there),
    onItsWay: sideOf(told.on_its_way),
  };
}

export async function moneyByFund(db: Client, org: Books) {
  const told = found(await askMoney(db, org));

  return Object.fromEntries(
    listOf(told.funds).map(({ fund_name, there, on_its_way }) => [
      String(fund_name),
      [Number(there), Number(on_its_way)],
    ]),
  );
}

export async function leftUnexplained(db: Client, org: Books) {
  const { there, onItsWay } = await moneyOf(db, org);

  return [there, onItsWay].filter(
    ({ books, processor, explained, unexplained }) =>
      unexplained !== (processor === null ? null : 0) ||
      (processor ?? books) !==
        Object.values(explained).reduce(
          (sum, [, amount = 0]) => sum + amount,
          books,
        ),
  );
}

export async function inBooks(db: Client, org: Books, payout: string) {
  const { in_books: told } = await askPayout(db, org.finance, payout, {
    entity: org.entity,
  });

  if (told === null) {
    return null;
  }

  const { opening, steps } = readRow(told);

  return {
    opening,
    steps: listOf(steps).map(({ event, entry_date, by_hand }) => [
      event,
      entry_date,
      by_hand,
    ]),
  };
}
