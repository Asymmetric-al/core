import type { Client } from "pg";
import { readBoolean, readColumn } from "../../../fixtures/pg-results";

const BLOCKED =
  "select $2::int = any(pg_catalog.pg_blocking_pids($1::int)) as blocked";

export async function blockedOrSettled(
  observer: Client,
  call: Promise<unknown>,
  waiter: number,
  holder: number,
  ms = 10_000,
) {
  let settled = false;
  void call
    .finally(() => {
      settled = true;
    })
    .catch(() => undefined);
  const end = Date.now() + ms;

  for (;;) {
    if (settled) {
      return false;
    }

    const r = await observer.query(BLOCKED, [waiter, holder]);

    if (readBoolean(readColumn(r.rows[0], "blocked"))) {
      return true;
    }

    if (Date.now() > end) {
      throw new Error(`backend ${waiter} neither finished nor waited`);
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
}

export async function tx<T>(db: Client, fn: () => Promise<T>) {
  await db.query("begin");

  try {
    return await fn();
  } finally {
    await db.query("rollback");
  }
}
