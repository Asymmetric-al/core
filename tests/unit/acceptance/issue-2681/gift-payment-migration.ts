import { readFileSync } from "node:fs";

import type { Client } from "pg";

import { filesFrom, undoing } from "../issue-3702/books-files";

const migration = "20270357366758_al2671_gift_payment_and_anonymity.sql";
const later = filesFrom("20270357366807_al3702_late_refund_excess.sql");

function insideTransaction(file: string) {
  const body = readFileSync(`supabase/migrations/${file}`, "utf-8")
    .replace(/^BEGIN;$/m, "")
    .replace(/^COMMIT;$/m, "");

  return `${body}\nSET LOCAL search_path TO DEFAULT;`;
}

export async function beforeOnlinePaymentLimit<T>(
  db: Client,
  run: () => Promise<T>,
) {
  await db.query("set constraints all immediate");
  await db.query("set constraints all deferred");

  for (const file of [...undoing(later), `rollback_${migration}`]) {
    await db.query(insideTransaction(file));
  }

  const result = await run();
  await db.query(insideTransaction(migration));
  await db.query("set constraints all immediate");
  await db.query("set constraints all deferred");

  for (const file of later) {
    await db.query(insideTransaction(file));
  }

  return result;
}
