import type { Client } from "pg";
import { z } from "zod";

import { attempt, inTx, outcomeOf, replica, role } from "./wp8a-rest2a-harness";

const listedMail = z.array(
  z.looseObject({ tenant_id: z.string(), staged_gift_id: z.string() }),
);

const sweepAnswer = z.object({
  expired_receipt_requests: z.number().int().nonnegative().default(0),
  rows: listedMail,
  reissues: listedMail,
  receipt_requests: listedMail,
  targets: listedMail,
});

export async function setAsideOthers(db: Client, tenants: string[]) {
  await replica(
    db,
    `UPDATE private.receipt_reissues
        SET mail_disposition = 'held', active_dispatch_id = NULL
      WHERE tenant_id <> ALL ($1::uuid[])`,
    [tenants],
  );
  await replica(
    db,
    `UPDATE public.email_send_logs SET status = 'failed'
      WHERE status IN ('pending', 'submitting') AND tenant_id <> ALL ($1::uuid[])`,
    [tenants],
  );
}

export async function sweepAnswerTo(db: Client, limit: number) {
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', '', true)");
  await role(db, "service_role");

  const answer = outcomeOf(
    await attempt(
      db,
      "SELECT public.mail_delivery_sweep($1, 'receipt', 'staged_gift') AS r",
      [limit],
    ),
  );

  await role(db, null);

  return sweepAnswer.parse(answer);
}

export const sweepOnly = (db: Client, tenants: string[], limit: number) =>
  inTx(db, async () => {
    await setAsideOthers(db, tenants);

    return await sweepAnswerTo(db, limit);
  });
