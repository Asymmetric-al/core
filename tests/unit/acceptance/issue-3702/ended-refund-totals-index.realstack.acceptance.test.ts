import { randomBytes } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  paymentIntent,
  seedTwoTenants,
} from "../issue-2681/wp8a-p2r1a-harness";

const INDEX = "public.stripe_connect_events_ended_refund_totals";

const LOOKUP = `
  SELECT processing_status AS status, (raw_payload #>> '{data,object,amount_refunded}')::int AS cents
    FROM public.stripe_connect_events
   WHERE tenant_id = $1 AND provider_account_id = $2 AND livemode = false
     AND event_type = 'charge.refunded' AND processing_status IN ('processed', 'ignored')
     AND pg_catalog.left(raw_payload #>> '{data,object,payment_intent}', 255) = pg_catalog.left($3, 255)
     AND raw_payload #>> '{data,object,payment_intent}' = $3
   ORDER BY event_created_at`;

async function seedMessages(db: Client) {
  const { A, B } = await seedTwoTenants(db);
  const payment = paymentIntent();
  const prefix = payment.padEnd(255, "a");
  const oversized = `${prefix}!${randomBytes(4096).toString("hex")}`;

  const { rowCount } = await db.query(
    `WITH messages(n, tenant, account, kind, status, pi, cents) AS (
       SELECT n, $1::uuid, $2::text, 'charge.refunded',
              CASE WHEN n % 2 = 0 THEN 'ignored' ELSE 'processed' END, 'pi_' || md5(n::text), n
         FROM generate_series(1, 20000) AS n
       UNION ALL VALUES
         (20001, $1, $2, 'charge.refunded', 'processed', $3::text, 1050),
         (20002, $1, $2, 'charge.refunded', 'ignored',   $3, 2175),
         (20003, $1, $2, 'charge.refunded', 'deferred',  $3, 3235),
         (20004, $1, $2, 'refund.updated',  'processed', $3, 4485),
         (20005, $4::uuid, $5::text, 'charge.refunded', 'processed', $3, 5375),
         (20006, $1, $2, 'charge.refunded', 'processed', $6::text, 6610),
         (20007, $1, $2, 'charge.refunded', 'ignored',   $7::text, 7830),
         (20008, $1, $2, 'charge.refund.updated', 'ignored', $3, 8595)
     )
     INSERT INTO public.stripe_connect_events
       (tenant_id, provider_account_id, stripe_event_id, event_type, livemode, event_created_at,
        payload_sha256, raw_payload, processing_status, process_attempts, received_at, processed_at)
     SELECT tenant, account, 'evt_' || md5(account || n), kind, false, to_timestamp(1700000000 + n),
            repeat('a', 64), jsonb_build_object('account', account, 'livemode', false, 'type', kind,
              'created', 1700000000 + n, 'data', jsonb_build_object('object', jsonb_build_object(
                'id', CASE WHEN kind = 'charge.refunded' THEN 'ch_' ELSE 're_' END || md5(pi),
                'payment_intent', pi, 'currency', 'usd',
                CASE WHEN kind = 'charge.refunded' THEN 'amount_refunded' ELSE 'amount' END, cents))),
            status, 1, to_timestamp(1700000001 + n),
            CASE WHEN status <> 'deferred' THEN to_timestamp(1700000002 + n) END
       FROM messages`,
    [A.tenant, A.account, payment, B.tenant, B.account, prefix, oversized],
  );

  expect(rowCount).toBe(20_008);
  await db.query("ANALYZE public.stripe_connect_events");

  return { A, payment, prefix };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-3702 ended refund totals", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("reads only ended charge totals for one payment and checks the full reference after a prefix collision", () =>
    inTx(db, async () => {
      const { A, payment, prefix } = await seedMessages(db);

      const lookup = async (reference: string) => {
        const { rows } = await db.query<{ status: string; cents: number }>(
          LOOKUP,
          [A.tenant, A.account, reference],
        );

        return rows;
      };

      await expect(lookup(payment)).resolves.toStrictEqual([
        { status: "processed", cents: 1050 },
        { status: "ignored", cents: 2175 },
      ]);
      await expect(lookup(prefix)).resolves.toStrictEqual([
        { status: "processed", cents: 6610 },
      ]);

      const { rows } = await db.query(
        `SELECT ARRAY(SELECT pg_get_indexdef(indexrelid, n, true) FROM generate_series(1, 3) AS n) AS scope,
                pg_stat_get_xact_numscans(indexrelid)::int AS scans,
                pg_stat_get_xact_tuples_returned(indexrelid)::int AS candidates,
                pg_stat_get_xact_tuples_returned(indrelid)::int AS sequential
           FROM pg_catalog.pg_index
          WHERE indexrelid = pg_catalog.to_regclass($1) AND indisvalid AND indisready`,
        [INDEX],
      );

      expect(
        rows,
        "two ended totals and both entries sharing the 255-character prefix",
      ).toStrictEqual([
        {
          scope: ["tenant_id", "provider_account_id", "livemode"],
          scans: 2,
          candidates: 4,
          sequential: 0,
        },
      ]);
    }));
});
