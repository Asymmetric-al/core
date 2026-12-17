import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { expect, test } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  receiptClient,
  registerMailGuard,
  accepted,
  mailDeps,
  mailSide,
  provider,
  historicalReceiptClient,
} from "./wp8b-3-p3-harness";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import { sendPriorBuildReceipt } from "./wp8b-3-legacy-receipt-fixture";
import { readRow, readRows, readText } from "./postgres-result";

registerMailGuard();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the local database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

test.runIf(ADMIN_URL)(
  "upgrades historical corrections using dated receipt evidence, leaving unknown decisions unresolved",
  async () => {
    const migration = "20261227010000_receipt_claim_decision.sql";
    const replay = await openMailReplay(ADMIN_URL, migration);
    const db = new Client({ connectionString: replay.url });

    try {
      await db.connect();

      const late = await mailSide(db, "LaterReceipt");
      const early = await mailSide(db, "EarlierReceipt");
      const absent = await mailSide(db, "AbsentReceipt");
      const refunded = await mailSide(db, "LaterRefund");

      const correct = async (
        gift: typeof late,
        values: JsonObject,
        type: string,
      ) =>
        readText(
          readRow(
            (
              await db.query(
                `SELECT adjustment_id FROM public.apply_contribution_adjustment_locked($1,$2,$3,$4::jsonb,'Adjusted',NULL,'api','rev','historic-key')`,
                [gift.tenant, gift.donation, type, JSON.stringify(values)],
              )
            ).rows[0],
          ).adjustment_id,
        );

      const recorder = provider([accepted(), accepted()]);

      const send = (gift: typeof late) =>
        sendPriorBuildReceipt({
          supabaseAdmin: receiptClient(historicalReceiptClient(replay.url, db)),
          tenantId: gift.tenant,
          stagedGiftId: gift.gift,
          mail: mailDeps(replay.url, recorder.send),
        });

      await db.query(
        "UPDATE public.donations SET status='processing' WHERE id=$1",
        [late.donation],
      );
      await db.query(
        "SELECT public.apply_contribution_adjustment_locked($1,$2,'payment_state_correction','{\"paymentStatus\":\"processing\"}'::jsonb,'Earlier status',NULL,'api','rev')",
        [late.tenant, late.donation],
      );

      const first = await correct(
        late,
        { paymentStatus: "completed" },
        "payment_state_correction",
      );

      await send(late);
      await send(early);

      const second = await correct(
        early,
        { amountCents: 1800 },
        "amount_correction",
      );

      const third = await correct(
        absent,
        { amountCents: 1800 },
        "amount_correction",
      );

      const fourth = await correct(
        refunded,
        { amountCents: 1800 },
        "amount_correction",
      );

      await send(refunded);
      expect(
        (
          await db.query(
            "UPDATE public.donations SET status='refunded',refund_amount=amount WHERE tenant_id=$1 AND id=$2 RETURNING id",
            [refunded.tenant, refunded.donation],
          )
        ).rowCount,
      ).toBe(1);
      replay.apply(migration);

      const decisions = await db.query(
        "SELECT id,receipt_decision FROM public.contribution_adjustments WHERE id=ANY($1::uuid[])",
        [[first, second, third, fourth]],
      );

      expect(
        Object.fromEntries(
          readRows(decisions.rows).map((row) => [
            readText(row.id),
            row.receipt_decision,
          ]),
        ),
      ).toEqual({
        [first]: "not_due",
        [second]: "follow_up",
        [third]: null,
        [fourth]: null,
      });

      const grants =
        await db.query(`SELECT role, bool_and(has_function_privilege(role,signature,'execute')) AS all_callable,
        bool_or(has_function_privilege(role,signature,'execute')) AS any_callable
        FROM unnest(ARRAY['anon','authenticated','service_role']) AS role
        CROSS JOIN unnest(ARRAY['public.receipt_attempt_can_project(uuid,uuid)',
          'public.apply_contribution_adjustment_locked(uuid,uuid,text,jsonb,text,uuid,text,text,text,uuid,uuid,text,jsonb,text)']) AS signature
        GROUP BY role ORDER BY role`);

      expect(grants.rows).toEqual([
        { role: "anon", all_callable: false, any_callable: false },
        { role: "authenticated", all_callable: false, any_callable: false },
        { role: "service_role", all_callable: true, any_callable: true },
      ]);
      expect(recorder.calls).toHaveLength(3);
    } finally {
      try {
        await db.end();
      } finally {
        await replay.close();
      }
    }
  },
  240_000,
);
