import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ADMIN_URL,
  asCaller,
  giftIntake,
  giftOf,
  outcomeOf,
  pay,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest2a-harness";
import type { Fixture, Side, Staff } from "./wp8a-rest2a-harness";
import { readRow, readText } from "./postgres-result";

const MEASURE = process.env.AL2681_MEASURE_BULK_RESEND === "1";
const ITEMS = 1000;
const RUNS = 3;

const RESEND_SQL =
  "SELECT public.request_receipt_resends($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) AS r";

type Item = { donation_id: string; staged_gift_id: string };

async function postedGift(db: Client, side: Side, finance: Staff) {
  const intake = await giftIntake(db, side, { lines: [{ amount: 10_000 }] });
  await pay(db, intake);
  await role(db, null);

  const gift = await giftOf(db, intake.donationId);

  if (!gift) {
    throw new Error(`no staged gift for ${intake.donationId}`);
  }

  const revision = readText(
    readRow(
      (
        await db.query(
          "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
          [gift.id],
        )
      ).rows[0],
    ).updated_at,
  );

  outcomeOf(
    await asCaller(
      db,
      finance,
      "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
      [side.tenant, gift.id, revision, randomUUID(), "Posted for timing"],
    ),
  );

  return { donation_id: intake.donationId, staged_gift_id: String(gift.id) };
}

describe.runIf(Boolean(ADMIN_URL) && MEASURE)(
  "AL-2681: one bulk receipt resend of 1,000 posted gifts, timed (runs only with AL2681_MEASURE_BULK_RESEND=1) @manual",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let fx: Fixture | undefined;

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in realstack test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();

      if (fx) {
        const tenants = [fx.A.tenant, fx.B.tenant];
        await db.query("BEGIN");
        await db.query("SET LOCAL session_replication_role = replica");

        for (const table of [
          "public.workflow_dispatch_requests",
          "public.contribution_operation_batch_items",
          "public.contribution_operation_batches",
          "public.email_send_logs",
        ]) {
          await db.query(
            `DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`,
            [tenants],
          );
        }

        await db.query("COMMIT");
        await removeTwoTenants(db, fx);
      }

      await db.end();
    });

    it("measures the database time of three committed calls and reports their median", async () => {
      fx = await seedTwoTenants(db);
      const side = fx.A;

      await db.query("BEGIN");
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
        [side.entity],
      );
      const finance = await staff(db, side, "finance");
      await db.query("COMMIT");

      const items: Item[] = [];

      while (items.length < ITEMS * RUNS) {
        await db.query("BEGIN");

        for (let i = 0; i < 100; i += 1) {
          items.push(await postedGift(db, side, finance));
        }

        await db.query("COMMIT");
      }

      const timeout = readText(
        readRow(
          (
            await db.query(
              `SELECT coalesce(
                    (SELECT setting FROM pg_catalog.pg_db_role_setting s,
                            LATERAL unnest(s.setconfig) AS setting
                      WHERE s.setrole = 'authenticated'::regrole
                        AND setting LIKE 'statement_timeout=%'
                      LIMIT 1),
                    'statement_timeout=' || current_setting('statement_timeout')
                  ) AS setting`,
            )
          ).rows[0],
        ).setting,
      );

      const runs: { callMs: number; callAndCommitMs: number }[] = [];

      for (let run = 0; run < RUNS; run += 1) {
        const batch = items.slice(run * ITEMS, (run + 1) * ITEMS);
        const started = performance.now();
        await db.query("BEGIN");
        const callStarted = performance.now();

        const outcome = outcomeOf(
          await asCaller(db, finance, RESEND_SQL, [
            side.tenant,
            randomUUID(),
            JSON.stringify(batch),
            "Annual receipt resend timing",
            "bulk_action",
            "{}",
            "{}",
            "{}",
          ]),
        );

        const callMs = performance.now() - callStarted;
        await db.query("COMMIT");
        const callAndCommitMs = performance.now() - started;

        expect(outcome).toMatchObject({
          outcome: "completed",
          batch: {
            summary: { processed: ITEMS, succeeded: ITEMS, failed: 0 },
          },
        });
        runs.push({ callMs, callAndCommitMs });
      }

      const median = (values: number[]) =>
        values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

      process.stdout.write(
        `${JSON.stringify({
          items: ITEMS,
          runs,
          medianCallMs: median(runs.map((r) => r.callMs)),
          medianCallAndCommitMs: median(runs.map((r) => r.callAndCommitMs)),
          authenticated: timeout,
        })}\n`,
      );
    }, 3_600_000);
  },
);
