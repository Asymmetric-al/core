import { readFileSync } from "node:fs";

import type { Client } from "pg";

const migration = "20270357366758_al2671_gift_payment_and_anonymity.sql";
const later = "20270357366797_al3702_late_refund_excess.sql";

function insideTransaction(file: string) {
  return readFileSync(`supabase/migrations/${file}`, "utf-8")
    .replace(/^BEGIN;$/m, "")
    .replace(/^COMMIT;$/m, "");
}

export async function beforeOnlinePaymentLimit<T>(
  db: Client,
  run: () => Promise<T>,
) {
  await db.query("set constraints all immediate");
  await db.query("set constraints all deferred");
  await db.query(insideTransaction(`rollback_${later}`));
  await db.query(insideTransaction(`rollback_${migration}`));
  const result = await run();
  await db.query(insideTransaction(migration));
  await db.query("set constraints all immediate");
  await db.query("set constraints all deferred");
  await db.query(insideTransaction(later));

  return result;
}
