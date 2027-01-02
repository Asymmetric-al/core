import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { UNKNOWN, withUnknownMoney } from "./payouts-by-hand-harness";
import { payoutBooks } from "./payouts-harness";
import { moneyOf } from "./processor-money-harness";
import { behindTheGuards } from "./restore-check-harness";

const MOVEMENTS = 20_000;
const COMPONENTS = "private.settlement_components";

const PLAN = z.tuple([
  z.object({
    Plan: z.object({
      "Temp Read Blocks": z.number(),
      "Shared Hit Blocks": z.number(),
      "Shared Read Blocks": z.number(),
    }),
    "Execution Time": z.number(),
  }),
]);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-3702: processor money at volume", () => {
  let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
  let db: Client;

  beforeAll(async () => {
    copy = await copyWithTermsOwner();
    db = new Client({ connectionString: copy.url });
    await db.connect();
  }, 300_000);

  afterAll(async () => {
    await db.end();
    await copy.drop();
  }, 60_000);

  it(
    "reads 20,000 unbooked movements without scanning them for every reason",
    () =>
      inTx(db, async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        const { stray } = await withUnknownMoney(db, books);
        await behindTheGuards(
          db,
          [COMPONENTS],
          `INSERT INTO ${COMPONENTS}
         SELECT (jsonb_populate_record(c, jsonb_build_object(
           'component_id', 'txn_unknown_' || n,
           'source_id', 'ch_unknown_' || n,
           'payment_intent_id', 'pi_unknown_' || n))).*
           FROM ${COMPONENTS} AS c, generate_series(1, $3::int) AS n
          WHERE c.tenant_id = $1 AND c.component_id = $2`,
          [org.tenant, stray.id, MOVEMENTS - 1],
        );
        await role(db, null);
        await db.query(`ANALYZE ${COMPONENTS}`);
        await db.query("SET LOCAL jit = off");
        await db.query("SET LOCAL work_mem = '512kB'");
        await db.query("SET LOCAL statement_timeout = '90s'");

        const answer = await asCaller(
          db,
          org.finance,
          "EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) SELECT public.read_processor_money($1,$2)",
          [org.tenant, org.entity],
        );

        expect(answer.ok).toBe(true);
        const [measurement] = PLAN.parse(readRow(answer.rows[0])["QUERY PLAN"]);
        const { Plan: plan } = measurement;
        process.stdout.write(
          `Processor money: ${JSON.stringify(measurement)}\n`,
        );
        expect(plan["Temp Read Blocks"]).toBeLessThan(MOVEMENTS);
        await role(db, null);
        await db.query("SET LOCAL work_mem = DEFAULT");
        await db.query("SET LOCAL statement_timeout = '8s'");
        const { there } = await moneyOf(db, org);
        expect(there.explained).toMatchObject({
          not_in_giving: [MOVEMENTS, MOVEMENTS * UNKNOWN],
        });
      }),
    120_000,
  );
});
