import { readRequiredRow } from "../../../fixtures/pg-results";

import type pg from "pg";
import type { Attempt } from "../issue-2681/wp8a-p2r1a-harness";

async function checkoutDay(db: pg.Client) {
  const clock = await db.query<{ day: string }>(
    "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD') AS day",
  );

  return readRequiredRow(clock.rows[0]).day;
}

export async function firstMonthlyCheckout(
  db: pg.Client,
  create: (anchor: string) => Promise<Attempt>,
) {
  const anchor = await checkoutDay(db);
  const result = await create(anchor);

  if (
    !result.ok &&
    result.code === "22023" &&
    result.message === "schedule_changed"
  ) {
    const current = await checkoutDay(db);

    if (current !== anchor) {
      return { anchor: current, result: await create(current) };
    }
  }

  return { anchor, result };
}
