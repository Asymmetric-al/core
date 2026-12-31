import { readFileSync } from "node:fs";

import type { Client } from "pg";

const migration = "20270357366758_al2671_gift_payment_and_anonymity.sql";

function insideTransaction(file: string) {
  return readFileSync(`supabase/migrations/${file}`, "utf-8")
    .replace(/^BEGIN;$/m, "")
    .replace(/^COMMIT;$/m, "");
}

export async function beforeOnlinePaymentLimit<T>(
  db: Client,
  run: () => Promise<T>,
) {
  await db.query(insideTransaction(`rollback_${migration}`));
  const result = await run();
  await db.query(insideTransaction(migration));

  return result;
}
